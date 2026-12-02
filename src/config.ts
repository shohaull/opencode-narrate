import type { BackendName, Options, Settings } from "./types.ts"

export const DEFAULT_VOICE = "en-US-AvaNeural"
export const DEFAULT_OPENAI_BASE_URL = "http://localhost:20128/v1"
export const DEFAULT_MAX_CHARS = 1200

const BACKENDS: readonly BackendName[] = ["edge-tts", "openai"]

const isBackend = (value: unknown): value is BackendName =>
  typeof value === "string" && (BACKENDS as readonly string[]).includes(value)

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

/**
 * Turn user options into Settings. One place decides every default, so the
 * speaker and the backends only ever read concrete values.
 */
export function resolveSettings(options: Options): Settings {
  const backend = isBackend(options.backend) ? options.backend : "edge-tts"

  const apiKeyEnv = asString(options.openai?.apiKeyEnv)
  const apiKey = asString(options.openai?.apiKey) ?? (apiKeyEnv ? asString(process.env[apiKeyEnv]) : undefined)

  return {
    backend,
    voice: asString(options.voice) ?? (backend === "openai"
      ? asString(options.openai?.voice) ?? "alloy"
      : DEFAULT_VOICE),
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
    openai: {
      baseURL: asString(options.openai?.baseURL) ?? DEFAULT_OPENAI_BASE_URL,
      model: asString(options.openai?.model) ?? "tts-1",
      voice: asString(options.openai?.voice) ?? asString(options.voice) ?? "alloy",
      apiKey,
      extra: options.openai?.extra,
    },
  }
}
