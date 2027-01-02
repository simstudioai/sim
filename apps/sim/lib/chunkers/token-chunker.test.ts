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
    it.concurrent('keeps a short final chunk', async () => {
      const words = Array.from({ length: 34 }, (_, i) => `word${i}`)
      const chunks = await new TokenChunker({ chunkSize: 50 }).chunk(words.join(' '))

      expect(chunks.length).toBeGreaterThan(1)
      expect(chunks.flatMap((chunk) => chunk.text.split(' '))).toEqual(words)
    })

    it.concurrent('does not skip text when words are longer than the overlap step', async () => {
      const words = Array.from({ length: 12 }, (_, i) => `K${i}-${'x'.repeat(300)}-E${i}`)
      const chunks = await new TokenChunker({ chunkSize: 100, chunkOverlap: 20 }).chunk(
        words.join(' ')
      )

      const text = chunks.map((chunk) => chunk.text).join('\n')
      for (const word of words) expect(text).toContain(word)
    })
  })
})
