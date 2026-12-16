import { sha256Hex } from '@sim/security/hash'
import { truncateAtCodePoint } from '@sim/utils/string'
import { z } from 'zod'
import { createGleanTransientError, GleanGoneError, GleanUnreadableError } from '@/lib/glean/errors'
import { type GleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
import { splitMemoryTopics } from '@/lib/glean/readers/memory-topics'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanMemoryItem, GleanOtherRef } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

/** The tool gives ten when it is not told how many. */
const LIMIT = 1_000
/**
 * Where Glean may stop by itself, below what it is asked for. An answer of exactly this many could
 * have been cut off, so nothing missing from it is taken for deleted. None is lower, since Glean is
 * known not to cut off an answer of 70.
 */
const POSSIBLE_CEILINGS: ReadonlySet<number> = new Set([100, 200, 250, 500, LIMIT])
const PAGE_SIZE = 200

const TITLE_MAX_LENGTH = 200
/** How much of a memory without a name stands in for one. */
const NAMELESS_TITLE_LENGTH = 80
const TEXT_MAX_LENGTH = 100_000

/** Glean's own assistant. Every other source is a tool that saves its memories to Glean. */
const GLEAN = 'GleanAssistant'
const SAVED_BY_PERSON = 'UserDefinedMemories'
/** Records of what the person did, which are nothing to remember. */
const LOGS: ReadonlySet<string> = new Set(['DailySessionLog', 'DailyActivityLog'])
/** Whole files with a project's instructions for a tool, such as its CLAUDE.md. */
const PROJECT_FILES = 'NativeMemories'
/** Where a tool saves that Glean has no name for. */
const UNNAMED_TOOLS = 'Shared'

const TOOL_NAMES: ReadonlyMap<string, string> = new Map([
  ['ClaudeCode', 'Claude Code'],
  ['ClaudeDesktop', 'Claude'],
  ['CursorAgent', 'Cursor'],
  ['VSCode', 'VS Code'],
  ['GleanTau', 'Glean'],
])

const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .optional()
  .catch(undefined)

const entrySchema = z.object({
  id: z.string().min(1),
  category: z.string(),
  source: z.string(),
  content: z.string(),
  createdAt: instant,
  updatedAt: instant,
  metadata: z.record(z.string(), z.unknown()).optional().catch(undefined),
})
type Entry = z.output<typeof entrySchema>

/** Without any memories the answer has only its source. */
const answerSchema = z.object({ source: z.string(), memories: z.array(z.unknown()).optional() })

interface Listing {
  memories: ReadonlyMap<string, GleanMemoryItem>
  notImportable: number
  /** False when a memory may be missing from it that Glean still has. */
  isWhole: boolean
}

function toolOf({ source, metadata }: Entry): string {
  const said = metadata?.['payload.source'] ?? metadata?.proposed_memory_source
  const name = source === UNNAMED_TOOLS && typeof said === 'string' ? said : source
  if (name === UNNAMED_TOOLS || name.trim() === '') return 'another AI tool'
  return TOOL_NAMES.get(name) ?? truncateAtCodePoint(name, NAMELESS_TITLE_LENGTH)
}

function titleOf(name: string | null, text: string): string {
  if (name !== null) return truncateAtCodePoint(name, TITLE_MAX_LENGTH, '')
  return truncateAtCodePoint(text.replace(/\s+/gu, ' ').trim(), NAMELESS_TITLE_LENGTH)
}

/** What an entry comes to: its memories, or null for one that can never be imported. */
function memoriesIn(entry: Entry): GleanMemoryItem[] | null {
  const { id, category, source, content, createdAt, updatedAt } = entry
  if (category === PROJECT_FILES || (source === GLEAN && category !== SAVED_BY_PERSON)) return null
  const savedBy = source === GLEAN ? undefined : toolOf(entry)
  const parts = savedBy
    ? [{ externalId: id, name: null, text: content.trim() }]
    : splitMemoryTopics(content).map(({ key, ...topic }) => ({
        ...topic,
        externalId: `${id}#${key}`,
      }))
  return parts.flatMap(({ externalId, name, text }) => {
    if (text === '') return []
    const title = titleOf(name, text)
    return [
      {
        kind: 'memory' as const,
        externalId,
        /** Not Glean's date, which every topic of an entry shares. */
        versionKey: sha256Hex(JSON.stringify([title, text, savedBy ?? null])),
        title,
        updatedAt,
        createdAt,
        ownedByCaller: true,
        previewNotes: savedBy ? [`Saved by ${savedBy}`] : undefined,
        entryId: id,
        text,
        savedBy,
      },
    ]
  })
}

/**
 * Reads what Glean remembers for the person: what they asked it to, one memory for each topic, and
 * what other AI tools saved there. One call gives everything, and a session keeps its answer.
 */
export function createMemoryReader(mcp: GleanMcp): GleanReader<'memory'> {
  let listing: Promise<Listing> | undefined

  const listAll = async (): Promise<Listing> => {
    const answer = await mcp.call('memory', { limit: LIMIT })
    const { memories: entries = [] } = parseGleanAnswer('memory', answerSchema, answer)
    const memories = new Map<string, GleanMemoryItem>()
    let notImportable = 0
    let isWhole = !POSSIBLE_CEILINGS.has(entries.length)
    for (const raw of entries) {
      const { data: entry } = entrySchema.safeParse(raw)
      if (!entry) {
        isWhole = false
        continue
      }
      if (LOGS.has(entry.category)) continue
      const found = memoriesIn(entry)
      if (!found) notImportable++
      for (const memory of found ?? []) memories.set(memory.externalId, memory)
    }
    return { memories, notImportable, isWhole }
  }

  const startListing = (): Promise<Listing> => {
    const loading = listAll().catch((error: unknown) => {
      if (listing === loading) listing = undefined
      throw error
    })
    listing = loading
    return loading
  }

  return {
    requiredTools: ['memory'],

    async discover({ cursor }) {
      if (cursor !== undefined && !listing) {
        /** Another session's answer may have been in another order, so the job has to start over. */
        throw new ConnectorSourceError('The listing is no longer kept', 409, 'request_rejected')
      }
      const { memories, notImportable, isWhole } = await (cursor !== undefined && listing
        ? listing
        : startListing())
      const all = [...memories.values()]
      const start =
        cursor === undefined ? 0 : all.findIndex(({ externalId }) => externalId === cursor) + 1
      const page = all.slice(start, start + PAGE_SIZE)
      const hasMore = start + page.length < all.length
      return {
        refs: page.map(({ entryId, text, savedBy, createdAt, ...ref }): GleanOtherRef => ref),
        nextCursor: hasMore ? page[page.length - 1].externalId : undefined,
        hasMore,
        coverage: isWhole ? 'full' : 'since',
        notImportable: cursor === undefined ? notImportable : 0,
      }
    },

    async read(ref) {
      const { memories, isWhole } = await (listing ?? startListing()).catch((error: unknown) => {
        /** Glean's answer was wrong as a whole, which says nothing lasting about this memory. */
        if (error instanceof GleanUnreadableError) {
          throw createGleanTransientError('provider_unavailable')
        }
        throw error
      })
      const memory = memories.get(ref.externalId)
      if (!memory) {
        /** Nothing at all is more often Glean's trouble than everything deleted. */
        if (isWhole && memories.size > 0) throw new GleanGoneError()
        throw createGleanTransientError('provider_unavailable')
      }
      /** For some minutes after a change Glean may answer with what it had before. */
      const isOlder =
        ref.updatedAt !== undefined &&
        (memory.updatedAt ? memory.updatedAt < ref.updatedAt : memory.versionKey !== ref.versionKey)
      if (isOlder) {
        throw createGleanTransientError('provider_unavailable')
      }
      if (memory.text.length > TEXT_MAX_LENGTH) {
        throw new GleanUnreadableError('too_large', 'The memory is over the size limit')
      }
      return { ...ref, ...memory }
    },
  }
}
