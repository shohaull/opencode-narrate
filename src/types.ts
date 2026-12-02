/**
 * Everything the plugin understands. This is the raw shape users type into
 * `plugins[].options` in opencode.json, so every field is optional and forgiving.
 */
export type Options = {
  /** Speak replies automatically. Toggled at runtime by /tts-on and /tts-off. */
  enabled?: boolean
  /** Edge voice to use. */
  voice?: string
  /** Maximum characters read from each reply. Defaults to 1200. */
  maxChars?: number
  /** Write diagnostics to the OpenCode log. */
  debug?: boolean
  /** edge-tts specific tuning. */
  edge?: EdgeOptions
  /** Audio player override, as an argv array. Overrides auto-detection. */
  player?: string[]
}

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

/**
 * The resolved, validated settings the rest of the plugin reads. Built once per
 * setup from Options, so downstream code never handles undefined defaults.
 */
export type Settings = {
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
}
