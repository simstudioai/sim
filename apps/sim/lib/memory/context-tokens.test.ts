import {
  tokenizationAccurateMock,
  tokenizationAccurateMockFns,
} from '@sim/testing/mocks/tokenization-accurate.mock'
import { describe, expect, it, vi } from 'vitest'
import { getConversationTokenCount } from '@/lib/memory/context-tokens'
import { getAccurateTokenCount } from '@/lib/tokenization/accurate'

vi.mock('@/lib/tokenization/accurate', () => tokenizationAccurateMock)

tokenizationAccurateMockFns.mockGetAccurateTokenCount.mockReturnValue(7)

describe('bounded Agent context token estimation', () => {
  it('uses model tokenization for short ordinary context', () => {
    expect(getConversationTokenCount('Review the previous confirmed tool result.', 'model')).toBe(7)
    expect(getAccurateTokenCount).toHaveBeenCalledOnce()
  })

  it.each(['x'.repeat(140_000), 'ab'.repeat(70_000), '🌍'.repeat(70_000), 'x'.repeat(128)])(
    'bypasses expensive tokenizer work for large or repetitive context',
    (text) => {
      expect(getConversationTokenCount(text, 'model')).toBe(Buffer.byteLength(text, 'utf8'))
      expect(getAccurateTokenCount).not.toHaveBeenCalled()
    }
  )

  it('keeps tokenizing ordinary text past one piece instead of counting bytes', () => {
    const text = 'The invoice was approved on Tuesday. '.repeat(300)

    expect(getConversationTokenCount(text, 'model')).toBe(21)
    const pieces = vi.mocked(getAccurateTokenCount).mock.calls.map(([piece]) => piece)
    expect(pieces).toHaveLength(3)
    expect(pieces.join('')).toBe(text)
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThanOrEqual(4096)
  })

  it('never splits a surrogate pair between pieces', () => {
    const text = '🌍🌎x'.repeat(2_000)

    getConversationTokenCount(text, 'model')

    const pieces = vi.mocked(getAccurateTokenCount).mock.calls.map(([piece]) => piece)
    expect(pieces.join('')).toBe(text)
    expect(pieces.some((piece) => /\p{Surrogate}/u.test(piece))).toBe(false)
  })

  it.each(['ab'.repeat(2_000), '!?'.repeat(2_000), ' \n'.repeat(2_000), '🌍🌎'.repeat(2_000)])(
    'counts bytes for short text with a long unbroken run of different characters',
    (text) => {
      expect(getConversationTokenCount(text, 'model')).toBe(Buffer.byteLength(text, 'utf8'))
      expect(getAccurateTokenCount).not.toHaveBeenCalled()
    }
  )
})
