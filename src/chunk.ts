/**
 * Split speakable text into the units we synthesize separately.
 *
 * edge-tts spends about a second connecting before it produces any audio, and
 * that cost barely grows with the length of the text. Sending several short
 * requests at once therefore finishes far sooner than one long request, and the
 * first one is ready early enough to start playing while the rest are still in
 * flight. Sentences are the natural unit: long enough to sound right, short
 * enough that the first one lands fast.
 */

/** A single sentence longer than this is cut at a word boundary. */
const MAX_CHUNK = 280
/**
 * How many chunks to synthesize. Each request pays about a second of fixed
 * connection cost, but requests also contend with each other, so a wide fan-out
 * makes the first clip slower rather than faster. Measured on edge-tts: two
 * chunks beat four by about 100 ms for time-to-first-sound.
 */
const MAX_CHUNKS = 2

/** Cut one over-long sentence at word or clause boundaries. */
function splitLong(sentence: string, max: number): string[] {
  const out: string[] = []
  let rest = sentence
  while (rest.length > max) {
    const window = rest.slice(0, max)
    const boundary = Math.max(window.lastIndexOf(", "), window.lastIndexOf(" "))
    const at = boundary > max * 0.4 ? boundary + 1 : max
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  if (rest) out.push(rest)
  return out
}

/**
 * Sentence chunks, in order. The first sentence is sent alone so its request is
 * not competing with a large one, and the remainder travels as a single request.
 */
export function toChunks(text: string, max = MAX_CHUNK): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((sentence) => (sentence.length > max ? splitLong(sentence, max) : [sentence]))

  if (sentences.length <= 1) return sentences

  // Measured optimum: the first sentence goes alone, everything after it rides in
  // one request. A lone first sentence returns fast, and the long tail is hidden
  // behind the first clip's playback.
  const first = sentences[0]!
  const rest = sentences.slice(1).join(" ")
  if (!rest) return [first]
  const pieces = [first, ...(rest.length > max ? splitLong(rest, max) : [rest])]
  // Never fan out past the optimum: fold any surplus back into the tail.
  return pieces.length <= MAX_CHUNKS ? pieces : [first, pieces.slice(1).join(" ")]
}
