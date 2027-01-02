import type { Chunk } from '@/lib/chunkers/types'

const MAX_TOKEN_CHUNK_SIZE = Math.floor(Number.MAX_SAFE_INTEGER / 4)

/** 1 token ≈ 4 characters for English text */
export function estimateTokens(text: string): number {
  if (!text?.trim()) return 0
  return Math.ceil(text.length / 4)
}

export function tokensToChars(tokens: number): number {
  return tokens * 4
}

function assertPositiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer`)
  }
}

export function normalizeTokenChunkSize(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 1 || value > MAX_TOKEN_CHUNK_SIZE) {
    throw new Error(`${name} must be a finite number between 1 and ${MAX_TOKEN_CHUNK_SIZE}`)
  }
  return Math.floor(value)
}

export function cleanText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\t/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
}

/** Moves a cut that falls inside a surrogate pair (an emoji, a rare CJK character) to before it. */
export function avoidSplitPair(text: string, index: number): number {
  const splitsPair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(index - 1, index + 1))
  return splitsPair ? index - 1 : index
}

export function addOverlap(chunks: string[], overlapChars: number): string[] {
  if (overlapChars <= 0 || chunks.length <= 1) {
    return chunks
  }

  const result: string[] = []

  for (let i = 0; i < chunks.length; i++) {
    let chunk = chunks[i]

    if (i > 0) {
      const prevChunk = chunks[i - 1]
      const overlapLength = Math.min(overlapChars, prevChunk.length)
      const overlapText = prevChunk.slice(
        avoidSplitPair(prevChunk, prevChunk.length - overlapLength)
      )

      const wordBoundaryMatch = overlapText.match(/^\s*\S/)
      const cleanOverlap = wordBoundaryMatch
        ? overlapText.slice(overlapText.indexOf(wordBoundaryMatch[0].trim()))
        : overlapText

      if (cleanOverlap.trim()) {
        chunk = `${cleanOverlap.trim()} ${chunk}`
      }
    }

    result.push(chunk)
  }

  return result
}

export interface WordBoundaryChunkSpan {
  text: string
  startIndex: number
  endIndex: number
}

/** Iterates bounded word-aware source slices without trimming or skipping characters. */
export function* iterateLosslessWordBoundaryChunkSpans(
  text: string,
  chunkSizeChars: number
): Generator<WordBoundaryChunkSpan> {
  assertPositiveSafeInteger(chunkSizeChars, 'Lossless word-boundary chunk size')

  let startIndex = 0
  while (startIndex < text.length) {
    let endIndex = Math.min(startIndex + chunkSizeChars, text.length)
    if (endIndex < text.length) {
      const lastSpace = text.slice(startIndex, endIndex).lastIndexOf(' ')
      if (lastSpace > 0) endIndex = startIndex + lastSpace + 1
      else endIndex = Math.max(startIndex + 1, avoidSplitPair(text, endIndex))
    }
    yield { text: text.slice(startIndex, endIndex), startIndex, endIndex }
    startIndex = endIndex
  }
}

/** Iterates trimmed word-boundary chunks while preserving their source offsets. */
function* iterateWordBoundaryChunkSpans(
  text: string,
  chunkSizeChars: number,
  stepChars = chunkSizeChars
): Generator<WordBoundaryChunkSpan> {
  assertPositiveSafeInteger(chunkSizeChars, 'Word-boundary chunk size')

  let pos = 0

  while (pos < text.length) {
    let end = Math.min(pos + chunkSizeChars, text.length)

    if (end < text.length) {
      /** Searching the window alone keeps text without spaces linear. */
      const lastSpace = text.slice(pos, end + 1).lastIndexOf(' ')
      if (lastSpace > 0) end = pos + lastSpace
      else end = Math.max(pos + 1, avoidSplitPair(text, end))
    }

    const rawPart = text.slice(pos, end)
    const startIndex = pos + (rawPart.length - rawPart.trimStart().length)
    const endIndex = end - (rawPart.length - rawPart.trimEnd().length)
    if (endIndex > startIndex) {
      yield { text: text.slice(startIndex, endIndex), startIndex, endIndex }
    }

    if (end >= text.length) break
    /** `end` can snap back past the step; resuming beyond it would skip text. */
    const next = Math.min(pos + Math.max(1, stepChars), end)
    pos = Math.max(pos + 1, avoidSplitPair(text, next))
    while (pos < text.length && text[pos] === ' ') pos++
  }
}

export function* iterateWordBoundaryChunks(
  text: string,
  chunkSizeChars: number,
  stepChars = chunkSizeChars
): Generator<string> {
  for (const span of iterateWordBoundaryChunkSpans(text, chunkSizeChars, stepChars)) {
    yield span.text
  }
}

/** Iterates literal-separated parts while preserving String.split's raw part values. */
export function* iterateLiteralParts(text: string, separator: string): Generator<string> {
  if (!separator) {
    yield text
    return
  }

  let cursor = 0
  while (cursor <= text.length) {
    const next = text.indexOf(separator, cursor)
    if (next === -1) {
      yield text.slice(cursor)
      return
    }
    yield text.slice(cursor, next)
    cursor = next + separator.length
  }
}

export function hasMultipleNonEmptyLiteralParts(text: string, separator: string): boolean {
  let nonEmptyParts = 0
  for (const part of iterateLiteralParts(text, separator)) {
    if (!part.trim()) continue
    nonEmptyParts++
    if (nonEmptyParts === 2) return true
  }
  return false
}

/** Iterates lines without allocating an array proportional to line count. */
export function* iterateLines(text: string): Generator<string> {
  let cursor = 0
  while (cursor <= text.length) {
    const next = text.indexOf('\n', cursor)
    if (next === -1) {
      yield text.slice(cursor)
      return
    }
    yield text.slice(cursor, next)
    cursor = next + 1
  }
}

export function buildChunks(texts: string[], overlapTokens: number): Chunk[] {
  let previousEndIndex = 0
  const overlapChars = tokensToChars(overlapTokens)

  return texts.map((text, index) => {
    let startIndex: number
    let actualContentLength: number

    if (index === 0 || overlapTokens <= 0) {
      startIndex = previousEndIndex
      actualContentLength = text.length
    } else {
      const prevChunk = texts[index - 1]
      const overlapLength = Math.min(overlapChars, prevChunk.length, text.length)
      startIndex = previousEndIndex - overlapLength
      actualContentLength = text.length - overlapLength
    }

    const safeStart = Math.max(0, startIndex)
    const endIndex = safeStart + Math.max(0, actualContentLength)

    previousEndIndex = endIndex

    return {
      text,
      tokenCount: estimateTokens(text),
      metadata: {
        startIndex: safeStart,
        endIndex,
      },
    }
  })
}

export function resolveChunkerOptions(options: { chunkSize?: number; chunkOverlap?: number }): {
  chunkSize: number
  chunkOverlap: number
} {
  const chunkSize = normalizeTokenChunkSize(options.chunkSize ?? 1024, 'Chunk size')
  const maxOverlap = Math.floor(chunkSize * 0.5)
  return {
    chunkSize,
    chunkOverlap: Math.min(options.chunkOverlap ?? 0, maxOverlap),
  }
}
