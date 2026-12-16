import { sha256Hex } from '@sim/security/hash'
import { truncateAtCodePoint } from '@sim/utils/string'
import { GleanUnreadableError } from '@/lib/glean/errors'
import {
  createEntryReader,
  type GleanMemoryEntries,
  type GleanMemoryEntry,
  metadataOf,
  PROJECT_FILES,
  toolOf,
} from '@/lib/glean/readers/memory-entries'
import type { GleanReader } from '@/lib/glean/readers/reader'
import { GLEAN_MAX_FILE_BYTES } from '@/lib/glean/transport'
import type { GleanProjectFileItem } from '@/lib/glean/types'

const PROJECT_MAX_LENGTH = 120

/** The project's name: of a path its last part, since the rest can be the person's home folder. */
function projectOf(entry: GleanMemoryEntry): string {
  const name = metadataOf(entry, 'project_name')
    ?.split(/[\\/]+/)
    .filter((part) => part.trim() !== '')
    .at(-1)
  return name ? truncateAtCodePoint(name.trim(), PROJECT_MAX_LENGTH, '') : 'Project file'
}

function fileIn(entry: GleanMemoryEntry): GleanProjectFileItem {
  const { id, content: text, createdAt, updatedAt } = entry
  const title = `${projectOf(entry)} (${toolOf(entry)})`
  return {
    kind: 'project_file',
    externalId: id,
    versionKey: sha256Hex(JSON.stringify([title, text])),
    title,
    createdAt,
    updatedAt,
    ownedByCaller: true,
    text,
  }
}

/** Reads the project files that the person's AI tools saved to Glean, one for each project. */
export function createProjectFileReader(source: GleanMemoryEntries): GleanReader<'project_file'> {
  return createEntryReader<GleanProjectFileItem>(source, {
    find: (entries) => ({
      items: entries
        .filter(({ category, content }) => category === PROJECT_FILES && content.trim() !== '')
        .map(fileIn),
      notImportable: 0,
    }),
    check({ text }) {
      if (Buffer.byteLength(text) > GLEAN_MAX_FILE_BYTES) {
        throw new GleanUnreadableError('too_large', 'The file is over the size limit')
      }
    },
  })
}
