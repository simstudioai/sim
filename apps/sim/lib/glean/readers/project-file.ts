import { sha256Hex } from '@sim/security/hash'
import { compareStrings, truncateAtCodePoint } from '@sim/utils/string'
import { GleanUnreadableError } from '@/lib/glean/errors'
import {
  createEntryReader,
  type GleanMemoryEntries,
  type GleanMemoryEntry,
  metadataOf,
  PROJECT_FILES,
  toolIdOf,
  toolOf,
} from '@/lib/glean/readers/memory-entries'
import type { GleanReader } from '@/lib/glean/readers/reader'
import { GLEAN_MAX_FILE_BYTES } from '@/lib/glean/transport'
import type { GleanProjectFileItem } from '@/lib/glean/types'

const PROJECT_MAX_LENGTH = 120

/** In full, since two paths can end alike. */
const projectIdOf = (entry: GleanMemoryEntry) => metadataOf(entry, 'project_name')

/**
 * What stays the same when a tool saves its project again, for which Glean makes a new entry with an
 * ID of its own. Only an entry that names no project has nothing better than that.
 */
function identityOf(entry: GleanMemoryEntry): string {
  const project = projectIdOf(entry)
  if (project === undefined) return entry.id
  return `project:${sha256Hex(JSON.stringify([toolIdOf(entry) ?? null, project]))}`
}

const savedAt = ({ updatedAt, createdAt }: GleanMemoryEntry) => updatedAt ?? createdAt

/** The project's name: of a path its last part, since the rest can be the person's home folder. */
function projectOf(entry: GleanMemoryEntry): string {
  const name = projectIdOf(entry)
    ?.split(/[\\/]+/)
    .filter((part) => part.trim() !== '')
    .at(-1)
  return name ? truncateAtCodePoint(name.trim(), PROJECT_MAX_LENGTH, '') : 'Project file'
}

function fileIn(entry: GleanMemoryEntry): GleanProjectFileItem {
  const { content: text, createdAt } = entry
  const title = `${projectOf(entry)} (${toolOf(entry)})`
  return {
    kind: 'project_file',
    externalId: identityOf(entry),
    versionKey: sha256Hex(JSON.stringify([title, text])),
    title,
    createdAt,
    updatedAt: savedAt(entry),
    ownedByCaller: true,
    text,
  }
}

/** Reads the project files that the person's AI tools saved to Glean, one for each project. */
export function createProjectFileReader(source: GleanMemoryEntries): GleanReader<'project_file'> {
  return createEntryReader<GleanProjectFileItem>(source, {
    find(entries) {
      const saves = entries
        .filter(({ category }) => category === PROJECT_FILES)
        .sort(
          (a, b) => Number(savedAt(a) ?? 0) - Number(savedAt(b) ?? 0) || compareStrings(a.id, b.id)
        )
      /** Of two for one project the last counts, so one that was emptied is not an older text. */
      const newest = new Map(saves.map((entry) => [identityOf(entry), entry])).values()
      return {
        items: [...newest].filter(({ content }) => content.trim() !== '').map(fileIn),
        notImportable: 0,
      }
    },
    check({ text }) {
      if (Buffer.byteLength(text) > GLEAN_MAX_FILE_BYTES) {
        throw new GleanUnreadableError('too_large', 'The file is over the size limit')
      }
    },
  })
}
