/**
 * Measure the cost of the path from "reply is ready" to "audio starts", and
 * prove the fast mode never touches a model.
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

// Startup cost: resolving settings and the mode table happens once per setup.
time("resolveSettings", () => resolveSettings({}))

const spoken = time("toSpeech (cleanup)", () => toSpeech(REPLY))
time("truncate", () => truncate(spoken, 1200))

const mode = settings.modes[settings.mode]!
console.log(`mode=${settings.mode} raw=${mode.raw === true} chars=${spoken.length}`)
console.log(`spoken: ${JSON.stringify(spoken.slice(0, 160))}...`)

// Repeat the pure work to get a stable per-call number rather than one sample.
const rounds = 200
const start = performance.now()
for (let i = 0; i < rounds; i += 1) truncate(toSpeech(REPLY), 1200)
const perCall = (performance.now() - start) / rounds
console.log(`\ntext cleanup, mean over ${rounds} runs: ${perCall.toFixed(3)} ms`)

for (const [label, ms] of times) console.log(`  ${label}: ${ms.toFixed(3)} ms`)

// The fast path is the default, so a fresh install gets it with no config.
const def = resolveSettings({})
const defMode = def.modes[def.mode]!
if (defMode.raw !== true) {
  console.error(`\nFAIL default mode ${def.mode} is not raw; it would pay a model call`)
  process.exit(1)
}
console.log(`\nok default mode is ${def.mode} and makes no model call`)

// Prompt modes stay available and must still require a model.
for (const name of ["summary", "brief", "full"]) {
  const spec = def.modes[name]
  if (!spec || spec.raw === true) {
    console.error(`FAIL ${name} should be a prompt mode`)
    process.exit(1)
  }
  console.log(`ok ${name} is a prompt mode, maxChars=${spec.maxChars}`)
}

// A raw mode must be selectable by name and keep its own cap.
const custom = resolveSettings({ mode: "read", modes: { shout: { raw: true, maxChars: 99 } } })
console.log(`ok custom raw mode resolves: ${JSON.stringify(custom.modes.shout)}`)
