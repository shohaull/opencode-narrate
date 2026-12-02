import type { Plugin as PluginNs } from "@opencode/plugin"

type Context = Parameters<typeof PluginNs.define>["0"]["setup"] extends (context: infer C) => unknown ? C : never

import type { Reply } from "./types.ts"

type Message = Awaited<ReturnType<Context["session"]["context"]>>[number]

/**
 * Pull the last assistant message out of a session. v2 messages carry typed
 * content parts, so text lives in `content`, not `parts`.
 */
export function lastAssistant(messages: readonly Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.type === "assistant") return message
  }
  return undefined
}

export function messageText(message: Message | undefined): string {
  if (!message || message.type !== "assistant") return ""
  return message.content
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n\n")
}

export function messageModel(message: Message | undefined): Reply["model"] {
  if (!message || message.type !== "assistant") return undefined
  return { providerID: String(message.model.providerID), modelID: String(message.model.id) }
}

/** Read the finished reply for a session, or undefined when there is nothing to say. */
export async function resolveReply(ctx: Context, sessionID: string): Promise<Reply | undefined> {
  const messages = await ctx.session.context({ sessionID })
  const message = lastAssistant(messages)
  const text = messageText(message)
  if (!text.trim()) return undefined
  return { sessionID, text, model: messageModel(message) }
}
