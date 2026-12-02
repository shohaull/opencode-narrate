/**
 * File-based Edge TTS starts the first request early, then synthesizes the rest
 * in parallel. Keep that first request short without changing spoken order.
 */
const FIRST_CHUNK = 280

function cut(text: string): string {
  const window = text.slice(0, FIRST_CHUNK)
  const boundary = Math.max(window.lastIndexOf(", "), window.lastIndexOf(" "))
  return text.slice(0, boundary > FIRST_CHUNK * 0.4 ? boundary + 1 : FIRST_CHUNK).trim()
}

export function toChunks(text: string): string[] {
  const input = text.trim()
  if (!input) return []

  const sentence = input.match(/^.*?[.!?](?:\s|$)/)?.[0].trim()
  const first = sentence && sentence.length <= FIRST_CHUNK ? sentence : cut(input)
  const rest = input.slice(first.length).trim()
  return rest ? [first, rest] : [first]
}
