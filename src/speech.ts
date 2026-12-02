import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Settings } from "./types.ts"

/**
 * Speech is one interface: turn text into a file on disk, then play that file.
 * Backends differ only in how the file is produced, so playback is shared.
 */
export type Speech = {
  /** Write speech for `text` into a temp file and return its path. */
  synthesize(text: string, settings: Settings): Promise<string>
  /** Remove a file the backend produced, and its temp directory. */
  cleanup(file: string): Promise<void>
}

async function run(argv: readonly string[], opts: { cwd?: string } = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], cwd: opts.cwd })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

const workdirs = new Set<string>()

export async function makeWorkdir() {
  const dir = await mkdtemp(path.join(tmpdir(), "opencode-narrate-"))
  workdirs.add(dir)
  return dir
}

async function removeFile(file: string) {
  const dir = path.dirname(file)
  workdirs.delete(dir)
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}

const VENV_DIR = path.join(
  process.env.XDG_CONFIG_HOME ?? path.join(process.env.HOME ?? tmpdir(), ".config"),
  "opencode",
  "narrate-venv",
)
const VENV_PYTHON = path.join(VENV_DIR, process.platform === "win32" ? "Scripts/python.exe" : "bin/python")

let edgeCommandCache: readonly string[] | undefined

async function findPython(): Promise<string | undefined> {
  for (const candidate of ["python3", "python"]) {
    try {
      const { code } = await run([candidate, "--version"])
      if (code === 0) return candidate
    } catch {
      // Not on PATH; try the next one.
    }
  }
  return undefined
}

/**
 * Resolve an edge-tts executable. Order: explicit config, managed venv, PATH,
 * then a one-time venv bootstrap. Result is cached for the process lifetime.
 */
async function resolveEdgeCommand(settings: Settings): Promise<readonly string[]> {
  if (settings.edge.command) return settings.edge.command
  if (edgeCommandCache) return edgeCommandCache

  const venvWorks = async () => {
    try {
      const { code } = await run([VENV_PYTHON, "-m", "edge_tts", "--version"])
      return code === 0
    } catch {
      return false
    }
  }

  if (await venvWorks()) return (edgeCommandCache = [VENV_PYTHON, "-m", "edge_tts"])

  try {
    const { code } = await run(["edge-tts", "--version"])
    if (code === 0) return (edgeCommandCache = ["edge-tts"])
  } catch {
    // Fall through to the managed venv.
  }

  const python = await findPython()
  if (!python) throw new Error("edge-tts needs python3 on PATH, or set edge.command")

  const created = await run([python, "-m", "venv", VENV_DIR]).catch(() => ({ code: 1 }))
  if (created.code !== 0) throw new Error("could not create the edge-tts venv at " + VENV_DIR)
  const installed = await run([VENV_PYTHON, "-m", "pip", "install", "--quiet", "edge-tts"])
  if (installed.code !== 0) throw new Error("could not install edge-tts: " + installed.stderr.slice(0, 200))

  return (edgeCommandCache = [VENV_PYTHON, "-m", "edge_tts"])
}

export const edgeSpeech: Speech = {
  cleanup: removeFile,
  async synthesize(text, settings) {
    const command = await resolveEdgeCommand(settings)
    const dir = await makeWorkdir()
    const out = path.join(dir, "speech.mp3")
    const argv = [
      ...command,
      "--voice", settings.voice,
      "--rate", settings.edge.rate,
      "--volume", settings.edge.volume,
      "--pitch", settings.edge.pitch,
      "--text", text,
      "--write-media", out,
    ]
    const { code, stderr } = await run(argv)
    if (code !== 0) throw new Error(`edge-tts failed (${code}): ${stderr.slice(0, 200)}`)
    return out
  },
}

export const openAISpeech: Speech = {
  cleanup: removeFile,
  async synthesize(text, settings) {
    const { baseURL, model, voice, apiKey, extra } = settings.openai
    const url = `${baseURL.replace(/\/+$/, "")}/audio/speech`
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model, voice, input: text, ...extra }),
    })
    if (!response.ok) {
      const body = await response.text().catch(() => "")
      throw new Error(`speech endpoint ${response.status}: ${body.slice(0, 200)}`)
    }
    const dir = await makeWorkdir()
    const out = path.join(dir, "speech.mp3")
    await writeFile(out, Buffer.from(await response.arrayBuffer()))
    return out
  },
}

export function backendFor(settings: Settings): Speech {
  return settings.backend === "openai" ? openAISpeech : edgeSpeech
}

/** Find an audio player. Config override wins, then platform defaults. */
async function resolvePlayer(settings: Settings): Promise<readonly string[]> {
  if (settings.player) return settings.player
  const candidates: Array<readonly [string[], string]> = process.platform === "darwin"
    ? [
        [["/usr/bin/afplay"], ""],
      ]
    : [
        [["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet"], "-version"],
        [["mpg123", "-q"], "--version"],
        [["mpv", "--no-video", "--really-quiet"], "--version"],
        [["paplay"], "--version"],
        [["aplay", "-q"], "--version"],
      ]
  for (const [candidate, probe] of candidates) {
    // An empty probe only checks the binary exists; afplay exits 1 for any flag.
    if (probe === "") {
      if (existsSync(candidate[0]!)) return candidate
      continue
    }
    try {
      const { code } = await run([candidate[0]!, probe])
      if (code === 0) return candidate
    } catch {
      // Try the next player.
    }
  }
  throw new Error("no audio player found; install ffplay or set the player option")
}

let playerCache: readonly string[] | undefined

/**
 * Serialize playback. A new reply waits for the previous clip rather than
 * stacking audio or cutting the speaker off mid-sentence.
 */
let queue: Promise<void> = Promise.resolve()

export function play(file: string, settings: Settings): Promise<void> {
  const task = async () => {
    const player = playerCache ?? (playerCache = await resolvePlayer(settings))
    const { code, stderr } = await run([...player, file])
    if (code !== 0) throw new Error(`player exited ${code}: ${stderr.slice(0, 200)}`)
  }
  const result = queue.then(task, task)
  queue = result.catch(() => {})
  return result
}

/**
 * Synthesize every chunk at once, then play them in order as each becomes ready.
 *
 * The first clip is ready after one connection's delay instead of after all of
 * them, so sound starts early. Playback is still serial, so the clip order and
 * the text order agree and nothing overlaps.
 */
export async function speakChunks(
  chunks: readonly string[],
  settings: Settings,
  onStart?: () => void,
): Promise<void> {
  if (chunks.length === 0) return
  const backend = backendFor(settings)

  if (chunks.length === 1) {
    const file = await backend.synthesize(chunks[0]!, settings)
    try {
      onStart?.()
      await play(file, settings)
    } finally {
      await backend.cleanup(file)
    }
    return
  }

  // Start every chunk now, then play them in order. Awaiting each `files[i]`
  // inside the loop means playback begins as soon as chunk 0 lands, while the
  // rest are still in flight.
  const files = chunks.map((chunk) => backend.synthesize(chunk, settings))
  // A rejected chunk must not surface as an unhandled rejection while we wait.
  files.forEach((file) => file.catch(() => {}))
  let started = false
  try {
    for (const file of files) {
      let path: string
      try {
        path = await file
      } catch {
        continue
      }
      if (!started) {
        started = true
        onStart?.()
      }
      await play(path, settings)
    }
  } finally {
    const paths = await Promise.allSettled(files)
    await Promise.all(
      paths.map((result) => (result.status === "fulfilled" ? backend.cleanup(result.value) : Promise.resolve())),
    )
  }
  if (!started) throw new Error("every chunk failed to synthesize")
}

/** List voices the active backend exposes, for /tts-voices. */
export async function listVoices(settings: Settings): Promise<string[]> {
  if (settings.backend === "openai") return []
  const command = await resolveEdgeCommand(settings)
  const { stdout } = await run([...command, "--list-voices"])
  return stdout.split("\n").map((line) => line.trim().split(/\s+/)[0] ?? "").filter((name) => name.includes("-"))
}
