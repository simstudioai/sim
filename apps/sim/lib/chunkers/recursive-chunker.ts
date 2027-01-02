import { createLogger } from '@sim/logger'
import { ChunkBudget } from '@/lib/chunkers/chunk-budget'
import { MAX_CHUNKING_SEPARATOR_LENGTH, MAX_CHUNKING_SEPARATORS } from '@/lib/chunkers/constants'
import { splitBySeparators } from '@/lib/chunkers/separator-split'
import type { Chunk, RecursiveChunkerOptions } from '@/lib/chunkers/types'
import {
  addOverlap,
  buildChunks,
  cleanText,
  resolveChunkerOptions,
  tokensToChars,
} from '@/lib/chunkers/utils'

const logger = createLogger('RecursiveChunker')

const RECIPES = {
  plain: ['\n\n', '\n', '. ', ' ', ''],
  markdown: [
    '\n---\n',
    '\n***\n',
    '\n___\n',
    '\n# ',
    '\n## ',
    '\n### ',
    '\n#### ',
    '\n##### ',
    '\n###### ',
    '\n```\n',
    '\n> ',
    '\n\n',
    '\n',
    '. ',
    ' ',
    '',
  ],
  code: [
    '\nfunction ',
    '\nclass ',
    '\nexport ',
    '\nconst ',
    '\nlet ',
    '\nvar ',
    '\nif ',
    '\nfor ',
    '\nwhile ',
    '\nswitch ',
    '\nreturn ',
    '\n\n',
    '\n',
    '; ',
    ' ',
    '',
  ],
} as const

export class RecursiveChunker {
  private readonly chunkSize: number
  private readonly chunkOverlap: number
  private readonly separators: readonly string[]
  /** Recipe separators are document text; configured ones are delimiters. */
  private readonly keepSeparators: boolean
  private readonly maxChunks?: number

  constructor(options: RecursiveChunkerOptions = {}) {
    const resolved = resolveChunkerOptions(options)
    this.chunkSize = resolved.chunkSize
    this.chunkOverlap = resolved.chunkOverlap
    this.maxChunks = options.maxChunks

    /**
     * Bounded here as well as at the API boundary: a config persisted before the
     * boundary bound existed would otherwise still cost one full document scan
     * per separator, synchronously, on every document it processes.
     *
     * An over-long separator is dropped rather than truncated — a truncated
     * separator matches where the configured one never did, silently re-cutting
     * the document, whereas dropping it behaves like a separator that finds no
     * match, which the split already handles.
     */
    const requested = options.separators ?? []
    const usable = requested
      .filter((separator) => separator.length <= MAX_CHUNKING_SEPARATOR_LENGTH)
      .slice(0, MAX_CHUNKING_SEPARATORS)

    if (usable.length < requested.length) {
      logger.warn(
        `Chunking config carries ${requested.length} separators; using ${usable.length} within the ${MAX_CHUNKING_SEPARATORS} × ${MAX_CHUNKING_SEPARATOR_LENGTH}-character bound`
      )
    }

    this.keepSeparators = usable.length === 0
    this.separators = this.keepSeparators ? RECIPES[options.recipe ?? 'plain'] : usable
  }

  async chunk(content: string): Promise<Chunk[]> {
    if (!content?.trim()) {
      return []
    }

    const cleaned = cleanText(content)
    let chunks = splitBySeparators(cleaned, {
      chunkSize: this.chunkSize,
      separators: this.separators,
      keepSeparators: this.keepSeparators,
      budget: new ChunkBudget(this.maxChunks),
    })

    if (this.chunkOverlap > 0) {
      const overlapChars = tokensToChars(this.chunkOverlap)
      chunks = addOverlap(chunks, overlapChars)
    }

    logger.info(`Chunked into ${chunks.length} recursive chunks`)
    return buildChunks(chunks, this.chunkOverlap)
  }
}
