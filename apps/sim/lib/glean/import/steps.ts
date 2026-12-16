import { db } from '@sim/db'
import { sourceImportItem } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { type GleanImportActor, notesWith } from '@/lib/glean/import/conditions'
import { GLEAN_STEP_DONE, type GleanAgentStep } from '@/lib/glean/import/ledger'
import { readImport } from '@/lib/glean/import/runs'

/**
 * Takes an agent off one of the report's lists because the person says they are done with it.
 * Nothing else about it changes, and saying so again changes nothing.
 */
export async function finishStep(
  actor: GleanImportActor,
  { itemId, step }: { itemId: string; step: GleanAgentStep }
): Promise<void> {
  const own = await readImport(actor)
  const [item] = own
    ? await db
        .update(sourceImportItem)
        .set({
          notes: notesWith(GLEAN_STEP_DONE[step]),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(sourceImportItem.id, itemId),
            eq(sourceImportItem.importId, own.id),
            eq(sourceImportItem.kind, 'agent')
          )
        )
        .returning({ id: sourceImportItem.id })
    : []
  if (!item) throw new OrchestrationError('not_found', 'Agent not found')
}
