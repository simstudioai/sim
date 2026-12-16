import { db } from '@sim/db'
import {
  type SourceImportChoiceMode,
  sourceImport,
  sourceImportChoice,
  sourceImportItem,
} from '@sim/db/schema'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { askedToImport, ownImport, tally } from '@/lib/glean/import/conditions'
import { GLEAN_IMPORT_SECTIONS, type GleanImportSection } from '@/lib/glean/import/ledger'
import { cancelOwnRun } from '@/lib/glean/import/runs'
import { nextRunAfter } from '@/lib/glean/import/schedule'
import { holdSettings } from '@/lib/glean/import/settings'
import { readModes, tickedWithSection, ticks } from '@/lib/glean/import/ticking'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { holdMembership } from '@/lib/meetings/access'

export interface GleanSelectionChange {
  sections?: { section: GleanImportSection; mode: SourceImportChoiceMode }[]
  items?: { id: string; selected: boolean }[]
  keepImporting?: boolean
}

export interface GleanSelection {
  keepImporting: boolean
  sections: {
    section: GleanImportSection
    mode: SourceImportChoiceMode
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
    /** Stopping keeps runs from starting meanwhile, or one could slip past being canceled. */
    const stops = keepImporting === false
    const settings = await holdSettings(tx, person.organizationId, stops ? 'update' : 'share')
    await holdMembership(tx, person)
    /** Before the import is locked: a worker takes its run first too. */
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
            /** What belongs to someone else comes over only when ticked by itself. */
            selected ? tickedWithSection() : undefined
          )
        )
    }
    const unticked = new Set<string>()
    for (const selected of [true, false]) {
      const ids = items.filter((item) => item.selected === selected).map(({ id }) => id)
      if (ids.length === 0) continue
      const changed = await tx
        .update(sourceImportItem)
        .set({ selected, updatedAt: now })
        .where(
          and(inImport, inArray(sourceImportItem.id, ids), ne(sourceImportItem.selected, selected))
        )
        .returning({ section: sourceImportItem.section })
      if (!selected) for (const { section } of changed) unticked.add(section)
    }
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
    const counts = await tx
      .select({
        section: sourceImportItem.section,
        found: sql<number>`count(*)::int`,
        selected: tally(sourceImportItem.selected),
      })
      .from(sourceImportItem)
      .where(inImport)
      .groupBy(sourceImportItem.section)
    const countOf = new Map(counts.map((count) => [count.section, count]))
    /** Nothing is left ticked, so nothing new is wanted either, unless the person just said so. */
    for (const { section } of sections) unticked.delete(section)
    for (const section of unticked) {
      if (countOf.get(section)?.selected === 0) await choose(section, 'only_selected')
    }
    const modeOf = await readModes(tx, row.id)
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
