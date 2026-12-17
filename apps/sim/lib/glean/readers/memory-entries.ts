import { createLogger } from '@sim/logger'
import { truncateAtCodePoint } from '@sim/utils/string'
import { z } from 'zod'
import { createGleanTransientError, GleanGoneError, GleanUnreadableError } from '@/lib/glean/errors'
import { type GleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
import { once } from '@/lib/glean/once'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanMemoryItem, GleanOtherRef, GleanProjectFileItem } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

const logger = createLogger('GleanMemoryEntries')

/** The tool gives ten when it is not told how many. */
const LIMIT = 1_000
/**
 * Where Glean may stop by itself, below what it is asked for. An answer of exactly this many could
 * have been cut off, so nothing missing from it is taken for deleted. None is lower, since Glean is
 * known not to cut off an answer of 70.
 */
const POSSIBLE_CEILINGS: ReadonlySet<number> = new Set([100, 200, 250, 500, LIMIT])
const PAGE_SIZE = 200
const TOOL_NAME_MAX_LENGTH = 80

/** Whole files with a project's instructions for a tool, such as its CLAUDE.md. */
export const PROJECT_FILES = 'NativeMemories'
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
export type GleanMemoryEntry = z.output<typeof entrySchema>

/** Without any memories the answer has only its source. */
const answerSchema = z.object({ source: z.string(), memories: z.array(z.unknown()).optional() })

interface Entries {
  entries: readonly GleanMemoryEntry[]
  /** False when one may be missing that Glean still has. */
  isWhole: boolean
}

/** The same answer for as long as the session lasts. */
export type GleanMemoryEntries = () => Promise<Entries>

/** Asks Glean's memory tool once for everything in it, for each kind of item that is kept there. */
export function createMemoryEntries(mcp: GleanMcp): GleanMemoryEntries {
  return once(async () => {
    const answer = await mcp.call('memory', { limit: LIMIT })
    const { memories = [] } = parseGleanAnswer('memory', answerSchema, answer)
    const entries = memories.flatMap((raw) => {
      const { data, error } = entrySchema.safeParse(raw)
      if (data) return data
      /** Which fields, and never what is in them. */
      const fields = error.issues.map(({ path }) => path.join('.'))
      logger.warn('A Glean memory is not in a form Sim knows', { fields })
      return []
    })
    const isWhole = !POSSIBLE_CEILINGS.has(memories.length) && entries.length === memories.length
    return { entries, isWhole }
  })
}

/** What an entry's metadata says under a name, which Glean may write with a prefix. */
export function metadataOf({ metadata = {} }: GleanMemoryEntry, name: string): string | undefined {
  const value = metadata[`payload.${name}`] ?? metadata[name]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** The tool that saved an entry, as it is named in Glean; undefined where nothing says. */
export function toolIdOf(entry: GleanMemoryEntry): string | undefined {
  const said =
    entry.source === UNNAMED_TOOLS
      ? (metadataOf(entry, 'source') ?? metadataOf(entry, 'proposed_memory_source'))
      : entry.source.trim()
  return said && said !== UNNAMED_TOOLS ? said : undefined
}

/** The tool that saved an entry, by the name people know it by. */
export function toolOf(entry: GleanMemoryEntry): string {
  const id = toolIdOf(entry)
  if (!id) return 'another AI tool'
  return TOOL_NAMES.get(id) ?? truncateAtCodePoint(id, TOOL_NAME_MAX_LENGTH)
}

type EntryItem = GleanMemoryItem | GleanProjectFileItem

/** Reads the items of one kind out of the memory tool's answer. */
export function createEntryReader<Item extends EntryItem>(
  ask: GleanMemoryEntries,
  {
    find,
    check,
  }: {
    find: (entries: readonly GleanMemoryEntry[]) => Item[]
    /** @throws {GleanUnreadableError} for an item that Sim cannot take as it is. */
    check?: (item: Item) => void
  }
): Pick<GleanReader<never>, 'requiredTools' | 'discover'> & {
  read(ref: GleanOtherRef): Promise<Item>
} {
  const listing = once(async () => {
    const { entries, isWhole } = await ask()
    const byId = new Map(find(entries).map((item) => [item.externalId, item]))
    return { byId, isWhole }
  })
  /** Whether this session has listed the kind from the start. */
  let isListed = false

  return {
    requiredTools: ['memory'],

    async discover({ cursor }) {
      if (cursor !== undefined && !isListed) {
        /** Another session's answer may have been in another order, so the job has to start over. */
        throw new ConnectorSourceError('The listing is no longer kept', 409, 'request_rejected')
      }
      const { byId, isWhole } = await listing()
      isListed = true
      const items = [...byId.values()]
      const start =
        cursor === undefined ? 0 : items.findIndex(({ externalId }) => externalId === cursor) + 1
      const page = items.slice(start, start + PAGE_SIZE)
      const hasMore = start + page.length < items.length
      return {
        refs: page.map(refOf),
        nextCursor: hasMore ? page[page.length - 1].externalId : undefined,
        hasMore,
        coverage: isWhole ? 'full' : 'since',
      }
    },

    async read(ref) {
      const { byId, isWhole } = await listing().catch((error: unknown) => {
        /** Glean's answer was wrong as a whole, which says nothing lasting about this item. */
        if (error instanceof GleanUnreadableError) {
          throw createGleanTransientError('provider_unavailable')
        }
        throw error
      })
      const item = byId.get(ref.externalId)
      if (!item) {
        /** Nothing at all is more often Glean's trouble than everything deleted. */
        if (isWhole && byId.size > 0) throw new GleanGoneError()
        throw createGleanTransientError('provider_unavailable')
      }
      /** For some minutes after a change Glean may answer with what it had before. */
      const isOlder =
        ref.updatedAt !== undefined &&
        (item.updatedAt ? item.updatedAt < ref.updatedAt : item.versionKey !== ref.versionKey)
      if (isOlder) {
        throw createGleanTransientError('provider_unavailable')
      }
      check?.(item)
      return { ...ref, ...item }
    },
  }
}

/** An item as a listing gives it, without its text. */
function refOf({
  kind,
  externalId,
  versionKey,
  title,
  updatedAt,
  ownedByCaller,
  previewNotes,
  startsUnticked,
}: EntryItem): GleanOtherRef {
  return {
    kind,
    externalId,
    versionKey,
    title,
    updatedAt,
    ownedByCaller,
    previewNotes,
    startsUnticked,
  }
}
