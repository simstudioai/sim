import { type SourceImportChoiceMode, sourceImportChoice, sourceImportItem } from '@sim/db/schema'
import { eq, or, type SQL } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import {
  defaultGleanImportMode,
  type GleanImportSection,
  gleanImportSectionOf,
} from '@/lib/glean/import/ledger'
import type { GleanItemRef } from '@/lib/glean/types'

/**
 * Which items are ticked without being named. Something another person owns never is, unless it is
 * a document under "Shared with you": the rule is here once for items being found and once for
 * those already recorded.
 */

/** Where documents that other people own are listed. */
export const SHARED_SECTION = gleanImportSectionOf('artifact', false)

/** Whether a section's mode ticks its items. */
export function ticks(mode: SourceImportChoiceMode): boolean {
  return mode === 'all_except_excluded'
}

/** How each section's items start, as the person chose or by default. */
export async function readModes(
  executor: DbOrTx,
  importId: string
): Promise<(section: GleanImportSection) => SourceImportChoiceMode> {
  const rows = await executor
    .select({ section: sourceImportChoice.section, mode: sourceImportChoice.mode })
    .from(sourceImportChoice)
    .where(eq(sourceImportChoice.importId, importId))
  const chosen = new Map(rows.map((row) => [row.section, row.mode]))
  return (section) => chosen.get(section) ?? defaultGleanImportMode(section)
}

export function startsTicked(
  ref: Pick<GleanItemRef, 'kind' | 'ownedByCaller'>,
  modeOf: (section: GleanImportSection) => SourceImportChoiceMode
): boolean {
  const section = gleanImportSectionOf(ref.kind, ref.ownedByCaller)
  return (ref.ownedByCaller || section === SHARED_SECTION) && ticks(modeOf(section))
}

/** The recorded items that ticking their whole section may tick. */
export function tickedWithSection(): SQL | undefined {
  return or(eq(sourceImportItem.ownedByCaller, true), eq(sourceImportItem.section, SHARED_SECTION))
}
