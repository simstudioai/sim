import { describe, expect, it, vi } from 'vitest'
import { JsonYamlChunker } from '@/lib/chunkers/json-yaml-chunker'

vi.mock('@/lib/tokenization', () => ({
  getAccurateTokenCount: (text: string) => Math.ceil(text.length / 4),
}))

vi.mock('@/lib/tokenization/estimators', () => ({
  estimateTokenCount: (text: string) => ({ count: Math.ceil(text.length / 4) }),
}))

describe('JsonYamlChunker', () => {
  it.each([
    0,
    -1,
    0.5,
    Number.NaN,
    Number.NEGATIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER,
  ])('rejects an invalid chunk size at construction: %s', (chunkSize) => {
    expect(() => new JsonYamlChunker({ chunkSize })).toThrow(
      'JSON/YAML chunk size must be a finite number between 1'
    )
  })

  describe('chunkStructured', () => {
    it('declines plain text that parses as a YAML scalar', async () => {
      await expect(
        JsonYamlChunker.chunkStructured('Hello, this is plain text.')
      ).resolves.toBeNull()
    })

    it('declines invalid JSON/YAML with unbalanced braces', async () => {
      await expect(
        JsonYamlChunker.chunkStructured('{invalid: json: content: {{')
      ).resolves.toBeNull()
    })

    it('declines an alias-expansion bomb instead of expanding it', async () => {
      const lines = ['a0: &a0 "lol"']
      for (let level = 1; level <= 7; level++) {
        lines.push(
          `a${level}: &a${level} [${Array(7)
            .fill(`*a${level - 1}`)
            .join(',')}]`
        )
      }
      lines.push('top: *a7')
      const bomb = lines.join('\n')

      const chunks = await JsonYamlChunker.chunkStructured(bomb, {
        chunkSize: 1024,
        minCharactersPerChunk: 1,
        maxChunks: 5000,
      })

      expect(chunks).toBeNull()
    })

    it('never parses source larger than one output budget', async () => {
      const oversized = JSON.stringify({ value: 'x'.repeat(5 * 1024 * 1024) })
      const parse = vi.spyOn(JSON, 'parse')

      try {
        await expect(
          JsonYamlChunker.chunkStructured(oversized, {
            chunkSize: 1024,
            minCharactersPerChunk: 1,
            maxChunks: 1024,
          })
        ).resolves.toBeNull()
        expect(parse).not.toHaveBeenCalled()
      } finally {
        parse.mockRestore()
      }
    })
  })

  describe('edge cases', () => {
    it('should fall back to bounded text chunking when YAML traversal fails', async () => {
      const chunker = new JsonYamlChunker({ chunkSize: 1000, minCharactersPerChunk: 1 })
      const cyclicYaml = ['root: &root', '  value: readable', '  self: *root'].join('\n')

      const chunks = await chunker.chunk(cyclicYaml)

      expect(chunks).toHaveLength(1)
      expect(chunks[0].text).toContain('&root')
      expect(chunks[0].text).toContain('readable')
    })
  })

  describe('large inputs', () => {
    it('splits a long single-line scalar to the configured chunk size', async () => {
      const chunker = new JsonYamlChunker({ chunkSize: 1024, minCharactersPerChunk: 1 })
      const json = JSON.stringify({ value: `START-${'x'.repeat(32_755)}-END` })

      const chunks = await chunker.chunk(json)

      expect(chunks.length).toBeGreaterThan(1)
      expect(chunks.every((chunk) => chunk.tokenCount <= 1024)).toBe(true)
      expect(chunks.some((chunk) => chunk.text.includes('START-'))).toBe(true)
      expect(chunks.some((chunk) => chunk.text.includes('-END'))).toBe(true)
    })

    it('splits a long scalar nested beyond the structured traversal depth', async () => {
      const chunker = new JsonYamlChunker({ chunkSize: 1024, minCharactersPerChunk: 1 })
      let nested: unknown = `START-${'x'.repeat(40_000)}-END`
      for (let depth = 0; depth < 6; depth++) nested = [nested]

      const chunks = await chunker.chunk(JSON.stringify(nested))

      expect(chunks.length).toBeGreaterThan(1)
      expect(chunks.every((chunk) => chunk.tokenCount <= 1024)).toBe(true)
      expect(chunks.some((chunk) => chunk.text.includes('START-'))).toBe(true)
      expect(chunks.some((chunk) => chunk.text.includes('-END'))).toBe(true)
    })
  })

  describe('content preservation', () => {
    it('keeps the last lines of an object nested beyond the traversal depth', async () => {
      let nested: unknown = {
        ...Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`field${i}`, `value ${i}`])),
        last: 'THE_END',
      }
      for (let depth = 0; depth < 7; depth++) nested = { child: nested }

      for (let chunkSize = 50; chunkSize <= 150; chunkSize += 10) {
        const chunks = await new JsonYamlChunker({ chunkSize }).chunk(JSON.stringify(nested))
        expect(chunks.some((chunk) => chunk.text.includes('THE_END'))).toBe(true)
      }
    })

    it.each([
      ['top-level', (items: unknown[]) => items],
      ['keyed', (items: unknown[]) => ({ organizationMembers: items })],
    ])('batches %s array items into chunks that each hold whole items', async (_, wrap) => {
      const items = Array.from({ length: 40 }, (_, id) => ({
        id,
        name: `user ${id}`,
        city: 'Oslo',
      }))

      for (let chunkSize = 100; chunkSize <= 200; chunkSize += 5) {
        const chunks = await new JsonYamlChunker({ chunkSize }).chunk(JSON.stringify(wrap(items)))

        expect(chunks.every((chunk) => chunk.tokenCount <= chunkSize)).toBe(true)
        expect(chunks.flatMap((chunk) => JSON.parse(chunk.text.replace(/^\/\/.*\n/, '')))).toEqual(
          items
        )
      }
    })

    it('does not repeat a path that fills the chunk for every item under it', async () => {
      const data = { ['k'.repeat(390)]: Array.from({ length: 1000 }, (_, i) => i) }
      const chunks = await new JsonYamlChunker({ chunkSize: 100 }).chunk(JSON.stringify(data))

      expect(chunks.length).toBeLessThan(100)
    })

    it.each([
      ['object', {}],
      ['array', []],
    ])('keeps an empty %s whose key is longer than a chunk', async (_, empty) => {
      const key = 'k'.repeat(500)
      const chunks = await new JsonYamlChunker({ chunkSize: 100 }).chunk(
        JSON.stringify({ [key]: empty })
      )

      expect(chunks.map((chunk) => chunk.text).join('')).toContain(key)
    })

    it('keeps a __proto__ key when batching the fields of an object', async () => {
      const json = `{"__proto__":{"field":"KEEP_ME"},"ok":"${'x'.repeat(300)}"}`
      const chunks = await new JsonYamlChunker({ chunkSize: 90 }).chunk(json)

      expect(chunks.some((chunk) => chunk.text.includes('KEEP_ME'))).toBe(true)
    })

    it('keeps a document that is a single short value', async () => {
      const chunks = await new JsonYamlChunker().chunk('"short note"')

      expect(chunks.map((chunk) => chunk.text)).toEqual(['"short note"'])
    })

    it('bounds lines nested beyond the traversal depth by their joined length', async () => {
      let nested: unknown = { v: Array.from({ length: 600 }, (_, i) => 100 + i) }
      for (let depth = 0; depth < 5; depth++) nested = { c: nested }

      const chunks = await new JsonYamlChunker({ chunkSize: 100 }).chunk(JSON.stringify(nested))

      expect(Math.max(...chunks.map((chunk) => chunk.text.length))).toBeLessThanOrEqual(400)
    })
  })

  describe('chunk metadata', () => {
    it('preserves every source character and offset when bounding oversized chunks', async () => {
      const key = 'p'.repeat(80)
      const value = { value: 'alpha beta gamma' }
      const expectedText = `// ${key}\n${JSON.stringify(value, null, 2)}`
      const chunker = new JsonYamlChunker({ chunkSize: 10, minCharactersPerChunk: 1 })

      const chunks = await chunker.chunk(JSON.stringify({ [key]: value }))

      expect(chunks.length).toBeGreaterThan(1)
      for (const chunk of chunks) {
        expect(expectedText.slice(chunk.metadata.startIndex, chunk.metadata.endIndex)).toBe(
          chunk.text
        )
      }
      expect(chunks.map((chunk) => chunk.text).join('')).toBe(expectedText)
    })

    it('preserves array item ranges when batch formatting requires bounded splits', async () => {
      const values = ['x0', 'x1', 'x2', 'x3']
      const chunker = new JsonYamlChunker({ chunkSize: 2, minCharactersPerChunk: 1 })

      const chunks = await chunker.chunk(JSON.stringify(values))

      expect(new Set(chunks.map((chunk) => JSON.stringify(chunk.metadata)))).toEqual(
        new Set(values.map((_, i) => JSON.stringify({ startIndex: i, endIndex: i })))
      )
      for (const chunk of chunks) {
        expect(chunk.tokenCount).toBeLessThanOrEqual(2)
      }
      expect(
        chunks
          .filter((chunk) => chunk.metadata.startIndex === 0)
          .map((chunk) => chunk.text)
          .join(' ')
      ).toContain('x0')
      expect(
        chunks
          .filter((chunk) => chunk.metadata.startIndex === 2)
          .map((chunk) => chunk.text)
          .join(' ')
      ).toContain('x2')
    })
  })
})
