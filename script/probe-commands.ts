/**
 * Drive the plugin's command handlers with the shape the host passes them and
 * assert what the user sees. This is the check for the slash-command layer:
 *
 *   node --experimental-strip-types script/probe-commands.ts
 *
 * Every command must answer with a non-empty message. An empty synthetic message
 * is the bug that made `/tts-on` and friends look broken: it admits a blank
 * inbox entry and the user sees nothing.
 */
import plugin from "../src/index.ts"

type Call = { method: string; arg: any }

function makeHost(options: Record<string, unknown>) {
  const calls: Call[] = []
  const commands = new Map<string, { name: string; description?: string; execute: (i: unknown) => Promise<void> }>()
  const storage = new Map<string, unknown>()

  const record = (method: string) => async (arg?: unknown) => {
    calls.push({ method, arg })
  }

  const ctx = {
    options,
    location: { directory: process.cwd() },
    app: {},
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => void storage.set(key, value),
    },
    session: {
      context: async () => [],
      synthetic: record("session.synthetic"),
      hook: async () => ({ dispose: async () => {} }),
    },
    command: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ add: (d: never) => commands.set((d as { name: string }).name, d) })
        return { dispose: async () => {} }
      },
      list: async () => [],
      reload: async () => {},
    },
    experimental: { generate: { text: async () => ({ text: "" }) } },
    event: { subscribe: async function* () {} },
  }

  return { ctx, commands, calls, storage }
}

const host = makeHost({ enabled: true, mode: "summary", backend: "openai", voice: "alloy" })
// @ts-expect-error the harness supplies only the surface the plugin reads.
const cleanup = await plugin.setup(host.ctx)

const registered = [...host.commands.keys()].sort()
const failures: string[] = []

const expect = (label: string, ok: boolean, detail: string) => {
  if (ok) console.log(`  ok   ${label}`)
  else {
    console.log(`  FAIL ${label}: ${detail}`)
    failures.push(label)
  }
}

console.log(`registered: ${registered.join(", ")}`)
expect("registers seven commands", registered.length === 7, `got ${registered.length}`)

const run = async (name: string, text: string) => {
  host.calls.length = 0
  const command = host.commands.get(name)
  if (!command) throw new Error(`no command ${name}`)
  await command.execute({ sessionID: "ses_test", prompt: { text }, delivery: "steer" })
  const messages = host.calls
    .filter((c) => c.method === "session.synthetic")
    .map((c) => String(c.arg?.text ?? ""))
  return messages
}

console.log("every command answers with a visible message")
await run("tts-on", "")
const afterOn = host.storage.get("state") as { enabled?: boolean; mode?: string } | undefined
expect(
  "tts-on does not freeze mode into storage",
  afterOn?.enabled === true && afterOn?.mode === undefined,
  JSON.stringify(afterOn),
)
for (const [name, text] of [
  ["tts-on", ""],
  ["tts-off", ""],
  ["tts-mode", ""],
  ["tts-mode", "brief"],
  ["tts-mode", "nope"],
  ["tts-speak", ""],
  ["tts-repeat", ""],
  ["tts-voices", ""],
] as Array<[string, string]>) {
  const messages = await run(name, text)
  expect(
    `${name}(${JSON.stringify(text)})`,
    messages.length > 0 && messages.every((m) => m.trim() !== ""),
    `synthetic=${JSON.stringify(messages)}`,
  )
}

console.log("arguments are read after the name, not re-parsed from it")
const bare = await run("tts-mode", "brief")
const withName = await run("tts-mode", "/tts-mode brief")
expect("bare argument switches mode", bare[0] === "Mode set to brief.", JSON.stringify(bare))
expect(
  "a line containing the command name is rejected, not silently accepted",
  withName[0]?.startsWith("No mode named") === true,
  JSON.stringify(withName),
)

console.log("errors reach the user instead of vanishing")
const failed = await run("tts-test", "")
expect(
  "tts-test reports the backend failure",
  failed.length > 0 && failed[0]!.includes("failed"),
  JSON.stringify(failed),
)

console.log("chunking sends the first sentence alone")
const { toChunks } = await import("../src/chunk.ts")
const two = toChunks("First sentence here. Second one follows. Third one ends it.")
expect("splits into two chunks", two.length === 2, JSON.stringify(two.map((c) => c.length)))
expect("first chunk is the first sentence", two[0] === "First sentence here.", JSON.stringify(two[0]))
expect("second chunk carries the rest", two[1] === "Second one follows. Third one ends it.", JSON.stringify(two[1]))
expect("one sentence stays whole", toChunks("Just one sentence.").length === 1, "expected 1 chunk")
expect("empty text yields no chunks", toChunks("").length === 0, "expected 0 chunks")
const longOne = toChunks(`${"word ".repeat(200)} end.`)
expect("a long single sentence still fans out to two", longOne.length === 2, `got ${longOne.length}`)

await cleanup?.()

if (failures.length > 0) {
  console.error(`\n${failures.length} failing: ${failures.join(", ")}`)
  process.exit(1)
}
console.log("\nall command checks passed")
