import { db } from '@sim/db'
import {
  folder,
  type GleanImportChoiceMode,
  type GleanImportObjectType,
  gleanImportItem,
} from '@sim/db/schema'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import {
  itemFailed,
  itemHasObject,
  itemKeptSimEdit,
  itemWaiting,
  tally,
} from '@/lib/glean/import/conditions'
import { GLEAN_LANDINGS } from '@/lib/glean/import/folders'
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
import { readModes, tickedWithSection } from '@/lib/glean/import/ticking'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

/** Steps only the person can take once their import is done. */
type GleanLeftToDo = 'share_again' | 'rename_link' | 'rebuild_agent'

export interface GleanReport {
  sections: (GleanSectionCounts & {
    section: GleanImportSection
    mode: GleanImportChoiceMode
    tickable: number
    tickableSelected: number
    importedSelected: number
    retryable: number
    notSynced: number
    keptSimEdit: number
    separateCopies: number
    destination: {
      type: GleanImportObjectType
      id: string | null
      workspaceId: string | null
    } | null
    notes: { note: GleanImportNote; count: number }[]
  })[]
  whatsLeft: { action: GleanLeftToDo; count: number }[]
  lastRunCompletedAt: Date | null
  availableUntil: Date | null
}

/** The workspace of each folder that is still there, where the person can open it. */
async function openableFolders(
  { userId }: GleanImportPerson,
  folderIds: string[]
): Promise<Map<string, string>> {
  if (folderIds.length === 0) return new Map()
  const rows = await db
    .select({ id: folder.id, workspaceId: folder.workspaceId })
    .from(folder)
    .where(and(inArray(folder.id, folderIds), isNull(folder.deletedAt)))
  const open = new Map<string, string>()
  for (const workspaceId of new Set(rows.map((row) => row.workspaceId))) {
    if (!workspaceId || !(await checkWorkspaceAccess(workspaceId, userId)).hasAccess) continue
    for (const row of rows) if (row.workspaceId === workspaceId) open.set(row.id, workspaceId)
  }
  return open
}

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
  const [counts, noted, modeOf, workspaceOf] = await Promise.all([
    db
      .select({
        section: gleanImportItem.section,
        found: sql<number>`count(*)::int`,
        selected: tally(gleanImportItem.selected),
        imported: tally(itemHasObject),
        skipped: tally(eq(gleanImportItem.status, 'skipped')),
        waiting: tally(itemWaiting),
        failed: tally(itemFailed),
        tickable: tally(tickedWithSection()),
        tickableSelected: tally(and(gleanImportItem.selected, tickedWithSection())),
        importedSelected: tally(and(gleanImportItem.selected, itemHasObject)),
        retryable: tally(
          and(
            itemFailed,
            sql`${gleanImportItem.reason} IS DISTINCT FROM 'too_large'`,
            gleanImportItem.selected,
            isNull(gleanImportItem.goneAt)
          )
        ),
        notSynced: tally(
          and(
            gleanImportItem.selected,
            eq(gleanImportItem.status, 'found'),
            isNull(gleanImportItem.goneAt)
          )
        ),
        keptSimEdit: tally(itemKeptSimEdit),
        separateCopies: tally(and(itemKeptSimEdit, isNotNull(gleanImportItem.conflictObjectId))),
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
      .where(and(inImport, itemHasObject))
      .groupBy(gleanImportItem.section, sql`note.value`),
    readModes(db, row.id),
    openableFolders(person, Object.values(row.destinations)),
  ])
  const state = Object.values(readDiscoveryState(row.discoveryState))
  const notImportable = (section: GleanImportSection) =>
    state.reduce((sum, kind) => sum + (kind.notImportable[section] ?? 0), 0)

  const sections = GLEAN_IMPORT_SECTIONS.map((section): GleanReport['sections'][number] => {
    const found = counts.find((count) => count.section === section)
    const left = notImportable(section)
    const { type, folder } = GLEAN_LANDINGS[section]
    const folderId = folder && row.destinations[folder]
    const workspaceId = (folderId && workspaceOf.get(folderId)) || null
    /** Named only where it can be opened, so a page never links to a folder that is gone. */
    const id = (workspaceId && folderId) || null
    return {
      section,
      found: found?.found ?? 0,
      selected: found?.selected ?? 0,
      imported: found?.imported ?? 0,
      skipped: found?.skipped ?? 0,
      waiting: found?.waiting ?? 0,
      failed: found?.failed ?? 0,
      notImportable: left,
      mode: modeOf(section),
      tickable: found?.tickable ?? 0,
      tickableSelected: found?.tickableSelected ?? 0,
      importedSelected: found?.importedSelected ?? 0,
      retryable: found?.retryable ?? 0,
      notSynced: found?.notSynced ?? 0,
      keptSimEdit: found?.keptSimEdit ?? 0,
      separateCopies: found?.separateCopies ?? 0,
      destination: found && found.imported > 0 ? { type, id, workspaceId } : null,
      notes: GLEAN_IMPORT_NOTES.flatMap((note) => {
        const match = noted.find((entry) => entry.section === section && entry.note === note)
        return match ? [{ note, count: match.count }] : []
      }),
    }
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
