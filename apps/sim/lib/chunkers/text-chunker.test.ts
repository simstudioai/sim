import { describe, expect, it } from 'vitest'
import { TextChunker } from './text-chunker'

describe('TextChunker', () => {
  describe('chunk size limits (tokens)', () => {
    it.concurrent('should respect chunk size limit', async () => {
      const chunkSize = 50
      const chunker = new TextChunker({ chunkSize })
      const text = 'This is a test sentence. '.repeat(20)
      const chunks = await chunker.chunk(text)

      for (const chunk of chunks) {
        expect(chunk.tokenCount).toBeLessThanOrEqual(chunkSize + 5)
      }
    })
  })

  describe('edge cases', () => {
    it.concurrent('keeps headings and punctuation when a chunk ends at them', async () => {
      const text = [
        '# Guide',
        'Is the first one here? The second is here! Then a third; and, finally, a fourth.',
        '## Setup',
        'Install the tools. Run the command.',
        '---',
        '## Usage',
        'Open the app. Sign in.',
      ].join('\n\n')
      const chunks = await new TextChunker({ chunkSize: 8 }).chunk(text)

      expect(chunks.length).toBeGreaterThan(6)
      expect(chunks.every((chunk) => chunk.tokenCount <= 8)).toBe(true)
      expect(
        chunks
          .map((chunk) => chunk.text)
          .join(' ')
          .split(/\s+/)
      ).toEqual(text.split(/\s+/))
      expect(chunks.some((chunk) => chunk.text.startsWith('## Usage'))).toBe(true)
    })

    it.concurrent('keeps a line that exactly fills a chunk whole', async () => {
      const lines = ['a', 'b', 'c'].map((letter) => `${letter.repeat(19)} ${letter.repeat(20)}`)
      const chunks = await new TextChunker({ chunkSize: 10 }).chunk(lines.join('\n'))

      expect(chunks.map((chunk) => chunk.text)).toEqual(lines)
    })
  })

  describe('boundary conditions', () => {
    it.concurrent('should handle text exactly at chunk size boundary', async () => {
      const chunker = new TextChunker({ chunkSize: 10 })
      const text = 'A'.repeat(40)
      const chunks = await chunker.chunk(text)

      expect(chunks).toHaveLength(1)
      expect(chunks[0].tokenCount).toBe(10)
    })
  })
})
