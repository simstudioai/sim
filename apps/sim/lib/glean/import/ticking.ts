import { GLEAN_IMPORT_SHARED_SECTION } from '@sim/db/constants'
import { type GleanImportChoiceMode, gleanImportChoice, gleanImportItem } from '@sim/db/schema'
import { eq, or, type SQL } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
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

/** Whether a section's mode ticks its items. */
export function ticks(mode: GleanImportChoiceMode): boolean {
  return mode === 'all_except_excluded'
}

/** How each section's items start, as the person chose or by default. */
export async function readModes(
  tx: DbTransaction,
  importId: string
): Promise<(section: GleanImportSection) => GleanImportChoiceMode> {
  const rows = await tx
    .select({ section: gleanImportChoice.section, mode: gleanImportChoice.mode })
    .from(gleanImportChoice)
    .where(eq(gleanImportChoice.importId, importId))
  const chosen = new Map(rows.map((row) => [row.section, row.mode]))
  return (section) => chosen.get(section) ?? defaultGleanImportMode(section)
}

export function startsTicked(
  ref: Pick<GleanItemRef, 'kind' | 'ownedByCaller'>,
  modeOf: (section: GleanImportSection) => GleanImportChoiceMode
): boolean {
  const section = gleanImportSectionOf(ref.kind, ref.ownedByCaller)
  return (ref.ownedByCaller || section === GLEAN_IMPORT_SHARED_SECTION) && ticks(modeOf(section))
}

/** The recorded items that ticking their whole section may tick. */
export function tickedWithSection(): SQL | undefined {
  return or(
    eq(gleanImportItem.ownedByCaller, true),
    eq(gleanImportItem.section, GLEAN_IMPORT_SHARED_SECTION)
  )
}
