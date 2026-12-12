import { describe, expect, it } from 'vitest'
import { TokenChunker } from './token-chunker'

describe('TokenChunker', () => {
  describe('respects chunk size', () => {
    it.concurrent('should not produce chunks exceeding chunkSize tokens', async () => {
      const chunkSize = 50
      const chunker = new TokenChunker({ chunkSize })
      const text = 'This is a test sentence with several words. '.repeat(30)
      const chunks = await chunker.chunk(text)

      for (const chunk of chunks) {
        expect(chunk.tokenCount).toBeLessThanOrEqual(chunkSize)
      }
    })
  })

  describe('consistent coverage', () => {
    it.concurrent('should preserve all words across chunks for longer text', async () => {
      const chunker = new TokenChunker({ chunkSize: 20, chunkOverlap: 0 })
      const words = [
        'alpha',
        'bravo',
        'charlie',
        'delta',
        'echo',
        'foxtrot',
        'golf',
        'hotel',
        'india',
        'juliet',
      ]
      const originalText = `${words.join(' is a word and ')} is also a word.`
      const chunks = await chunker.chunk(originalText)

      const combined = chunks.map((c) => c.text).join(' ')
      for (const word of words) {
        expect(combined).toContain(word)
      }
    })

    it.concurrent('keeps all text when a chunk ends at a space before the overlap', async () => {
      const chunker = new TokenChunker({
        chunkSize: 20,
        chunkOverlap: 5,
        minCharactersPerChunk: 1,
      })
      const unbroken = Array.from({ length: 200 }, (_, i) => String.fromCodePoint(0x4e00 + i))
      const chunks = await chunker.chunk(`API ${unbroken.join('')}`)

      const combined = chunks.map((c) => c.text).join('')
      expect(unbroken.filter((character) => !combined.includes(character))).toEqual([])
    })
  })
})
