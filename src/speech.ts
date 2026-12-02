import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { toChunks } from "./chunk.ts"
import type { Settings } from "./types.ts"

/**
 * Speech is one interface: turn text into a file on disk, then play that file.
 * Backends differ only in how the file is produced, so playback is shared.
 * For edge-tts, a persistent Python worker keeps a warm WebSocket and streams
 * MP3 chunks straight into the player's stdin so audio starts on the first frame.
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
const WORKER_SCRIPT = fileURLToPath(new URL("./edge_worker.py", import.meta.url))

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

/** Return the Python binary when edge-tts runs as `<python> -m edge_tts`. */
function pythonFromCommand(command: readonly string[]): string | undefined {
  if (command.length >= 3 && command[1] === "-m" && command[2] === "edge_tts") {
    return command[0]
  }
  return undefined
}

type PendingSynth = {
  onChunk: (chunk: Buffer) => void
  resolve: () => void
  reject: (err: Error) => void
}

/**
 * One persistent Python worker per plugin lifetime. Keeps edge_tts imported
 * and holds a pre-warmed WebSocket so synthesis starts in ~250ms instead of
 * spawning Python and opening a cold TLS/WebSocket on every reply.
 */
class EdgeWorker {
  private proc: ChildProcess | undefined
  private ready: Promise<void> | undefined
  private pending = new Map<string, PendingSynth>()
  private seq = 0
  private pythonPath: string

  constructor(pythonPath: string) {
    this.pythonPath = pythonPath
  }

  private ensureStarted(): Promise<void> {
    if (this.ready && this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return this.ready
    }
    const proc = spawn(this.pythonPath, ["-u", WORKER_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.proc = proc
    proc.stdin?.on("error", () => {})

    let stderr = ""
    proc.stderr?.on("data", (chunk) => {
      stderr += String(chunk)
      if (stderr.length > 1000) stderr = stderr.slice(-1000)
    })

    let resolveReady!: () => void
    let rejectReady!: (err: Error) => void
    const ready = new Promise<void>((res, rej) => {
      resolveReady = res
      rejectReady = rej
    })
    this.ready = ready

    const rl = createInterface({ input: proc.stdout! })
    rl.on("line", (line) => {
      let msg: { ready?: boolean; id?: string; chunk?: string; done?: boolean; error?: string }
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.ready) {
        resolveReady()
        return
      }
      if (!msg.id) return
      const entry = this.pending.get(msg.id)
      if (!entry) return
      if (msg.chunk) {
        entry.onChunk(Buffer.from(msg.chunk, "base64"))
      } else if (msg.done) {
        this.pending.delete(msg.id)
        entry.resolve()
      } else if (msg.error) {
        this.pending.delete(msg.id)
        entry.reject(new Error(msg.error))
      }
    })

    const failAll = (reason: string) => {
      rejectReady(new Error(reason))
      for (const [id, entry] of this.pending) {
        this.pending.delete(id)
        entry.reject(new Error(reason))
      }
      if (this.proc === proc) {
        this.proc = undefined
        this.ready = undefined
      }
    }

    proc.on("error", (err) => failAll(err.message))
    proc.on("close", (code) => failAll(`edge worker exited (${code ?? "signal"}): ${stderr.slice(0, 200)}`))

    return ready
  }

  async warm(): Promise<void> {
    await this.ensureStarted()
    this.proc?.stdin?.write('{"op":"warm"}\n')
  }

  async synth(text: string, settings: Settings, onChunk: (chunk: Buffer) => void): Promise<void> {
    await this.ensureStarted()
    const id = String(++this.seq)
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { onChunk, resolve, reject })
      const payload = JSON.stringify({
        op: "synth",
        id,
        text,
        voice: settings.voice,
        rate: settings.edge.rate,
        volume: settings.edge.volume,
        pitch: settings.edge.pitch,
      })
      this.proc!.stdin!.write(`${payload}\n`)
    })
  }

  dispose(): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      entry.reject(new Error("worker disposed"))
    }
    if (this.proc) {
      this.proc.stdin?.end()
      this.proc.kill()
      this.proc = undefined
      this.ready = undefined
    }
  }
}

let worker: EdgeWorker | undefined
let workerPython: string | undefined

async function getWorker(settings: Settings): Promise<EdgeWorker | undefined> {
  if (settings.backend !== "edge-tts" || !existsSync(WORKER_SCRIPT)) return undefined
  const command = await resolveEdgeCommand(settings)
  const python = pythonFromCommand(command)
  if (!python) return undefined
  if (!worker || workerPython !== python) {
    worker?.dispose()
    worker = new EdgeWorker(python)
    workerPython = python
  }
  return worker
}

/** Pre-warm the edge-tts worker and WebSocket while the reply is still generating. */
export async function warmSpeech(settings: Settings): Promise<void> {
  if (settings.backend !== "edge-tts") return
  try {
    const w = await getWorker(settings)
    await w?.warm()
  } catch {
    // Warming is best-effort; synthesis will surface any real error.
  }
}

/** Stop the background worker when the plugin unloads. */
export function disposeSpeech(): void {
  worker?.dispose()
  worker = undefined
  workerPython = undefined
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

/** Argv that lets a player consume MP3 chunks directly from stdin, if supported. */
function streamingArgv(player: readonly string[]): readonly string[] | undefined {
  const bin = path.basename(player[0] ?? "")
  if (bin === "ffplay") {
    return [
      player[0]!,
      "-nodisp", "-autoexit", "-loglevel", "quiet",
      "-f", "mp3", "-probesize", "32", "-analyzeduration", "0", "-fflags", "nobuffer",
      "-i", "pipe:0",
    ]
  }
  if (bin === "mpv") return [player[0]!, "--no-video", "--really-quiet", "-"]
  if (bin === "mpg123") return [player[0]!, "-q", "-"]
  return undefined
}

let playerCache: readonly string[] | undefined

/**
 * Serialize playback. A new reply waits for the previous clip rather than
 * stacking audio or cutting the speaker off mid-sentence.
 */
let queue: Promise<void> = Promise.resolve()

function enqueuePlayback<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task)
  queue = result.then(() => {}, () => {})
  return result
}

export function play(file: string, settings: Settings): Promise<void> {
  return enqueuePlayback(async () => {
    const player = settings.player ?? (playerCache ?? (playerCache = await resolvePlayer(settings)))
    const { code, stderr } = await run([...player, file])
    if (code !== 0) throw new Error(`player exited ${code}: ${stderr.slice(0, 200)}`)
  })
}

/**
 * Synthesize every chunk at once, then play them in order as each becomes ready.
 *
 * Used by backends that produce a whole file per request (OpenAI-compatible
 * endpoints or a custom CLI binary). The first clip is ready after one request
 * instead of waiting for all of them.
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
  files.forEach((file) => file.catch(() => {}))
  let started = false
  try {
    for (const file of files) {
      let filePath: string
      try {
        filePath = await file
      } catch {
        continue
      }
      if (!started) {
        started = true
        onStart?.()
      }
      await play(filePath, settings)
    }
  } finally {
    const paths = await Promise.allSettled(files)
    await Promise.all(
      paths.map((result) => (result.status === "fulfilled" ? backend.cleanup(result.value) : Promise.resolve())),
    )
  }
  if (!started) throw new Error("every chunk failed to synthesize")
}

/**
 * Speak `text` as fast as the active backend allows.
 *
 * For edge-tts via the persistent worker, streams MP3 frames straight into a
 * stdin-capable player (ffplay/mpv/mpg123) spawned in parallel with the
 * request, so audio starts on the first frame (~250ms) with no file round-trip.
 */
export async function speak(
  text: string,
  settings: Settings,
  onStart?: () => void,
): Promise<void> {
  if (!text) return
  const w = await getWorker(settings)
  if (!w) {
    await speakChunks(toChunks(text), settings, onStart)
    return
  }

  await enqueuePlayback(async () => {
    const player = settings.player ?? (playerCache ?? (playerCache = await resolvePlayer(settings)))
    const streamCmd = settings.player ? undefined : streamingArgv(player)

    if (streamCmd) {
      const child = spawn(streamCmd[0]!, streamCmd.slice(1), { stdio: ["pipe", "ignore", "pipe"] })
      child.stdin?.on("error", () => {})
      let stderr = ""
      child.stderr?.on("data", (chunk) => (stderr += String(chunk)))
      const exited = new Promise<number>((resolve, reject) => {
        child.on("error", reject)
        child.on("close", (code) => resolve(code ?? 1))
      })
      // Avoid unhandled rejection if synth throws before we await exited.
      exited.catch(() => {})

      let started = false
      try {
        await w.synth(text, settings, (chunk) => {
          if (!started) {
            started = true
            onStart?.()
          }
          child.stdin?.write(chunk)
        })
      } finally {
        child.stdin?.end()
      }
      const code = await exited
      if (code !== 0) throw new Error(`player exited ${code}: ${stderr.slice(0, 200)}`)
      return
    }

    // Non-streaming players (afplay, paplay, or custom settings.player): buffer
    // the streamed chunks into a temp file, still benefiting from the warm worker.
    const parts: Buffer[] = []
    let started = false
    await w.synth(text, settings, (chunk) => {
      if (!started) {
        started = true
        onStart?.()
      }
      parts.push(chunk)
    })
    const dir = await makeWorkdir()
    const file = path.join(dir, "speech.mp3")
    try {
      await writeFile(file, Buffer.concat(parts))
      const { code, stderr } = await run([...player, file])
      if (code !== 0) throw new Error(`player exited ${code}: ${stderr.slice(0, 200)}`)
    } finally {
      await removeFile(file)
    }
  })
}

/** List voices the active backend exposes, for /tts-voices. */
export async function listVoices(settings: Settings): Promise<string[]> {
  if (settings.backend === "openai") return []
  const command = await resolveEdgeCommand(settings)
  const { stdout } = await run([...command, "--list-voices"])
  return stdout.split("\n").map((line) => line.trim().split(/\s+/)[0] ?? "").filter((name) => name.includes("-"))
}
