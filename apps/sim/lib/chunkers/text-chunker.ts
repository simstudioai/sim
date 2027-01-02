import { ChunkBudget } from '@/lib/chunkers/chunk-budget'
import { splitBySeparators } from '@/lib/chunkers/separator-split'
import type { Chunk, ChunkerOptions } from '@/lib/chunkers/types'
import {
  addOverlap,
  buildChunks,
  cleanText,
  resolveChunkerOptions,
  tokensToChars,
} from '@/lib/chunkers/utils'

const SEPARATORS = [
  '\n---\n',
  '\n***\n',
  '\n___\n',
  '\n# ',
  '\n## ',
  '\n### ',
  '\n#### ',
  '\n##### ',
  '\n###### ',
  '\n\n',
  '\n',
  '. ',
  '! ',
  '? ',
  '; ',
  ', ',
  ' ',
] as const

export class TextChunker {
  private readonly chunkSize: number
  private readonly chunkOverlap: number
  private readonly maxChunks?: number

  constructor(options: ChunkerOptions = {}) {
    const resolved = resolveChunkerOptions(options)
    this.chunkSize = resolved.chunkSize
    this.chunkOverlap = resolved.chunkOverlap
    this.maxChunks = options.maxChunks
  }

  async chunk(text: string): Promise<Chunk[]> {
    if (!text?.trim()) {
      return []
    }

    const cleaned = cleanText(text)
    let chunks = splitBySeparators(cleaned, {
      chunkSize: this.chunkSize,
      separators: SEPARATORS,
      keepSeparators: true,
      budget: new ChunkBudget(this.maxChunks),
    })

    if (this.chunkOverlap > 0) {
      const overlapChars = tokensToChars(this.chunkOverlap)
      chunks = addOverlap(chunks, overlapChars)
    }

    return buildChunks(chunks, this.chunkOverlap)
  }
}
