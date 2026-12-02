/**
 * End-to-end latency for the real plugin path, measured against the live backend.
 *
 *   node --experimental-strip-types script/latency.ts
 *
 * Pre-warms the persistent edge-tts worker (just like OpenCode does on boot and
 * on `session.text.started`), then measures time to first audio chunk and total
 * synthesis+playback handoff across 5 runs.
 */
import { toSpeech } from "../src/text.ts"
import { resolveSettings } from "../src/config.ts"
import { disposeSpeech, speak, warmSpeech } from "../src/speech.ts"
import { rewrite } from "../src/rewrite.ts"

const REPLY = `## Result

I fixed the login bug in \`src/auth.ts\` and added a regression test.
The old code compared the hash before normalizing case, so every uppercase password failed.
Now it normalizes first, and the test covers the uppercase path.

Next: run \`npm test\`, then deploy.`

const settings = resolveSettings({})
const mode = settings.modes[settings.mode]!

let modelCalls = 0
const ctx = {
  experimental: {
    generate: {
      text: async () => {
        modelCalls += 1
        return { text: "rewritten" }
      },
    },
  },
} as never
const reply = { sessionID: "bench", text: REPLY }

// Real settings, only the player swapped for a no-op so no audio device blocks the loop.
const silent = { ...settings, player: ["true"] as readonly string[] }

// Warm the worker + first WebSocket just like setup() / session.text.started does.
await warmSpeech(silent)
await new Promise((r) => setTimeout(r, 1500))

const rows: Array<{ first: number; total: number }> = []
for (let i = 0; i < 5; i += 1) {
  const start = performance.now()
  let first = 0
  const text = await rewrite(ctx, reply, mode, settings, () => {})
  await speak(text, silent, () => {
    if (!first) first = performance.now() - start
  })
  rows.push({ first: first || performance.now() - start, total: performance.now() - start })
  // Brief pause so background pre-warm for the next turn finishes, just like between turns.
  await new Promise((r) => setTimeout(r, 1000))
}

for (const row of rows) {
  console.log(`first audio ${row.first.toFixed(0)} ms | finished ${row.total.toFixed(0)} ms`)
}
const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`\nmode=${settings.mode} chars=${toSpeech(REPLY).length}`)
console.log(`median time to first audio: ${median(rows.map((r) => r.first)).toFixed(0)} ms`)

disposeSpeech()

if (modelCalls !== 0) {
  console.error(`FAIL fast mode made ${modelCalls} model calls`)
  process.exit(1)
}
console.log(`ok fast mode made 0 model calls`)
