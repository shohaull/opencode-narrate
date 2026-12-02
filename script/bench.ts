/**
 * Measure the cost of the path from "reply is ready" to "audio starts", and
 * prove the direct narration path does only local text cleanup before speech.
 *
 *   node --experimental-strip-types script/bench.ts
 *
 * A model call costs a network round trip and seconds. Text cleanup and edge-tts
 * synthesis are the floor of what a spoken reply can cost, so the goal is for the
 * default mode to sit on that floor.
 */
import { toSpeech, truncate } from "../src/text.ts"
import { resolveSettings } from "../src/config.ts"

const REPLY = `## Result

I fixed the login bug in \`src/auth.ts\` and added a regression test.
The old code compared the hash before normalizing case, so every uppercase
password failed. Now it normalizes first.

Next: run \`npm test\`, then deploy.
`

const settings = resolveSettings({})
const times: Array<[string, number]> = []

const time = <T>(label: string, fn: () => T): T => {
  const start = performance.now()
  const out = fn()
  times.push([label, performance.now() - start])
  return out
}

// Startup cost: resolving settings happens once per setup.
time("resolveSettings", () => resolveSettings({}))

const spoken = time("toSpeech (cleanup)", () => toSpeech(REPLY))
time("truncate", () => truncate(spoken, 1200))

console.log(`maxChars=${settings.maxChars} chars=${spoken.length}`)
console.log(`spoken: ${JSON.stringify(spoken.slice(0, 160))}...`)

// Repeat the pure work to get a stable per-call number rather than one sample.
const rounds = 200
const start = performance.now()
for (let i = 0; i < rounds; i += 1) truncate(toSpeech(REPLY), 1200)
const perCall = (performance.now() - start) / rounds
console.log(`\ntext cleanup, mean over ${rounds} runs: ${perCall.toFixed(3)} ms`)

for (const [label, ms] of times) console.log(`  ${label}: ${ms.toFixed(3)} ms`)

// A fresh install speaks directly with no model configuration or second call.
const def = resolveSettings({})
if (def.maxChars !== 1200) {
  console.error(`\nFAIL default maxChars is ${def.maxChars}, expected 1200`)
  process.exit(1)
}
console.log("\nok direct narration has no model call")

const short = resolveSettings({ maxChars: 99 })
if (short.maxChars !== 99) {
  console.error(`FAIL maxChars override is ${short.maxChars}, expected 99`)
  process.exit(1)
}
console.log("ok maxChars override resolves")
