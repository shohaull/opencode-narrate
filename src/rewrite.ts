import type { Plugin as PluginNs } from "@opencode/plugin"

type Context = Parameters<typeof PluginNs.define>["0"]["setup"] extends (context: infer C) => unknown ? C : never

import { toSpeech, truncate } from "./text.ts"
import type { Reply, Settings } from "./types.ts"

/**
 * Rewrite a reply into spoken text with the configured model. Falls back to a
 * truncated raw reply, so a broken model degrades to speech instead of silence.
 */
export async function rewrite(
  ctx: Context,
  reply: Reply,
  mode: { readonly prompt: string; readonly maxChars: number },
  settings: Settings,
  log: (message: string, detail?: unknown) => void,
): Promise<string> {
  const raw = toSpeech(reply.text)
  if (!raw) return ""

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
