import { createLogger } from '@sim/logger'
import { ChunkBudget } from '@/lib/chunkers/chunk-budget'
import type { Chunk, ChunkerOptions } from '@/lib/chunkers/types'
import {
  buildChunks,
  cleanText,
  iterateWordBoundaryChunks,
  resolveChunkerOptions,
  tokensToChars,
} from '@/lib/chunkers/utils'

const logger = createLogger('TokenChunker')

export class TokenChunker {
  private readonly chunkSize: number
  private readonly chunkOverlap: number
  private readonly maxChunks?: number

  constructor(options: ChunkerOptions = {}) {
    const resolved = resolveChunkerOptions(options)
    this.chunkSize = resolved.chunkSize
    this.chunkOverlap = resolved.chunkOverlap
    this.maxChunks = options.maxChunks
  }

  async chunk(content: string): Promise<Chunk[]> {
    if (!content?.trim()) {
      return []
    }

    const cleaned = cleanText(content)
    const budget = new ChunkBudget(this.maxChunks)
    const chunkSizeChars = tokensToChars(this.chunkSize)
    const stepChars = chunkSizeChars - tokensToChars(this.chunkOverlap)

    const chunks: string[] = []
    for (const chunk of iterateWordBoundaryChunks(cleaned, chunkSizeChars, stepChars)) {
      budget.add(chunks, chunk)
    }

    logger.info(`Chunked into ${chunks.length} token-based chunks`)
    return buildChunks(chunks, this.chunkOverlap)
  }
}
