import { Plugin } from "@opencode/plugin"
import { resolveSettings } from "./config.ts"
import { resolveReply } from "./reply.ts"
import { rewrite } from "./rewrite.ts"
import { backendFor, listVoices, play } from "./speech.ts"
import { toSpeech } from "./text.ts"
import type { Options, Settings } from "./types.ts"

export type { Options } from "./types.ts"

const STATE_KEY = "state"

type Persisted = { enabled?: boolean; mode?: string }

/**
 * Speak each finished reply aloud.
 *
 * Flow: `experimental.idle` fires when a session goes idle -> read the last
 * assistant message -> rewrite it for speech with the current mode -> synthesize
 * with the active backend -> play, one clip at a time.
 */
export default Plugin.define({
  id: "opencode-narrate",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const persisted = ((await ctx.storage.get(STATE_KEY).catch(() => undefined)) ?? {}) as Persisted

    let settings: Settings = resolveSettings(options, { mode: persisted.mode })
    let enabled = persisted.enabled ?? options.enabled ?? true
    const lastSpoken = new Map<string, string>()
    const logged = new Set<string>()

    /** Log once per unique message so a persistent failure cannot spam the log. */
    const log = (message: string, detail?: unknown) => {
      if (!settings.debug) return
      const line = `[narrate] ${message}`
      if (detail === undefined) console.log(line)
      else console.log(line, detail)
    }
    const warnOnce = (key: string, message: string, detail?: unknown) => {
      if (logged.has(key)) return
      logged.add(key)
      console.error(`[narrate] ${message}`, detail ?? "")
    }

    const persist = async (patch: Persisted) => {
      await ctx.storage.set(STATE_KEY, { enabled, mode: settings.mode, ...patch }).catch(() => {})
    }

    const speak = async (text: string) => {
      const spoken = toSpeech(text)
      if (!spoken) return
      const backend = backendFor(settings)
      const file = await backend.synthesize(spoken, settings)
      try {
        await play(file, settings)
      } finally {
        await backend.cleanup(file)
      }
    }

    const speakReply = async (sessionID: string) => {
      const reply = await resolveReply(ctx, sessionID)
      if (!reply) return
      if (lastSpoken.get(sessionID) === reply.text) return
      lastSpoken.set(sessionID, reply.text)

      const mode = settings.modes[settings.mode] ?? settings.modes.summary!
      const spoken = await rewrite(ctx, reply, mode, settings, log)
      if (!spoken) return
      log("speak", { sessionID, chars: spoken.length, mode: settings.mode })
      await speak(spoken)
    }

    // One pipeline per session, so overlapping idle events cannot double-speak.
    const running = new Map<string, Promise<void>>()
    const enqueue = (sessionID: string, work: () => Promise<void>) => {
      const previous = running.get(sessionID) ?? Promise.resolve()
      const next = previous.then(work, work).catch((error) => {
        warnOnce(`speak:${sessionID}:${String(error)}`, "speech failed", error instanceof Error ? error.message : error)
      })
      running.set(sessionID, next)
      void next.finally(() => {
        if (running.get(sessionID) === next) running.delete(sessionID)
      })
    }

    await ctx.session.hook("experimental.idle", ({ sessionID }) => {
      if (!enabled) return
      enqueue(sessionID, () => speakReply(sessionID))
    })

    await ctx.command.transform((editor) => {
      editor.add({
        name: "tts-on",
        description: "Enable automatic narration of replies",
        execute: async ({ sessionID }) => {
          enabled = true
          await persist({})
          await ctx.session.synthetic({ sessionID, text: "Narration on." })
        },
      })

      editor.add({
        name: "tts-off",
        description: "Disable automatic narration of replies",
        execute: async ({ sessionID }) => {
          enabled = false
          await persist({})
          await ctx.session.synthetic({ sessionID, text: "Narration off." })
        },
      })

      editor.add({
        name: "tts-mode",
        description: "Switch narration mode. Use /tts-mode with no argument to list modes",
        execute: async ({ sessionID, prompt }) => {
          const requested = prompt.text.trim().replace(/^\/tts-mode\s*/, "")
          const names = Object.keys(settings.modes).sort()
          if (!requested) {
            await ctx.session.synthetic({
              sessionID,
              text: `Narration mode is ${settings.mode}. Available: ${names.join(", ")}.`,
            })
            return
          }
          if (!(requested in settings.modes)) {
            await ctx.session.synthetic({
              sessionID,
              text: `Unknown narration mode ${requested}. Available: ${names.join(", ")}.`,
            })
            return
          }
          settings = resolveSettings(options, { mode: requested })
          await persist({})
          await ctx.session.synthetic({ sessionID, text: `Narration mode set to ${requested}.` })
        },
      })

      editor.add({
        name: "tts-speak",
        description: "Speak the given text aloud now",
        execute: async ({ sessionID, prompt }) => {
          const text = prompt.text.trim().replace(/^\/tts-speak\s*/, "")
          if (!text) return
          await speak(text).catch((error) => warnOnce("speak-text", "speech failed", String(error)))
          await ctx.session.synthetic({ sessionID, text: "" })
        },
      })

      editor.add({
        name: "tts-repeat",
        description: "Speak the last reply again",
        execute: async ({ sessionID }) => {
          lastSpoken.delete(sessionID)
          enqueue(sessionID, () => speakReply(sessionID))
        },
      })

      editor.add({
        name: "tts-voices",
        description: "List voices the active backend exposes",
        execute: async ({ sessionID }) => {
          const voices = await listVoices(settings).catch(() => [])
          const active = settings.voice
          const sample = voices.slice(0, 40)
          await ctx.session.synthetic({
            sessionID,
            text: voices.length === 0
              ? `${settings.backend} does not list voices. Active voice is ${active}.`
              : `Active voice is ${active}. Voices: ${sample.join(", ")}${voices.length > sample.length ? `, and ${voices.length - sample.length} more` : ""}.`,
          })
        },
      })

      editor.add({
        name: "tts-test",
        description: "Speak a short sample through the active backend",
        execute: async ({ sessionID }) => {
          const sample = `Narration test. Backend ${settings.backend}, voice ${settings.voice}, mode ${settings.mode}.`
          await speak(sample).catch((error) => warnOnce("speak-test", "speech test failed", String(error)))
          await ctx.session.synthetic({ sessionID, text: "" })
        },
      })
    })

    log("ready", { backend: settings.backend, mode: settings.mode, voice: settings.voice })
    return () => {
      running.clear()
      lastSpoken.clear()
    }
  },
})
