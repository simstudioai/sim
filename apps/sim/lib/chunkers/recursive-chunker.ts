import { createLogger } from '@sim/logger'
import { ChunkBudget } from '@/lib/chunkers/chunk-budget'
import { MAX_CHUNKING_SEPARATOR_LENGTH, MAX_CHUNKING_SEPARATORS } from '@/lib/chunkers/constants'
import type { Chunk, RecursiveChunkerOptions } from '@/lib/chunkers/types'
import {
  addOverlap,
  buildChunks,
  cleanText,
  estimateTokens,
  hasMultipleNonEmptyLiteralParts,
  iterateLiteralParts,
  iterateWordBoundaryChunks,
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

type SeparatorKeep = 'none' | 'prefix' | 'suffix'

interface SeparatorSpec {
  value: string
  keep: SeparatorKeep
}

const SUFFIX_RECIPE_SEPARATORS = new Set(['. ', '; '])
const PREFIX_RECIPE_SEPARATORS = new Set([
  '\n# ',
  '\n## ',
  '\n### ',
  '\n#### ',
  '\n##### ',
  '\n###### ',
  '\n> ',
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
])

function toRecipeSeparatorSpec(value: string): SeparatorSpec {
  if (SUFFIX_RECIPE_SEPARATORS.has(value)) return { value, keep: 'suffix' }
  if (PREFIX_RECIPE_SEPARATORS.has(value)) return { value, keep: 'prefix' }
  return { value, keep: 'none' }
}

export class RecursiveChunker {
  private readonly chunkSize: number
  private readonly chunkOverlap: number
  private readonly separators: SeparatorSpec[]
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

    if (usable.length > 0) {
      this.separators = usable.map((value) => ({ value, keep: 'none' as const }))
    } else {
      const recipe = options.recipe ?? 'plain'
      this.separators = RECIPES[recipe].map(toRecipeSeparatorSpec)
    }
  }

  private splitRecursively(
    text: string,
    chunks: string[],
    budget: ChunkBudget,
    separatorIndex = 0
  ): void {
    const tokenCount = estimateTokens(text)

    if (tokenCount <= this.chunkSize) {
      if (text.trim()) budget.add(chunks, text)
      return
    }

    /**
     * Advance past separators that do not split this text. Iterating rather
     * than recursing keeps stack depth independent of the separator count.
     */
    let index = separatorIndex
    let separatorSpec: SeparatorSpec = { value: '', keep: 'none' }

    while (index < this.separators.length) {
      separatorSpec = this.separators[index]

      if (separatorSpec.value === '') {
        index = this.separators.length
        break
      }

      if (hasMultipleNonEmptyLiteralParts(text, separatorSpec.value)) {
        break
      }

      index++
    }

    if (index >= this.separators.length) {
      const chunkSizeChars = tokensToChars(this.chunkSize)
      for (const part of iterateWordBoundaryChunks(text, chunkSizeChars)) {
        budget.add(chunks, part)
      }
      return
    }

    const { value: separator, keep } = separatorSpec
    const joiner = keep === 'prefix' ? '\n' : keep === 'suffix' ? ' ' : separator
    const prefixToken = keep === 'prefix' ? separator.slice(1) : ''
    const suffixToken = keep === 'suffix' ? separator.trimEnd() : ''

    const iterator = iterateLiteralParts(text, separator)
    let current = iterator.next()
    let partIndex = 0
    let currentChunk = ''

    while (!current.done) {
      const next = iterator.next()
      let part = current.value
      const isFirst = partIndex === 0
      const isLast = next.done === true
      partIndex++
      current = next

      if (!part.trim()) continue

      if (keep === 'prefix' && !isFirst) {
        part = prefixToken + part
      } else if (keep === 'suffix' && !isLast) {
        part = part + suffixToken
      }

      const testChunk = currentChunk + (currentChunk ? joiner : '') + part

      if (estimateTokens(testChunk) <= this.chunkSize) {
        currentChunk = testChunk
      } else {
        if (currentChunk.trim()) {
          budget.add(chunks, currentChunk.trim())
        }

        if (estimateTokens(part) > this.chunkSize) {
          this.splitRecursively(part, chunks, budget, index + 1)
          currentChunk = ''
        } else {
          currentChunk = part
        }
      }
    }

    if (currentChunk.trim()) {
      budget.add(chunks, currentChunk.trim())
    }
  }

  async chunk(content: string): Promise<Chunk[]> {
    if (!content?.trim()) {
      return []
    }

    const cleaned = cleanText(content)
    let chunks: string[] = []
    this.splitRecursively(cleaned, chunks, new ChunkBudget(this.maxChunks))

    if (this.chunkOverlap > 0) {
      const overlapChars = tokensToChars(this.chunkOverlap)
      chunks = addOverlap(chunks, overlapChars)
    }

    logger.info(`Chunked into ${chunks.length} recursive chunks`)
    return buildChunks(chunks, this.chunkOverlap)
  }
}
