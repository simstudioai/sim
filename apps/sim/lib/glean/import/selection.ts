import { db } from '@sim/db'
import { GLEAN_IMPORT_SHARED_SECTION } from '@sim/db/constants'
import {
  type GleanImportChoiceMode,
  gleanImport,
  gleanImportChoice,
  gleanImportItem,
} from '@sim/db/schema'
import { and, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  defaultGleanImportMode,
  GLEAN_IMPORT_SECTIONS,
  type GleanImportSection,
} from '@/lib/glean/import/ledger'
import { ownImport } from '@/lib/glean/import/runs'
import { nextDailyRun } from '@/lib/glean/import/schedule'
import { holdSettings } from '@/lib/glean/import/settings'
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
  { sections = [], items = [], keepImporting }: GleanSelectionChange,
  now = new Date()
): Promise<GleanSelection> {
  return db.transaction(async (tx) => {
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
      const selected = mode === 'all_except_excluded'
      await tx
        .update(gleanImportItem)
        .set({ selected, updatedAt: now })
        .where(
          and(
            inImport,
            eq(gleanImportItem.section, section),
            ne(gleanImportItem.selected, selected),
            /** What belongs to someone else comes over only when ticked by itself. */
            selected
              ? or(
                  eq(gleanImportItem.ownedByCaller, true),
                  eq(gleanImportItem.section, GLEAN_IMPORT_SHARED_SECTION)
                )
              : undefined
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
      const due = keepImporting && row.firstImportedAt !== null
      await tx
        .update(gleanImport)
        .set({
          keepImporting,
          nextRunAt: due ? nextDailyRun(now, settings.shutoffAt) : null,
          updatedAt: now,
        })
        .where(eq(gleanImport.id, row.id))
    }
    const choices = await tx
      .select({ section: gleanImportChoice.section, mode: gleanImportChoice.mode })
      .from(gleanImportChoice)
      .where(eq(gleanImportChoice.importId, row.id))
    const counts = await tx
      .select({
        section: gleanImportItem.section,
        found: sql<number>`count(*)::int`,
        selected: sql<number>`(count(*) FILTER (WHERE ${gleanImportItem.selected}))::int`,
      })
      .from(gleanImportItem)
      .where(inImport)
      .groupBy(gleanImportItem.section)
    const modeOf = new Map(choices.map(({ section, mode }) => [section, mode]))
    const countOf = new Map(counts.map((count) => [count.section, count]))
    return {
      keepImporting: keepImporting ?? row.keepImporting,
      sections: GLEAN_IMPORT_SECTIONS.map((section) => ({
        section,
        mode: modeOf.get(section) ?? defaultGleanImportMode(section),
        found: countOf.get(section)?.found ?? 0,
        selected: countOf.get(section)?.selected ?? 0,
      })),
    }
  })
}
