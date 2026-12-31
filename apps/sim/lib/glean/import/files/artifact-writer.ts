import type { SourceImportExtraObject } from '@sim/db/schema'
import type { DbTransaction } from '@/lib/db/types'
import { renderArtifact } from '@/lib/glean/import/files/render'
import { discardFiles, type StagedFiles, stageFiles } from '@/lib/glean/import/files/staging'
import { type FileOutcome, FileTransaction } from '@/lib/glean/import/files/transaction'
import { folderFor } from '@/lib/glean/import/folders'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanItemWriter, GleanWriteInput, GleanWriteResult } from '@/lib/glean/import/writer'

/**
 * The files that can be beside a document, by the key each is recorded under. One that Glean no
 * longer gives stays as it was: the import takes none of the person's files away.
 */
const EXTRA_KEYS = ['comments', 'otherFiles'] as const

type ExtraKey = (typeof EXTRA_KEYS)[number]

interface StagedArtifact extends StagedFiles<'document' | ExtraKey> {
  notes: GleanImportNote[]
}

/** A file beside the document, recorded as one of the item's other objects. */
function asExtra(
  key: ExtraKey,
  outcome: FileOutcome,
  before: SourceImportExtraObject | undefined
): SourceImportExtraObject {
  const deleted = outcome.outcome === 'deleted_in_sim'
  return {
    key,
    object: 'object' in outcome ? outcome.object : deleted ? null : (before?.object ?? null),
    conflictCopy: 'copy' in outcome ? outcome.copy : (before?.conflictCopy ?? null),
  }
}

async function writeArtifact(
  tx: DbTransaction,
  { person, item, prior, destinations, staged }: GleanWriteInput<'artifact', StagedArtifact | null>
): Promise<GleanWriteResult> {
  if (!staged?.files.document) return { outcome: 'waiting', reason: 'no_personal_workspace' }
  const folderId = folderFor(item, destinations)
  const files = await FileTransaction.open(tx, staged.workspaceId, person)
  if (!files) return { outcome: 'waiting', reason: 'no_personal_workspace' }
  const main = await files.write(staged.files.document, prior, folderId)

  let extraObjects: SourceImportExtraObject[] | undefined
  for (const key of EXTRA_KEYS) {
    const file = staged.files[key]
    const recorded = extraObjects ?? prior?.extraObjects ?? []
    const before = recorded.find((extra) => extra.key === key)
    const wasDeleted = before !== undefined && before.object === null
    if (!file || main.outcome === 'deleted_in_sim' || wasDeleted) continue
    const known = before?.object
      ? { object: before.object, conflictCopy: before.conflictCopy }
      : null
    const outcome = await files.write(file, known, folderId)
    extraObjects = [...recorded.filter((extra) => extra !== before), asExtra(key, outcome, before)]
  }
  await files.finish()

  switch (main.outcome) {
    case 'created':
    case 'updated':
    case 'conflict_copy':
      return { ...main, extraObjects, notes: staged.notes }
    case 'deleted_in_sim':
      return main
    case 'unchanged':
      // `unchanged` cannot say that comments missing before have been read since; `updated` can.
      return prior && !staged.notes.includes('comments_missing')
        ? { outcome: 'updated', object: prior.object, extraObjects, notes: staged.notes }
        : { ...main, extraObjects }
    default:
      return { ...main, extraObjects }
  }
}

/**
 * Brings Glean documents into the person's own workspace as files. A file the person edited is
 * never written to again: Glean's newer version goes into a copy beside it.
 */
export const artifactFileWriter: GleanItemWriter<'artifact', StagedArtifact | null> = {
  kind: 'artifact',
  async stage({ person, item }) {
    const { file, comments, otherFiles, notes } = renderArtifact(item)
    const staged = await stageFiles(person, { document: file, comments, otherFiles })
    return staged && { ...staged, notes }
  },
  write: writeArtifact,
  async discard(staged) {
    if (staged) await discardFiles(staged)
  },
}
