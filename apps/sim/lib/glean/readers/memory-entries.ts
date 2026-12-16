import { truncateAtCodePoint } from '@sim/utils/string'
import { z } from 'zod'
import { createGleanTransientError, GleanGoneError, GleanUnreadableError } from '@/lib/glean/errors'
import { type GleanMcp, parseGleanAnswer } from '@/lib/glean/mcp'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanMemoryItem, GleanOtherRef, GleanProjectFileItem } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

/** The tool gives ten when it is not told how many. */
const LIMIT = 1_000
/**
 * Where Glean may stop by itself, below what it is asked for: it is known to give 70. An answer of
 * exactly this many could have been cut off, so nothing missing from it is taken for deleted.
 */
const POSSIBLE_CEILINGS: ReadonlySet<number> = new Set([100, 200, 250, 500, LIMIT])
const PAGE_SIZE = 200
const TOOL_NAME_MAX_LENGTH = 80

/** Whole files with a project's instructions for a tool, such as its CLAUDE.md. */
export const PROJECT_FILES = 'NativeMemories'
/** Where a tool saves that Glean has no name for. */
const UNNAMED_TOOLS = 'Shared'

const TOOL_NAMES: Readonly<Record<string, string>> = {
  ClaudeCode: 'Claude Code',
  ClaudeDesktop: 'Claude',
  CursorAgent: 'Cursor',
  VSCode: 'VS Code',
  GleanTau: 'Glean',
}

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

export interface GleanMemoryEntries {
  /** The same answer for as long as the session lasts. */
  get(): Promise<Entries>
}

/** Asks Glean's memory tool once for everything in it, for each kind of item that is kept there. */
export function createMemoryEntries(mcp: GleanMcp): GleanMemoryEntries {
  let asked: Promise<Entries> | undefined
  const ask = async (): Promise<Entries> => {
    const answer = await mcp.call('memory', { limit: LIMIT })
    const { memories = [] } = parseGleanAnswer('memory', answerSchema, answer)
    const entries = memories.flatMap((raw) => entrySchema.safeParse(raw).data ?? [])
    const isWhole = !POSSIBLE_CEILINGS.has(memories.length) && entries.length === memories.length
    return { entries, isWhole }
  }
  return {
    get() {
      asked ??= ask().catch((error: unknown) => {
        asked = undefined
        throw error
      })
      return asked
    },
  }
}

/** What an entry's metadata says under a name, which Glean may write with a prefix. */
export function metadataOf({ metadata = {} }: GleanMemoryEntry, name: string): string | undefined {
  const value = metadata[name] ?? metadata[`payload.${name}`]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** The tool that saved an entry, by the name people know it by. */
export function toolOf(entry: GleanMemoryEntry): string {
  const said =
    entry.source === UNNAMED_TOOLS
      ? (metadataOf(entry, 'source') ?? metadataOf(entry, 'proposed_memory_source'))
      : entry.source
  if (!said || said === UNNAMED_TOOLS) return 'another AI tool'
  return TOOL_NAMES[said] ?? truncateAtCodePoint(said, TOOL_NAME_MAX_LENGTH)
}

type EntryItem = GleanMemoryItem | GleanProjectFileItem

interface Found<Item extends EntryItem> {
  items: Item[]
  notImportable: number
}

/** Reads the items of one kind out of the memory tool's answer. */
export function createEntryReader<Item extends EntryItem>(
  source: GleanMemoryEntries,
  {
    find,
    check,
  }: {
    find: (entries: readonly GleanMemoryEntry[]) => Found<Item>
    /** @throws {GleanUnreadableError} for an item that Sim cannot take as it is. */
    check?: (item: Item) => void
  }
): Pick<GleanReader<never>, 'requiredTools' | 'discover'> & {
  read(ref: GleanOtherRef): Promise<Item>
} {
  return {
    requiredTools: ['memory'],

    async discover({ cursor }) {
      const { entries, isWhole } = await source.get()
      const { items, notImportable } = find(entries)
      const start =
        cursor === undefined ? 0 : items.findIndex(({ externalId }) => externalId === cursor) + 1
      if (cursor !== undefined && start === 0) {
        /** Another session's answer may not have had it, so the job has to start over. */
        throw new ConnectorSourceError('The listing is no longer kept', 409, 'request_rejected')
      }
      const page = items.slice(start, start + PAGE_SIZE)
      const hasMore = start + page.length < items.length
      return {
        refs: page.map(refOf),
        nextCursor: hasMore ? page[page.length - 1].externalId : undefined,
        hasMore,
        coverage: isWhole ? 'full' : 'since',
        notImportable: cursor === undefined ? notImportable : 0,
      }
    },

    async read(ref) {
      const { entries, isWhole } = await source.get().catch((error: unknown) => {
        /** Glean's answer was wrong as a whole, which says nothing lasting about this item. */
        if (error instanceof GleanUnreadableError) {
          throw createGleanTransientError('provider_unavailable')
        }
        throw error
      })
      const { items } = find(entries)
      const item = items.find(({ externalId }) => externalId === ref.externalId)
      if (!item) {
        /** Nothing at all is more often Glean's trouble than everything deleted. */
        if (isWhole && entries.length > 0) throw new GleanGoneError()
        throw createGleanTransientError('provider_unavailable')
      }
      /** For some minutes after a change Glean may answer with what it had before. */
      if (item.updatedAt && ref.updatedAt && item.updatedAt < ref.updatedAt) {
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
}: EntryItem): GleanOtherRef {
  return { kind, externalId, versionKey, title, updatedAt, ownedByCaller, previewNotes }
}
