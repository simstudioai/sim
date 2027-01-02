import { getAccurateTokenCount } from '@/lib/tokenization/accurate'

const MAX_TOKENIZER_PIECE_CHARACTERS = 4096
const MAX_TOKENIZED_CONTEXT_CHARACTERS = 128 * 1024
/**
 * Tokenizer merge work grows sharply with the length of an unbroken run of letters, symbols or
 * whitespace. Digits are left out because the tokenizer already splits them into short groups.
 */
const LONG_UNBROKEN_RUN = /\p{L}{128}|[^\s\p{L}\p{N}]{128}|\s{128}/u

/** Ends a piece before whitespace where possible, and never inside a surrogate pair. */
function findPieceEnd(text: string, start: number): number {
  const limit = start + MAX_TOKENIZER_PIECE_CHARACTERS
  if (limit >= text.length) return text.length
  for (let index = limit; index > start + MAX_TOKENIZER_PIECE_CHARACTERS / 2; index--) {
    if (text[index] === ' ' || text[index] === '\n') return index
  }
  const last = text.charCodeAt(limit - 1)
  return last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit
}

/**
 * Text is tokenized in bounded pieces. Very large text, and pieces with a long unbroken run, use
 * their UTF-8 byte length as a conservative token upper bound, keeping budgeting CPU bounded.
 */
export function getConversationTokenCount(text: string, model?: string): number {
  if (text.length > MAX_TOKENIZED_CONTEXT_CHARACTERS) return Buffer.byteLength(text, 'utf8')
  let total = 0
  let start = 0
  do {
    const end = findPieceEnd(text, start)
    const piece = text.slice(start, end)
    total += LONG_UNBROKEN_RUN.test(piece)
      ? Buffer.byteLength(piece, 'utf8')
      : getAccurateTokenCount(piece, model)
    start = end
  } while (start < text.length)
  return total
}
