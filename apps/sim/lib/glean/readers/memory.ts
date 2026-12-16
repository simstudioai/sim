import { sha256Hex } from '@sim/security/hash'
import { truncateAtCodePoint } from '@sim/utils/string'
import { GleanUnreadableError } from '@/lib/glean/errors'
import {
  createEntryReader,
  type GleanMemoryEntries,
  type GleanMemoryEntry,
  PROJECT_FILES,
  toolOf,
} from '@/lib/glean/readers/memory-entries'
import { splitMemoryTopics } from '@/lib/glean/readers/memory-topics'
import type { GleanReader } from '@/lib/glean/readers/reader'
import type { GleanMemoryItem } from '@/lib/glean/types'

const TITLE_MAX_LENGTH = 200
/** How much of a memory without a name stands in for one. */
const NAMELESS_TITLE_LENGTH = 80
const TEXT_MAX_LENGTH = 100_000

/** Glean's own assistant. Every other source is a tool that saves its memories to Glean. */
const GLEAN = 'GleanAssistant'
const SAVED_BY_PERSON = 'UserDefinedMemories'
/** Records of what the person did, which are nothing to remember, and what is a kind of its own. */
const NOT_MEMORIES: ReadonlySet<string> = new Set([
  'DailySessionLog',
  'DailyActivityLog',
  PROJECT_FILES,
])

function titleOf(name: string | null, text: string): string {
  if (name !== null) return truncateAtCodePoint(name, TITLE_MAX_LENGTH, '')
  return truncateAtCodePoint(text.replace(/\s+/gu, ' ').trim(), NAMELESS_TITLE_LENGTH)
}

function memoriesIn(entry: GleanMemoryEntry): GleanMemoryItem[] {
  const { id, source, content, createdAt, updatedAt } = entry
  const savedBy = source === GLEAN ? undefined : toolOf(entry)
  const parts = savedBy
    ? [{ externalId: id, name: null, text: content.trim() }]
    : splitMemoryTopics(content).map(({ key, name, text }) => ({
        externalId: `${id}#${key}`,
        name,
        text,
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
 * what other AI tools saved there. What Glean learned by itself is only counted.
 */
export function createMemoryReader(source: GleanMemoryEntries): GleanReader<'memory'> {
  return createEntryReader<GleanMemoryItem>(source, {
    find(entries) {
      const memories = entries.filter(({ category }) => !NOT_MEMORIES.has(category))
      const isLearned = ({ source, category }: GleanMemoryEntry) =>
        source === GLEAN && category !== SAVED_BY_PERSON
      return {
        items: memories.filter((entry) => !isLearned(entry)).flatMap(memoriesIn),
        notImportable: memories.filter(isLearned).length,
      }
    },
    check({ text }) {
      if (text.length > TEXT_MAX_LENGTH) {
        throw new GleanUnreadableError('too_large', 'The memory is over the size limit')
      }
    },
  })
}
