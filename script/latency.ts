/**
 * End-to-end latency for the real plugin path, measured against the live backend.
 *
 *   node --experimental-strip-types script/latency.ts
 *
 * "Time to first audio" is the number that decides whether this feels instant.
 * speakChunks reports that moment through onStart, so this measures the same
 * code path the plugin runs rather than a copy of it.
 */
import { toSpeech } from "../src/text.ts"
import { toChunks } from "../src/chunk.ts"
import { resolveSettings } from "../src/config.ts"
import { speakChunks } from "../src/speech.ts"
import { rewrite } from "../src/rewrite.ts"

const REPLY = `## Result

I fixed the login bug in \`src/auth.ts\` and added a regression test.
The old code compared the hash before normalizing case, so every uppercase password failed.
Now it normalizes first, and the test covers the uppercase path.

Next: run \`npm test\`, then deploy.`

const settings = resolveSettings({})
const mode = settings.modes[settings.mode]!
const spoken = toSpeech(REPLY)
const chunks = toChunks(spoken)

console.log(`mode=${settings.mode} raw=${mode.raw === true} chars=${spoken.length} chunks=${chunks.length}`)
console.log(`chunk sizes: ${chunks.map((c) => c.length).join(", ")}`)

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

// Real settings, only the player swapped for a no-op so no audio device is needed.
const silent = { ...settings, player: ["true"] as readonly string[] }

const rows: Array<{ first: number; total: number }> = []
for (let i = 0; i < 3; i += 1) {
  const start = performance.now()
  let first = 0
  const text = await rewrite(ctx, reply, mode, settings, () => {})
  await speakChunks(toChunks(text), silent, () => {
    if (!first) first = performance.now() - start
  })
  rows.push({ first: first || performance.now() - start, total: performance.now() - start })
}

for (const row of rows) {
  console.log(`first audio ${row.first.toFixed(0)} ms | finished ${row.total.toFixed(0)} ms`)
}
const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`\nmedian time to first audio: ${median(rows.map((r) => r.first)).toFixed(0)} ms`)

if (modelCalls !== 0) {
  console.error(`FAIL fast mode made ${modelCalls} model calls`)
  process.exit(1)
}
console.log(`ok fast mode made 0 model calls`)
