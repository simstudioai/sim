import { db } from '@sim/db'
import { type GleanImportObjectType, gleanImportItem } from '@sim/db/schema'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { itemFailed, itemHasObject, itemWaiting } from '@/lib/glean/import/conditions'
import {
  GLEAN_IMPORT_NOTES,
  GLEAN_IMPORT_SECTIONS,
  type GleanImportNote,
  type GleanImportSection,
} from '@/lib/glean/import/ledger'
import { type GleanSectionCounts, readDiscoveryState } from '@/lib/glean/import/progress'
import { readImport } from '@/lib/glean/import/runs'
import { reportKeptUntil } from '@/lib/glean/import/schedule'
import { readSettings } from '@/lib/glean/import/settings'
import type { GleanImportPerson } from '@/lib/glean/import/writer'

/** Steps only the person can take once their import is done. */
type GleanLeftToDo = 'share_again' | 'rename_link' | 'rebuild_agent'

/** What a section's items become, and the folder that holds them where one does. */
const LANDS_IN: Record<GleanImportSection, { type: GleanImportObjectType; folder?: string }> = {
  meeting: { type: 'meeting' },
  artifact: { type: 'workspace_folder', folder: 'root' },
  shared_artifact: { type: 'workspace_folder', folder: 'shared' },
  memory: { type: 'memory' },
  go_link: { type: 'sim_link' },
  project: { type: 'workspace_folder', folder: 'projects' },
  agent: { type: 'workspace_folder', folder: 'agents' },
  skill: { type: 'skill' },
  chat: { type: 'workspace_folder', folder: 'chats' },
}

export interface GleanReport {
  sections: (GleanSectionCounts & {
    section: GleanImportSection
    destination: { type: GleanImportObjectType; id: string | null } | null
    notes: { note: GleanImportNote; count: number }[]
  })[]
  whatsLeft: { action: GleanLeftToDo; count: number }[]
  lastRunCompletedAt: Date | null
  availableUntil: Date | null
}

const tally = (condition: unknown) => sql<number>`(count(*) FILTER (WHERE ${condition}))::int`

/**
 * What Sim found in a person's Glean and what became of it, counted from the items. It needs no
 * sign-in, so it can be read after Glean has shut off.
 */
export async function readReport(person: GleanImportPerson): Promise<GleanReport> {
  const [row, settings] = await Promise.all([
    readImport(person),
    readSettings(person.organizationId),
  ])
  const availableUntil = settings && reportKeptUntil(settings.shutoffAt)
  if (!row) return { sections: [], whatsLeft: [], lastRunCompletedAt: null, availableUntil }

  const inImport = eq(gleanImportItem.importId, row.id)
  const [counts, noted] = await Promise.all([
    db
      .select({
        section: gleanImportItem.section,
        found: sql<number>`count(*)::int`,
        selected: tally(gleanImportItem.selected),
        imported: tally(itemHasObject),
        skipped: tally(eq(gleanImportItem.status, 'skipped')),
        waiting: tally(itemWaiting),
        failed: tally(itemFailed),
        shareable: tally(
          and(eq(gleanImportItem.status, 'imported'), gleanImportItem.ownedByCaller)
        ),
        nameConflicts: tally(eq(gleanImportItem.reason, 'name_conflict')),
      })
      .from(gleanImportItem)
      .where(inImport)
      .groupBy(gleanImportItem.section),
    db
      .select({
        section: gleanImportItem.section,
        note: sql<string>`note.value`,
        count: sql<number>`count(*)::int`,
      })
      .from(gleanImportItem)
      .innerJoin(sql`jsonb_array_elements_text(${gleanImportItem.notes}) AS note(value)`, sql`true`)
      .where(and(inImport, isNotNull(gleanImportItem.simObjectId)))
      .groupBy(gleanImportItem.section, sql`note.value`),
  ])
  const state = Object.values(readDiscoveryState(row.discoveryState))
  const notImportable = (section: GleanImportSection) =>
    state.reduce((sum, kind) => sum + (kind.notImportable[section] ?? 0), 0)

  const sections = GLEAN_IMPORT_SECTIONS.flatMap((section): GleanReport['sections'] => {
    const found = counts.find((count) => count.section === section)
    const left = notImportable(section)
    if (!found && left === 0) return []
    const { type, folder } = LANDS_IN[section]
    const id = folder ? (row.destinations[folder] ?? null) : null
    return [
      {
        section,
        found: found?.found ?? 0,
        selected: found?.selected ?? 0,
        imported: found?.imported ?? 0,
        skipped: found?.skipped ?? 0,
        waiting: found?.waiting ?? 0,
        failed: found?.failed ?? 0,
        notImportable: left,
        destination: found && found.imported > 0 ? { type, id } : null,
        notes: GLEAN_IMPORT_NOTES.flatMap((note) => {
          const match = noted.find((entry) => entry.section === section && entry.note === note)
          return match ? [{ note, count: match.count }] : []
        }),
      },
    ]
  })
  const of = (section: GleanImportSection) => counts.find((count) => count.section === section)
  const whatsLeft: GleanReport['whatsLeft'] = [
    { action: 'share_again', count: of('artifact')?.shareable ?? 0 },
    { action: 'rename_link', count: of('go_link')?.nameConflicts ?? 0 },
    { action: 'rebuild_agent', count: of('agent')?.shareable ?? 0 },
  ]
  return {
    sections,
    whatsLeft: whatsLeft.filter(({ count }) => count > 0),
    lastRunCompletedAt: row.lastRunCompletedAt,
    availableUntil,
  }
}
