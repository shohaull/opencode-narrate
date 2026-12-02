import type { Options, Settings } from "./types.ts"

export const DEFAULT_VOICE = "en-US-AvaNeural"
export const DEFAULT_MAX_CHARS = 1200

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

/**
 * Turn user options into Settings. One place decides every default, so the
 * speaker only reads concrete values.
 */
export function resolveSettings(options: Options): Settings {
  return {
    voice: asString(options.voice) ?? DEFAULT_VOICE,
    maxChars: typeof options.maxChars === "number" && options.maxChars > 0
      ? options.maxChars
      : DEFAULT_MAX_CHARS,
    debug: options.debug === true,
    player: Array.isArray(options.player) && options.player.length > 0 ? options.player : undefined,
    edge: {
      command: Array.isArray(options.edge?.command) && options.edge.command.length > 0 ? options.edge.command : undefined,
      rate: asString(options.edge?.rate) ?? "+0%",
      volume: asString(options.edge?.volume) ?? "+0%",
      pitch: asString(options.edge?.pitch) ?? "+0Hz",
    },
  }
}
