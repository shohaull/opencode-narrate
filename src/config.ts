import type { BackendName, ModeSpec, Options, ResolvedMode, Settings } from "./types.ts"

export const DEFAULT_VOICE = "en-US-AvaNeural"
export const DEFAULT_OPENAI_BASE_URL = "http://localhost:20128/v1"
export const DEFAULT_MAX_CHARS = 1200

/**
 * Built-in modes. A user mode with the same name replaces the entry outright,
 * so overriding "summary" means supplying a complete prompt.
 */
export const BUILTIN_MODES: Record<string, ModeSpec> = {
  read: {
    raw: true,
    maxChars: DEFAULT_MAX_CHARS,
  },
  summary: {
    prompt: [
      "Rewrite the assistant reply below as spoken audio for a developer who just stepped away from the screen.",
      "Keep the decisions, the concrete facts, and the next action. Drop code, file paths, diffs, and command output.",
      "Speak in 2 or 3 sentences of plain prose. No markdown, no lists, no preamble, and never say that this is a summary.",
    ].join(" "),
    maxChars: 700,
  },
  full: {
    prompt: [
      "Rewrite the assistant reply below as spoken audio.",
      "Keep all of its meaning and order, but delete code blocks, file paths, diffs, tables, and command output, replacing each with one short spoken phrase.",
      "Plain prose only. No markdown, no lists, and no preamble.",
    ].join(" "),
    maxChars: DEFAULT_MAX_CHARS,
  },
  brief: {
    prompt: [
      "Rewrite the assistant reply below as a single spoken sentence that captures the main outcome.",
      "No markdown, no lists, and no preamble.",
    ].join(" "),
    maxChars: 240,
  },
}

const BACKENDS: readonly BackendName[] = ["edge-tts", "openai"]

const isBackend = (value: unknown): value is BackendName =>
  typeof value === "string" && (BACKENDS as readonly string[]).includes(value)

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

/** "providerID/modelID" -> { providerID, modelID }. Tolerates model IDs containing a slash. */
export function parseModel(value: string | undefined) {
  const trimmed = asString(value)
  if (!trimmed) return undefined
  const slash = trimmed.indexOf("/")
  if (slash < 1 || slash === trimmed.length - 1) return undefined
  return { providerID: trimmed.slice(0, slash), modelID: trimmed.slice(slash + 1) }
}

function resolveModes(modes: Options["modes"]): Settings["modes"] {
  const resolved: Record<string, ResolvedMode> = {}
  const add = (name: string, spec: ModeSpec) => {
    const previous = resolved[name]?.maxChars
    const maxChars = typeof spec.maxChars === "number" && spec.maxChars > 0
      ? spec.maxChars
      : previous ?? DEFAULT_MAX_CHARS
    if (spec.raw === true) {
      resolved[name] = { raw: true, maxChars }
      return
    }
    const prompt = typeof spec.prompt === "string" ? spec.prompt.trim() : ""
    if (!prompt) return
    resolved[name] = { prompt, maxChars }
  }
  for (const [name, spec] of Object.entries(BUILTIN_MODES)) add(name, spec)
  for (const [name, spec] of Object.entries(modes ?? {})) if (spec) add(name, spec)
  return resolved
}

/** The mode named in options, or the fast built-in. */
export const DEFAULT_MODE = "read"

/**
 * Turn user options into Settings. One place decides every default, so the
 * speaker and the backends only ever read concrete values.
 */
export function resolveSettings(options: Options, state: { mode?: string } = {}): Settings {
  const modes = resolveModes(options.modes)
  const requestedMode = state.mode ?? asString(options.mode) ?? DEFAULT_MODE
  const mode = requestedMode in modes ? requestedMode : DEFAULT_MODE
  const backend = isBackend(options.backend) ? options.backend : "edge-tts"

  const apiKeyEnv = asString(options.openai?.apiKeyEnv)
  const apiKey = asString(options.openai?.apiKey) ?? (apiKeyEnv ? asString(process.env[apiKeyEnv]) : undefined)

  return {
    backend,
    mode,
    model: parseModel(options.model),
    modes,
    voice: asString(options.voice) ?? (backend === "openai"
      ? asString(options.openai?.voice) ?? "alloy"
      : DEFAULT_VOICE),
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
