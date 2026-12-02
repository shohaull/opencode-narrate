import type { Plugin as PluginNs } from "@opencode/plugin"

type Context = Parameters<typeof PluginNs.define>["0"]["setup"] extends (context: infer C) => unknown ? C : never

import { toSpeech, truncate } from "./text.ts"
import type { Reply, ResolvedMode, Settings } from "./types.ts"

/**
 * Turn a reply into speakable text.
 *
 * A raw mode returns the reply as written, with no model call, so the only cost
 * between the reply landing and audio starting is local text cleanup. A prompt
 * mode pays one model round trip and falls back to the raw reply when it fails.
 */
export async function rewrite(
  ctx: Context,
  reply: Reply,
  mode: ResolvedMode,
  settings: Settings,
  log: (message: string, detail?: unknown) => void,
): Promise<string> {
  const raw = toSpeech(reply.text)
  if (!raw) return ""

  // Fast path: nothing leaves the machine before synthesis.
  if (mode.raw) {
    log("rewrite.raw", { chars: raw.length })
    return truncate(raw, mode.maxChars)
  }

  const model = settings.model ?? reply.model
  if (!model) {
    log("rewrite.no-model")
    return truncate(raw, mode.maxChars)
  }

  try {
    const { text } = await ctx.experimental.generate.text({
      model: { providerID: model.providerID, id: model.modelID },
      prompt: `${mode.prompt}\n\n<reply>\n${raw}\n</reply>`,
    })
    const spoken = toSpeech(text)
    if (!spoken) throw new Error("model returned no speakable text")
    log("rewrite.ok", { model, chars: spoken.length })
    return truncate(spoken, mode.maxChars)
  } catch (error) {
    log("rewrite.failed", { model, error: error instanceof Error ? error.message : String(error) })
    return truncate(raw, mode.maxChars)
  }
}
