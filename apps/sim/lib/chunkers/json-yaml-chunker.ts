import { createLogger } from '@sim/logger'
import * as yaml from 'js-yaml'
import { ChunkBudget, ChunkLimitExceededError } from '@/lib/chunkers/chunk-budget'
import type { Chunk, ChunkerOptions } from '@/lib/chunkers/types'
import {
  estimateTokens,
  iterateLines,
  iterateLosslessWordBoundaryChunkSpans,
  normalizeTokenChunkSize,
  tokensToChars,
} from '@/lib/chunkers/utils'
import { measureYamlExpansion, type YamlExpansionLimits } from '@/lib/file-parsers/yaml-limits'
import { FILE_PARSER_YAML_LIMITS } from '@/lib/file-parsers/yaml-parser'

const logger = createLogger('JsonYamlChunker')

type JsonPrimitive = string | number | boolean | null
type JsonValue = JsonPrimitive | JsonObject | JsonArray
type JsonObject = { [key: string]: JsonValue }
type JsonArray = JsonValue[]
type BoundedChunkMetadataMode = 'text-offsets' | 'preserve-range'

const MAX_DEPTH = 5

/**
 * Smallest source ceiling this chunker imposes, so a knowledge base configured
 * with tiny chunks keeps structural chunking on documents it indexes perfectly
 * well today.
 */
const MIN_SOURCE_BYTES = 4 * 1024 * 1024

/**
 * How far a document may legitimately expand past its own source.
 *
 * `measureYamlExpansion` charges a flat per-node allowance, so a compact source
 * of small values is charged well above its own length — `[1,1,1]` costs about
 * 22 estimated bytes per element against two in source. An order of magnitude of
 * headroom therefore covers ordinary document shape, while alias expansion
 * overshoots it by several orders.
 */
const MAX_EXPANSION_RATIO = 16

/**
 * Longest source this chunker will parse: the most text it could ever emit, one
 * output budget's worth. A larger document cannot be indexed whole by any
 * chunker — `ChunkBudget` stops it either way — so parsing it buys nothing.
 */
function resolveMaxSourceBytes(maxChunks: number | undefined, chunkSize: number): number {
  if (maxChunks === undefined) return FILE_PARSER_YAML_LIMITS.maxSerializedBytes

  return Math.min(
    FILE_PARSER_YAML_LIMITS.maxSerializedBytes,
    Math.max(MIN_SOURCE_BYTES, maxChunks * tokensToChars(chunkSize))
  )
}

/**
 * What the document is allowed to expand to once it is walked as a tree.
 *
 * Structural chunking re-serializes what it parsed, so its cost follows the
 * document's *expanded* size rather than its source size, and `yaml.load`
 * resolves aliases into shared references — a sub-kilobyte source can carry tens
 * of megabytes of expansion. `ChunkBudget` cannot bound that: it counts emitted
 * chunks, and every parse and serialization happens before the first is emitted.
 *
 * Two expansions are admissible: one that stays within the output budget, and
 * one that stays proportionate to the source. Taking the larger of the two keeps
 * transient allocation tied to work the chunker would have done anyway, without
 * charging an ordinary large document for the estimator's per-node conservatism.
 * Neither is ever allowed past what the file parser itself would hand over.
 */
function resolveExpansionLimits(sourceBytes: number, maxSourceBytes: number): YamlExpansionLimits {
  return {
    /** Bytes bind here; every reached node charges some, so a self-referential anchor still terminates. */
    maxNodes: Number.MAX_SAFE_INTEGER,
    maxSerializedBytes: Math.min(
      FILE_PARSER_YAML_LIMITS.maxSerializedBytes,
      Math.max(maxSourceBytes, sourceBytes * MAX_EXPANSION_RATIO)
    ),
    maxDepth: FILE_PARSER_YAML_LIMITS.maxDepth,
  }
}

export class JsonYamlChunker {
  private chunkSize: number
  private minCharactersPerChunk: number
  private maxChunks?: number
  private readonly maxSourceBytes: number

  constructor(options: ChunkerOptions = {}) {
    this.chunkSize = normalizeTokenChunkSize(options.chunkSize ?? 1024, 'JSON/YAML chunk size')
    this.minCharactersPerChunk = options.minCharactersPerChunk ?? 100
    this.maxChunks = options.maxChunks
    this.maxSourceBytes = resolveMaxSourceBytes(this.maxChunks, this.chunkSize)
  }

  /**
   * Read `content` as JSON, falling back to YAML, and measure what the parsed
   * value expands to before anything materializes it.
   *
   * The source-length check comes first so oversized content is never parsed at
   * all; the expansion measurement then catches what length alone cannot — alias
   * expansion, and the indentation a pretty-printed re-serialization adds.
   */
  private parseWithinLimits(content: string): JsonValue | undefined {
    if (content.length > this.maxSourceBytes) {
      return this.reject(
        `source of ${content.length} characters exceeds the ${this.maxSourceBytes}-byte ceiling`
      )
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    } catch {
      try {
        parsed = yaml.load(content)
      } catch {
        return undefined
      }
    }

    if (parsed === undefined) return undefined

    const limits = resolveExpansionLimits(content.length, this.maxSourceBytes)
    const measured = measureYamlExpansion(parsed, limits)
    if (!measured.within) return this.reject(measured.reason)

    return parsed as JsonValue
  }

  private reject(reason: string): undefined {
    logger.warn(
      'Structured content exceeds the chunking expansion limits, declining to expand it',
      {
        reason,
      }
    )
    return undefined
  }

  /**
   * Chunk `content` as a structured object or array, or return `null` when it is
   * neither — including when its expanded form outgrows the ceiling above. The
   * caller then chooses another chunker for it.
   */
  static async chunkStructured(
    content: string,
    options: ChunkerOptions = {}
  ): Promise<Chunk[] | null> {
    const chunker = new JsonYamlChunker(options)
    const data = chunker.parseWithinLimits(content)
    if (data === null || typeof data !== 'object') return null

    return chunker.chunkParsed(data, content)
  }

  async chunk(content: string): Promise<Chunk[]> {
    const data = this.parseWithinLimits(content)
    if (data === undefined) return this.chunkAsText(content)

    return this.chunkParsed(data, content)
  }

  private chunkParsed(data: JsonValue, content: string): Chunk[] {
    try {
      const chunks: Chunk[] = []
      this.chunkStructuredData(data, [], 0, chunks, new ChunkBudget(this.maxChunks))

      const totalTokens = chunks.reduce((sum, c) => sum + c.tokenCount, 0)
      logger.info(`JSON chunking complete: ${chunks.length} chunks, ${totalTokens} total tokens`)

      return chunks
    } catch (error) {
      if (error instanceof ChunkLimitExceededError) throw error
      logger.info('Structured data chunking failed, falling back to text chunking')
      return this.chunkAsText(content)
    }
  }

  private chunkStructuredData(
    data: JsonValue,
    path: string[],
    depth: number,
    chunks: Chunk[],
    budget: ChunkBudget
  ): void {
    if (Array.isArray(data)) {
      this.chunkArray(data, path, depth, chunks, budget)
      return
    }

    if (typeof data === 'object' && data !== null) {
      this.chunkObject(data as JsonObject, path, depth, chunks, budget)
      return
    }

    const content = JSON.stringify(data, null, 2)
    const contextHeader = path.length > 0 ? `// ${path.join('.')}\n` : ''
    const contentTokens = estimateTokens(content)

    if (contentTokens > this.chunkSize) {
      this.chunkAsText(contextHeader + content, budget, chunks)
      return
    }

    if (content.length < this.minCharactersPerChunk) {
      return
    }

    const text = contextHeader + content
    this.addBoundedChunk(chunks, budget, {
      text,
      tokenCount: estimateTokens(text),
      metadata: { startIndex: 0, endIndex: text.length },
    })
  }

  /**
   * The path line that opens a nested chunk, and the tokens to reserve for it. A path
   * too long to leave room for content reserves nothing: reserving it would give every
   * item its own copy, so those chunks are split to size afterwards instead.
   */
  private describePath(path: string[]): { contextHeader: string; headerTokens: number } {
    const contextHeader = path.length > 0 ? `// ${path.join('.')}\n` : ''
    const tokens = estimateTokens(contextHeader)
    return { contextHeader, headerTokens: tokens <= this.chunkSize / 2 ? tokens : 0 }
  }

  private chunkArray(
    arr: JsonArray,
    path: string[],
    depth: number,
    chunks: Chunk[],
    budget: ChunkBudget
  ): void {
    let currentBatch: JsonValue[] = []

    const { contextHeader, headerTokens } = this.describePath(path)
    let currentTokens = headerTokens

    for (let i = 0; i < arr.length; i++) {
      const item = arr[i]
      /** Measured as the batch renders it: wrapping the item in an array indents every line. */
      const itemTokens = estimateTokens(JSON.stringify([item], null, 2))

      if (itemTokens > this.chunkSize) {
        if (currentBatch.length > 0) {
          this.addBoundedChunk(
            chunks,
            budget,
            this.buildBatchChunk(contextHeader, currentBatch, i - currentBatch.length, i - 1),
            'preserve-range'
          )
          currentBatch = []
          currentTokens = headerTokens
        }

        if (depth < MAX_DEPTH && typeof item === 'object' && item !== null) {
          this.chunkStructuredData(item, [...path, `[${i}]`], depth + 1, chunks, budget)
        } else {
          const text = contextHeader + JSON.stringify(item, null, 2)
          this.addBoundedChunk(
            chunks,
            budget,
            {
              text,
              tokenCount: estimateTokens(text),
              metadata: { startIndex: i, endIndex: i },
            },
            'preserve-range'
          )
        }
      } else if (currentTokens + itemTokens > this.chunkSize && currentBatch.length > 0) {
        this.addBoundedChunk(
          chunks,
          budget,
          this.buildBatchChunk(contextHeader, currentBatch, i - currentBatch.length, i - 1),
          'preserve-range'
        )
        currentBatch = [item]
        currentTokens = headerTokens + itemTokens
      } else {
        currentBatch.push(item)
        currentTokens += itemTokens
      }
    }

    if (currentBatch.length > 0) {
      this.addBoundedChunk(
        chunks,
        budget,
        this.buildBatchChunk(
          contextHeader,
          currentBatch,
          arr.length - currentBatch.length,
          arr.length - 1
        ),
        'preserve-range'
      )
    }
  }

  private chunkObject(
    obj: JsonObject,
    path: string[],
    depth: number,
    chunks: Chunk[],
    budget: ChunkBudget
  ): void {
    const entries = Object.entries(obj)

    const { contextHeader, headerTokens } = this.describePath(path)
    const text = contextHeader + JSON.stringify(obj, null, 2)
    const tokenCount = estimateTokens(text)

    if (tokenCount <= this.chunkSize || entries.length === 0) {
      this.addBoundedChunk(chunks, budget, {
        text,
        tokenCount,
        metadata: { startIndex: 0, endIndex: text.length },
      })
      return
    }

    let currentObj: JsonObject = {}
    let currentTokens = headerTokens

    for (const [key, value] of entries) {
      const valueStr = JSON.stringify({ [key]: value }, null, 2)
      const valueTokens = estimateTokens(valueStr)

      if (valueTokens > this.chunkSize) {
        if (Object.keys(currentObj).length > 0) {
          const objContent = contextHeader + JSON.stringify(currentObj, null, 2)
          this.addBoundedChunk(chunks, budget, {
            text: objContent,
            tokenCount: estimateTokens(objContent),
            metadata: { startIndex: 0, endIndex: objContent.length },
          })
          currentObj = {}
          currentTokens = headerTokens
        }

        if (depth < MAX_DEPTH && typeof value === 'object' && value !== null) {
          this.chunkStructuredData(value, [...path, key], depth + 1, chunks, budget)
        } else {
          this.chunkAsText(contextHeader + valueStr, budget, chunks)
        }
      } else if (
        currentTokens + valueTokens > this.chunkSize &&
        Object.keys(currentObj).length > 0
      ) {
        const objContent = contextHeader + JSON.stringify(currentObj, null, 2)
        this.addBoundedChunk(chunks, budget, {
          text: objContent,
          tokenCount: estimateTokens(objContent),
          metadata: { startIndex: 0, endIndex: objContent.length },
        })
        currentObj = { [key]: value }
        currentTokens = headerTokens + valueTokens
      } else {
        currentObj[key] = value
        currentTokens += valueTokens
      }
    }

    if (Object.keys(currentObj).length > 0) {
      const objContent = contextHeader + JSON.stringify(currentObj, null, 2)
      this.addBoundedChunk(chunks, budget, {
        text: objContent,
        tokenCount: estimateTokens(objContent),
        metadata: { startIndex: 0, endIndex: objContent.length },
      })
    }
  }

  private buildBatchChunk(
    contextHeader: string,
    batch: JsonValue[],
    startIdx: number,
    endIdx: number
  ): Chunk {
    const batchContent = contextHeader + JSON.stringify(batch, null, 2)
    return {
      text: batchContent,
      tokenCount: estimateTokens(batchContent),
      metadata: { startIndex: startIdx, endIndex: endIdx },
    }
  }

  private addBoundedChunk(
    chunks: Chunk[],
    budget: ChunkBudget,
    chunk: Chunk,
    metadataMode: BoundedChunkMetadataMode = 'text-offsets'
  ): void {
    if (chunk.tokenCount <= this.chunkSize) {
      budget.add(chunks, chunk)
      return
    }

    for (const segment of iterateLosslessWordBoundaryChunkSpans(
      chunk.text,
      tokensToChars(this.chunkSize)
    )) {
      budget.add(chunks, {
        text: segment.text,
        tokenCount: estimateTokens(segment.text),
        metadata:
          metadataMode === 'preserve-range'
            ? chunk.metadata
            : {
                startIndex: chunk.metadata.startIndex + segment.startIndex,
                endIndex: chunk.metadata.startIndex + segment.endIndex,
              },
      })
    }
  }

  private chunkAsText(
    content: string,
    budget: ChunkBudget = new ChunkBudget(this.maxChunks),
    chunks: Chunk[] = []
  ): Chunk[] {
    let currentChunk = ''
    let startIndex = 0

    for (const line of iterateLines(content)) {
      if (estimateTokens(line) > this.chunkSize) {
        if (currentChunk) {
          budget.add(chunks, {
            text: currentChunk,
            tokenCount: estimateTokens(currentChunk),
            metadata: { startIndex, endIndex: startIndex + currentChunk.length },
          })
          startIndex += currentChunk.length + 1
          currentChunk = ''
        }
        const lineStartIndex = startIndex
        for (const segment of iterateLosslessWordBoundaryChunkSpans(
          line,
          tokensToChars(this.chunkSize)
        )) {
          budget.add(chunks, {
            text: segment.text,
            tokenCount: estimateTokens(segment.text),
            metadata: {
              startIndex: lineStartIndex + segment.startIndex,
              endIndex: lineStartIndex + segment.endIndex,
            },
          })
        }
        startIndex += line.length + 1
        continue
      }

      const merged = currentChunk ? `${currentChunk}\n${line}` : line
      if (estimateTokens(merged) > this.chunkSize && currentChunk) {
        budget.add(chunks, {
          text: currentChunk,
          tokenCount: estimateTokens(currentChunk),
          metadata: { startIndex, endIndex: startIndex + currentChunk.length },
        })

        startIndex += currentChunk.length + 1
        currentChunk = line
      } else {
        currentChunk = merged
      }
    }

    const hasContentBesidesClosingBrackets = /[^\s\]}]/.test(currentChunk)
    if (hasContentBesidesClosingBrackets) {
      budget.add(chunks, {
        text: currentChunk,
        tokenCount: estimateTokens(currentChunk),
        metadata: { startIndex, endIndex: startIndex + currentChunk.length },
      })
    }

    return chunks
  }
}
