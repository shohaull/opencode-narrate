/**
 * Everything the plugin understands. This is the raw shape users type into
 * `plugins[].options` in opencode.json, so every field is optional and forgiving.
 */
export type Options = {
  /** Speak replies automatically. Toggled at runtime by /tts-on and /tts-off. */
  enabled?: boolean
  /** Which speech backend to use. */
  backend?: BackendName
  /** Voice for the active backend. */
  voice?: string
  /** Maximum characters read from each reply. Defaults to 1200. */
  maxChars?: number
  /** Write diagnostics to the OpenCode log. */
  debug?: boolean
  /** edge-tts specific tuning. */
  edge?: EdgeOptions
  /** OpenAI-compatible speech endpoint. */
  openai?: OpenAIOptions
  /** Audio player override, as an argv array. Overrides auto-detection. */
  player?: string[]
}

export type BackendName = "edge-tts" | "openai"

export type EdgeOptions = {
  /** Executable argv for edge-tts. Defaults to a managed Python venv, then PATH. */
  command?: string[]
  /** Defaults to "+0%". */
  rate?: string
  /** Defaults to "+0%". */
  volume?: string
  /** Defaults to "+0Hz". */
  pitch?: string
}

export type OpenAIOptions = {
  /** Defaults to "http://localhost:20128/v1". */
  baseURL?: string
  /** Defaults to "tts-1". */
  model?: string
  /** Defaults to "alloy". */
  voice?: string
  /** Inline key. Prefer apiKeyEnv so keys stay out of config files. */
  apiKey?: string
  /** Name of an environment variable holding the key. */
  apiKeyEnv?: string
  /** Extra fields merged into the request body, e.g. { response_format: "mp3" }. */
  extra?: Record<string, unknown>
}

/**
 * The resolved, validated settings the rest of the plugin reads. Built once per
 * setup from Options, so downstream code never handles undefined defaults.
 */
export type Settings = {
  readonly backend: BackendName
  readonly voice: string
  readonly maxChars: number
  readonly debug: boolean
  readonly player?: readonly string[]
  readonly edge: {
    readonly command?: readonly string[]
    readonly rate: string
    readonly volume: string
    readonly pitch: string
  }
  readonly openai: {
    readonly baseURL: string
    readonly model: string
    readonly voice: string
    readonly apiKey?: string
    readonly extra?: Readonly<Record<string, unknown>>
  }
}

/** A reply, resolved down to the text a speaker can work from. */
export type Reply = {
  readonly sessionID: string
  readonly text: string
}
