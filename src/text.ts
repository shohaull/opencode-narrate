/**
 * Reduce model output to something a voice can read. Pure functions only, so
 * this module stays testable without a running OpenCode.
 */

const THINK_TAGS = /<(think|thinking|reflection|reasoning)>[\s\S]*?<\/\1>/gi

/** Drop reasoning blocks, fenced code, inline code, tables, and link targets. */
export function stripNoise(input: string): string {
  return input
    .replace(THINK_TAGS, " ")
    .replace(/```[\s\S]*?```/g, " code block omitted. ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
}

/** Turn markdown structure into sentence breaks a TTS engine pauses at. */
export function stripMarkdown(input: string): string {
  return input
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/_([^_\n]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/^\s*[-*_]{3,}\s*$/gm, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, ". ")
    .replace(/\.\s*\./g, ".")
}

/** Keep characters an engine reads cleanly and collapse whitespace. */
export function normalizeSpeech(input: string): string {
  return input
    .replace(/[<>{}[\]|\\^~`]/g, " ")
    .replace(/https?:\/\/\S+/g, " link ")
    .replace(/(?:[A-Za-z]:)?(?:\/[\w.-]+){2,}/g, (match) => match.trim().split("/").filter(Boolean).pop() ?? " path ")
    .replace(/\s+/g, " ")
    .replace(/(\.\s*){2,}/g, ". ")
    .replace(/^[\s.,;:]+/, "")
    .trim()
}

/** Full pipeline: raw assistant text to speakable prose. */
export function toSpeech(input: string): string {
  return normalizeSpeech(stripMarkdown(stripNoise(input)))
}

/** Cut at a sentence boundary near the limit instead of mid-word. */
export function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const window = text.slice(0, maxChars)
  const boundary = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "))
  const cut = boundary > maxChars * 0.5 ? window.slice(0, boundary + 1) : window
  return `${cut.trim()}`
}
