import type { ChunkBudget } from '@/lib/chunkers/chunk-budget'
import {
  estimateTokens,
  hasMultipleNonEmptyLiteralParts,
  iterateLiteralParts,
  iterateWordBoundaryChunks,
  tokensToChars,
} from '@/lib/chunkers/utils'

interface SeparatorSplitOptions {
  chunkSize: number
  /** Tried in order. An empty separator goes straight to word-boundary splitting. */
  separators: readonly string[]
  /**
   * Whether separators are document text that every chunk must keep (`\n## `, `. `),
   * or delimiters that are dropped wherever a chunk ends.
   */
  keepSeparators: boolean
  budget: ChunkBudget
}

/**
 * Splits `text` into chunks of at most `chunkSize` tokens, cutting at the first
 * separator that divides it and recursing into parts that are still too large.
 */
export function splitBySeparators(text: string, options: SeparatorSplitOptions): string[] {
  const chunks: string[] = []
  splitInto(chunks, text.trim(), options, 0)
  return chunks
}

function splitInto(
  chunks: string[],
  text: string,
  options: SeparatorSplitOptions,
  separatorIndex: number
): void {
  const { chunkSize, separators, keepSeparators, budget } = options
  /** Kept separators leave whitespace at the edges of a part, and chunks are stored trimmed. */
  const fits = (candidate: string) =>
    estimateTokens(keepSeparators ? candidate.trim() : candidate) <= chunkSize

  if (fits(text)) {
    if (text) budget.add(chunks, text)
    return
  }

  /**
   * Advance past separators that do not split this text. Iterating rather
   * than recursing keeps stack depth independent of the separator count.
   */
  let index = separatorIndex
  while (separators[index] && !hasMultipleNonEmptyLiteralParts(text, separators[index])) index++

  const separator = separators[index]
  if (!separator) {
    for (const part of iterateWordBoundaryChunks(text, tokensToChars(chunkSize))) {
      budget.add(chunks, part)
    }
    return
  }

  const parts = keepSeparators
    ? iteratePartsWithSeparator(text, separator)
    : iterateLiteralParts(text, separator)
  const joiner = keepSeparators ? '' : separator
  let current = ''

  for (const part of parts) {
    if (!part.trim()) continue

    const merged = current ? current + joiner + part : part
    if (fits(merged)) {
      current = merged
      continue
    }

    if (current) budget.add(chunks, current.trim())
    if (fits(part)) {
      current = part
    } else {
      splitInto(chunks, part, options, index + 1)
      current = ''
    }
  }

  if (current) budget.add(chunks, current.trim())
}

/**
 * Cuts after the first character of each separator, so the parts concatenate back
 * to `text`. That character is whitespace or closing punctuation (`. `), which belongs
 * to the part before, and the rest is either a space or the heading marker or keyword
 * (`\n## `, `\nfunction `) that opens the part after.
 */
function* iteratePartsWithSeparator(text: string, separator: string): Generator<string> {
  let start = 0
  let match = text.indexOf(separator)
  while (match !== -1) {
    yield text.slice(start, match + 1)
    start = match + 1
    match = text.indexOf(separator, match + separator.length)
  }
  yield text.slice(start)
}
