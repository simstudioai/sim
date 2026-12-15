import type { GleanImportExtraObject } from '@sim/db/schema'
import type { DbTransaction } from '@/lib/db/types'
import { renderArtifact } from '@/lib/glean/import/files/render'
import {
  contentsToCommit,
  discardFiles,
  type StagedFiles,
  stageFiles,
} from '@/lib/glean/import/files/staging'
import { type FileOutcome, FileTransaction } from '@/lib/glean/import/files/transaction'
import { folderFor } from '@/lib/glean/import/folders'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanItemWriter, GleanWriteInput, GleanWriteResult } from '@/lib/glean/import/writer'

const COMMENTS_KEY = 'comments'

interface StagedArtifact extends StagedFiles<'document' | typeof COMMENTS_KEY> {
  notes: GleanImportNote[]
}

/** The comments file beside the document, recorded as the item's other object. */
function asExtra(
  outcome: FileOutcome,
  before: GleanImportExtraObject | undefined
): GleanImportExtraObject {
  const deleted = outcome.outcome === 'deleted_in_sim'
  return {
    key: COMMENTS_KEY,
    object: 'object' in outcome ? outcome.object : deleted ? null : (before?.object ?? null),
    conflictCopy: 'copy' in outcome ? outcome.copy : (before?.conflictCopy ?? null),
  }
}

async function writeArtifact(
  tx: DbTransaction,
  { person, item, prior, destinations, staged }: GleanWriteInput<'artifact', StagedArtifact | null>
): Promise<GleanWriteResult> {
  if (!staged?.files.document) return { outcome: 'waiting', reason: 'no_personal_workspace' }
  const contents = contentsToCommit(staged)
  const folderId = folderFor(item, destinations)
  const files = await FileTransaction.open(tx, staged.workspaceId, person.userId)
  const main = await files.write(staged.files.document, prior, folderId)

  const before = prior?.extraObjects.find(({ key }) => key === COMMENTS_KEY)
  const commentsDeleted = before !== undefined && before.object === null
  let comments: FileOutcome | undefined
  let extraObjects: GleanImportExtraObject[] | undefined
  if (staged.files.comments && main.outcome !== 'deleted_in_sim' && !commentsDeleted) {
    const known = before?.object
      ? { object: before.object, conflictCopy: before.conflictCopy }
      : null
    comments = await files.write(staged.files.comments, known, folderId)
    extraObjects = [asExtra(comments, before)]
  }
  await files.finish(contents)

  switch (main.outcome) {
    case 'created':
    case 'updated':
    case 'conflict_copy':
      return { ...main, extraObjects, notes: staged.notes }
    case 'deleted_in_sim':
      return main
    case 'unchanged':
      /** The file is as it was, but its comments came: what was said to be missing no longer is. */
      return prior && comments && ('object' in comments || 'copy' in comments)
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
export const gleanFileWriter: GleanItemWriter<'artifact', StagedArtifact | null> = {
  kind: 'artifact',
  async stage({ person, item }) {
    const { file, comments, notes } = renderArtifact(item)
    const staged = await stageFiles(person, { document: file, comments })
    return staged && { ...staged, notes }
  },
  write: writeArtifact,
  async discard(staged) {
    if (staged) await discardFiles(staged)
  },
}
