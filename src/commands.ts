import type { Settings } from "./types.ts"

/**
 * The text a user typed after the command name. The host strips the name before
 * calling us, so nothing here re-parses its own command out of the line.
 */
export type Args = { readonly text: string; readonly words: readonly string[] }

export function parseArgs(text: string): Args {
  const trimmed = (text ?? "").trim()
  return { text: trimmed, words: trimmed ? trimmed.split(/\s+/) : [] }
}

/**
 * What a command needs from the session it runs in. Kept narrow so the handlers
 * stay free of the plugin context and can be exercised without a host.
 */
export type CommandHost = {
  /** The session the command was run in. */
  readonly sessionID: string
  /** The settings this command should act on. */
  readonly settings: () => Settings
  /** Switch mode and persist the choice. */
  readonly setMode: (mode: string) => Promise<void>
  /** Turn automatic narration on or off and persist the choice. */
  readonly setEnabled: (enabled: boolean) => Promise<void>
  /** Speak text now, through the active backend. */
  readonly speak: (text: string) => Promise<void>
  /**
   * Re-run narration for the last reply in a session. Resolves to the text that
   * was spoken, or undefined when there was nothing to repeat.
   */
  readonly repeat: (sessionID: string) => Promise<string | undefined>
  /** Voices the active backend offers. */
  readonly voices: () => Promise<string[]>
}

export type CommandResult = {
  /** Shown to the user as a synthetic message. */
  readonly message?: string
  /** The command did its job and has nothing worth saying beyond that. */
  readonly silent?: boolean
}

/**
 * A command is a name, a description the palette shows, and a function from the
 * arguments after the name to a result. Nothing here reads the command name.
 */
export type Command = {
  readonly name: string
  readonly description: string
  readonly run: (args: Args, host: CommandHost) => Promise<CommandResult>
}

const modeList = (settings: Settings) => Object.keys(settings.modes).sort().join(", ")

export const COMMANDS: readonly Command[] = [
  {
    name: "tts-on",
    description: "Speak each finished reply aloud",
    run: async (_args, host) => {
      await host.setEnabled(true)
      return { message: "Narration on." }
    },
  },
  {
    name: "tts-off",
    description: "Stop speaking replies, keeping the current mode",
    run: async (_args, host) => {
      await host.setEnabled(false)
      return { message: "Narration off." }
    },
  },
  {
    name: "tts-mode",
    description: "Switch how much is spoken. Use /tts-mode with no argument to list modes",
    run: async (args, host) => {
      const settings = host.settings()
      if (!args.text) {
        return { message: `Mode is ${settings.mode}. Available: ${modeList(settings)}.` }
      }
      const requested = args.words[0]!
      if (!(requested in settings.modes)) {
        return { message: `No mode named ${requested}. Available: ${modeList(settings)}.` }
      }
      await host.setMode(requested)
      return { message: `Mode set to ${requested}.` }
    },
  },
  {
    name: "tts-speak",
    description: "Speak the text after the command",
    run: async (args, host) => {
      if (!args.text) return { message: "Nothing to speak. Try /tts-speak hello." }
      await host.speak(args.text)
      return { silent: true }
    },
  },
  {
    name: "tts-repeat",
    description: "Speak the last reply again",
    run: async (_args, host) => {
      const spoken = await host.repeat(host.sessionID)
      if (!spoken) return { message: "No reply to repeat yet." }
      return { silent: true }
    },
  },
  {
    name: "tts-voices",
    description: "List the voices the active backend offers",
    run: async (_args, host) => {
      const settings = host.settings()
      const voices = await host.voices()
      if (voices.length === 0) {
        return { message: `${settings.backend} does not list voices. Active voice is ${settings.voice}.` }
      }
      const sample = voices.slice(0, 40)
      const more = voices.length > sample.length ? `, and ${voices.length - sample.length} more` : ""
      return { message: `Active voice is ${settings.voice}. Voices: ${sample.join(", ")}${more}.` }
    },
  },
  {
    name: "tts-test",
    description: "Speak a short sample through the active backend",
    run: async (_args, host) => {
      const settings = host.settings()
      await host.speak(`Narration test. Backend ${settings.backend}, voice ${settings.voice}, mode ${settings.mode}.`)
      return { silent: true }
    },
  },
]
