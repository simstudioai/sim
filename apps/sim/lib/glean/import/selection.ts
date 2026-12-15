import { db } from '@sim/db'
import {
  type GleanImportChoiceMode,
  gleanImport,
  gleanImportChoice,
  gleanImportItem,
} from '@sim/db/schema'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { askedToImport, ownImport, tally } from '@/lib/glean/import/conditions'
import { GLEAN_IMPORT_SECTIONS, type GleanImportSection } from '@/lib/glean/import/ledger'
import { nextDailyRun } from '@/lib/glean/import/schedule'
import { holdSettings } from '@/lib/glean/import/settings'
import { readModes, tickedWithSection, ticks } from '@/lib/glean/import/ticking'
import type { GleanImportPerson } from '@/lib/glean/import/writer'

export interface GleanSelectionChange {
  sections?: { section: GleanImportSection; mode: GleanImportChoiceMode }[]
  items?: { id: string; selected: boolean }[]
  keepImporting?: boolean
}

export interface GleanSelection {
  keepImporting: boolean
  sections: {
    section: GleanImportSection
    mode: GleanImportChoiceMode
    found: number
    selected: number
  }[]
}

/**
 * Changes what a person's import brings over, and answers with what it now brings. Listing takes
 * the same lock, so an item found meanwhile starts the way the person has just said.
 */
export async function changeSelection(
  person: GleanImportPerson,
  { sections = [], items = [], keepImporting }: GleanSelectionChange
): Promise<GleanSelection> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const settings = await holdSettings(tx, person.organizationId)
    const [row] = await tx.select().from(gleanImport).where(ownImport(person)).for('update')
    if (!row || !settings) {
      throw new OrchestrationError('conflict', 'Look at what is in Glean before choosing from it')
    }
    const inImport = eq(gleanImportItem.importId, row.id)
    for (const { section, mode } of sections) {
      await tx
        .insert(gleanImportChoice)
        .values({ importId: row.id, section, mode, updatedAt: now })
        .onConflictDoUpdate({
          target: [gleanImportChoice.importId, gleanImportChoice.section],
          set: { mode, updatedAt: now },
        })
      const selected = ticks(mode)
      await tx
        .update(gleanImportItem)
        .set({ selected, updatedAt: now })
        .where(
          and(
            inImport,
            eq(gleanImportItem.section, section),
            ne(gleanImportItem.selected, selected),
            /** What belongs to someone else comes over only when ticked by itself. */
            selected ? tickedWithSection() : undefined
          )
        )
    }
    for (const selected of [true, false]) {
      const ids = items.filter((item) => item.selected === selected).map(({ id }) => id)
      if (ids.length === 0) continue
      await tx
        .update(gleanImportItem)
        .set({ selected, updatedAt: now })
        .where(and(inImport, inArray(gleanImportItem.id, ids)))
    }
    if (keepImporting !== undefined && keepImporting !== row.keepImporting) {
      await tx
        .update(gleanImport)
        .set({
          keepImporting,
          nextRunAt: keepImporting
            ? sql`CASE WHEN ${askedToImport} THEN ${sql.param(nextDailyRun(now, settings.shutoffAt), gleanImport.nextRunAt)}::timestamp END`
            : null,
          updatedAt: now,
        })
        .where(eq(gleanImport.id, row.id))
    }
    const modeOf = await readModes(tx, row.id)
    const counts = await tx
      .select({
        section: gleanImportItem.section,
        found: sql<number>`count(*)::int`,
        selected: tally(gleanImportItem.selected),
      })
      .from(gleanImportItem)
      .where(inImport)
      .groupBy(gleanImportItem.section)
    const countOf = new Map(counts.map((count) => [count.section, count]))
    return {
      keepImporting: keepImporting ?? row.keepImporting,
      sections: GLEAN_IMPORT_SECTIONS.map((section) => ({
        section,
        mode: modeOf(section),
        found: countOf.get(section)?.found ?? 0,
        selected: countOf.get(section)?.selected ?? 0,
      })),
    }
  })
}
