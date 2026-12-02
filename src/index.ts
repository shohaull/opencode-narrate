import { Plugin } from "@opencode/plugin"
import { DEFAULT_MODE, resolveSettings } from "./config.ts"
import { resolveReply } from "./reply.ts"
import { rewrite } from "./rewrite.ts"
import { disposeSpeech, listVoices, speak, warmSpeech } from "./speech.ts"
import { toSpeech } from "./text.ts"
import { COMMANDS, parseArgs, type CommandHost } from "./commands.ts"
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
 *
 * Commands are declared in ./commands.ts and wired to this session's state here.
 */
export default Plugin.define({
  id: "opencode-narrate",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const persisted = ((await ctx.storage.get(STATE_KEY).catch(() => undefined)) ?? {}) as Persisted

    let chosenMode = persisted.mode
    let settings: Settings = resolveSettings(options, { mode: chosenMode })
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

    // Only persist `mode` when /tts-mode explicitly selected one, so /tts-on and
    // /tts-off do not freeze an old default mode across upgrades or config edits.
    const persist = async () => {
      const state: Persisted = chosenMode ? { enabled, mode: chosenMode } : { enabled }
      await ctx.storage.set(STATE_KEY, state).catch(() => {})
    }

    /** Clean arbitrary text and play it through the active backend. */
    const speakText = async (text: string) => {
      const spoken = toSpeech(text)
      if (!spoken) return
      await speak(spoken, settings)
    }

    /** Rewrite the last reply for the active mode and speak it. Returns what was spoken. */
    const narrate = async (sessionID: string, force = false): Promise<string | undefined> => {
      const reply = await resolveReply(ctx, sessionID)
      if (!reply) return undefined
      if (!force && lastSpoken.get(sessionID) === reply.text) return undefined
      lastSpoken.set(sessionID, reply.text)

      const mode = settings.modes[settings.mode] ?? settings.modes[DEFAULT_MODE]!
      const spoken = await rewrite(ctx, reply, mode, settings, log)
      if (!spoken) return undefined
      log("speak", { sessionID, chars: spoken.length, mode: settings.mode })
      await speak(spoken, settings)
      return spoken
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
      enqueue(sessionID, async () => void (await narrate(sessionID)))
    })

    const hostFor = (sessionID: string): CommandHost => ({
      sessionID,
      settings: () => settings,
      setMode: async (mode) => {
        chosenMode = mode
        settings = resolveSettings(options, { mode })
        await persist()
      },
      setEnabled: async (next) => {
        enabled = next
        if (enabled) void warmSpeech(settings)
        await persist()
      },
      speak: speakText,
      repeat: (id) => narrate(id, true),
      voices: () => listVoices(settings),
    })

    await ctx.command.transform((editor) => {
      for (const command of COMMANDS) {
        editor.add({
          name: command.name,
          description: command.description,
          execute: async ({ sessionID, prompt }) => {
            const host = hostFor(sessionID)
            let result
            try {
              result = await command.run(parseArgs(prompt.text), host)
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error)
              warnOnce(`${command.name}:${detail}`, `${command.name} failed`, detail)
              await ctx.session.synthetic({ sessionID, text: `${command.name} failed: ${detail}`, description: "narrate" })
              return
            }
            // Feedback goes to the user, never into a model turn. Empty text would
            // admit a blank message, so show the command name when there is nothing to say.
            if (result.message) {
              await ctx.session.synthetic({ sessionID, text: result.message, description: "narrate" })
            } else if (result.silent) {
              await ctx.session.synthetic({ sessionID, text: `/${command.name} done.`, description: "narrate" })
            }
          },
        })
      }
    })

    const abort = new AbortController()
    if (enabled) void warmSpeech(settings)

    // Warm the WebSocket when a reply begins streaming so the TLS/WS handshake
    // finishes while the model is still generating text.
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ["session.text.started"], signal: abort.signal })) {
          if (enabled && event.type === "session.text.started") void warmSpeech(settings)
        }
      } catch {
        // Stream ends when the plugin unloads.
      }
    })()

    log("ready", { backend: settings.backend, mode: settings.mode, voice: settings.voice })
    return () => {
      abort.abort()
      disposeSpeech()
      running.clear()
      lastSpoken.clear()
    }
  },
})
