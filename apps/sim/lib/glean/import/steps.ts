import { db } from '@sim/db'
import { sourceImportItem } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { itemWrittenVersion, notesWith } from '@/lib/glean/import/conditions'
import { GLEAN_STEP_DONE, type GleanAgentStep } from '@/lib/glean/import/ledger'
import { readImport } from '@/lib/glean/import/runs'
import type { GleanImportPerson } from '@/lib/glean/import/writer'

/**
 * Takes an agent off one of the report's lists because the person says they are done with it.
 * Nothing else about it changes, and saying so again changes nothing. It is refused when a run has
 * written another version since the one they saw, or what is new would go by unnoticed.
 */
export async function finishStep(
  person: GleanImportPerson,
  {
    itemId,
    completedStep,
    version,
  }: { itemId: string; completedStep: GleanAgentStep; version: string }
): Promise<void> {
  const own = await readImport(person)
  if (!own) throw new OrchestrationError('not_found', 'Agent not found')
  const theirs = and(
    eq(sourceImportItem.id, itemId),
    eq(sourceImportItem.importId, own.id),
    eq(sourceImportItem.kind, 'agent')
  )
  const [done] = await db
    .update(sourceImportItem)
    .set({ notes: notesWith(GLEAN_STEP_DONE[completedStep]), updatedAt: new Date() })
    .where(and(theirs, eq(itemWrittenVersion, version)))
    .returning({ id: sourceImportItem.id })
  if (done) return
  const [item] = await db.select({ id: sourceImportItem.id }).from(sourceImportItem).where(theirs)
  if (!item) throw new OrchestrationError('not_found', 'Agent not found')
  throw new OrchestrationError(
    'conflict',
    'A newer version of this agent has come over from Glean. Look at it before you mark it as done.'
  )
}
