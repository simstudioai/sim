import { db } from '@sim/db'
import {
  type SourceImportChoiceMode,
  sourceImport,
  sourceImportChoice,
  sourceImportItem,
} from '@sim/db/schema'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { askedToImport, itemRelevant, ownImport } from '@/lib/glean/import/conditions'
import type { GleanImportSection } from '@/lib/glean/import/ledger'
import { cancelOwnRun, holdRole } from '@/lib/glean/import/runs'
import { nextRunAfter } from '@/lib/glean/import/schedule'
import { holdSettings } from '@/lib/glean/import/settings'
import { type GleanItemTick, tickedWithSection, tickItems, ticks } from '@/lib/glean/import/ticking'
import type { GleanImportPerson } from '@/lib/glean/import/writer'

export interface GleanSelectionChange {
  sections?: { section: GleanImportSection; mode: SourceImportChoiceMode }[]
  items?: GleanItemTick[]
  keepImporting?: boolean
}

/**
 * Changes what a person's import brings over. Listing takes the same lock, so an item found
 * meanwhile starts the way the person has just said.
 */
export async function changeSelection(
  person: GleanImportPerson,
  { sections = [], items = [], keepImporting }: GleanSelectionChange
): Promise<void> {
  await db.transaction(async (tx) => {
    const now = new Date()
    /** Stopping keeps runs from starting meanwhile, or one could slip past being canceled. */
    const stops = keepImporting === false
    const settings = await holdSettings(tx, person.organizationId, stops ? 'update' : 'share')
    await holdRole(tx, person, 'member')
    // Before the import is locked: a worker takes its run first too.
    if (stops) await cancelOwnRun(tx, person, now)
    const [row] = await tx.select().from(sourceImport).where(ownImport(person)).for('update')
    if (!row || !settings) {
      throw new OrchestrationError('conflict', 'Look at what is in Glean before choosing from it')
    }
    const inImport = eq(sourceImportItem.importId, row.id)
    const choose = (section: string, mode: SourceImportChoiceMode) =>
      tx
        .insert(sourceImportChoice)
        .values({ importId: row.id, section, mode, updatedAt: now })
        .onConflictDoUpdate({
          target: [sourceImportChoice.importId, sourceImportChoice.section],
          set: { mode, updatedAt: now },
        })
    for (const { section, mode } of sections) {
      await choose(section, mode)
      const selected = ticks(mode)
      await tx
        .update(sourceImportItem)
        .set({ selected, updatedAt: now })
        .where(
          and(
            inImport,
            eq(sourceImportItem.section, section),
            ne(sourceImportItem.selected, selected),
            // What belongs to someone else comes over only when ticked by itself.
            selected ? tickedWithSection : undefined
          )
        )
    }
    const unticked = await tickItems(tx, row.id, items, now)
    for (const { section } of sections) unticked.delete(section)
    if (unticked.size > 0) {
      const stillTicked = await tx
        .selectDistinct({ section: sourceImportItem.section })
        .from(sourceImportItem)
        .where(
          and(
            inImport,
            inArray(sourceImportItem.section, [...unticked]),
            eq(sourceImportItem.selected, true),
            itemRelevant
          )
        )
      for (const { section } of stillTicked) unticked.delete(section)
    }
    // Nothing is left ticked, so nothing new is wanted either, unless the person just said so.
    for (const section of unticked) await choose(section, 'only_selected')
    if (keepImporting !== undefined && keepImporting !== row.keepImporting) {
      await tx
        .update(sourceImport)
        .set({
          keepImporting,
          nextRunAt: keepImporting
            ? sql`CASE WHEN ${askedToImport} THEN ${sql.param(nextRunAfter(now, settings.syncIntervalMinutes), sourceImport.nextRunAt)}::timestamp END`
            : null,
          updatedAt: now,
        })
        .where(eq(sourceImport.id, row.id))
    }
  })
}
