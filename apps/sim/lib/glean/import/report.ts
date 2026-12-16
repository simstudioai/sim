import { db } from '@sim/db'
import {
  folder,
  type SourceImportChoiceMode,
  type SourceImportObjectType,
  sourceImportItem,
} from '@sim/db/schema'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import {
  type GleanImportActor,
  itemDeletedInSim,
  itemFailed,
  itemHasObject,
  itemInSim,
  itemKeptSimEdit,
  itemNeedsInstructions,
  itemRetryable,
  itemWaiting,
  tally,
} from '@/lib/glean/import/conditions'
import { GLEAN_LANDINGS } from '@/lib/glean/import/folders'
import {
  GLEAN_IMPORT_NOTES,
  GLEAN_IMPORT_SECTIONS,
  type GleanImportNote,
  type GleanImportSection,
  isSharedSection,
} from '@/lib/glean/import/ledger'
import { type GleanSectionCounts, readDiscoveryState } from '@/lib/glean/import/progress'
import { readImport } from '@/lib/glean/import/runs'
import { readModes, tickedWithSection } from '@/lib/glean/import/ticking'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

/** Steps only the person can take once their import is done. */
type GleanLeftToDo = 'share_again' | 'rename_link' | 'rebuild_agent' | 'copy_instructions'

export interface GleanReport {
  sections: (GleanSectionCounts & {
    section: GleanImportSection
    unopened: number
    ownersUnknown: boolean
    mode: SourceImportChoiceMode
    tickable: number
    tickableSelected: number
    importedSelected: number
    deletedInSim: number
    retryable: number
    notSynced: number
    keptSimEdit: number
    separateCopies: number
    destination: {
      type: SourceImportObjectType
      id: string | null
      workspaceId: string | null
    } | null
    notes: { note: GleanImportNote; count: number }[]
  })[]
  whatsLeft: { action: GleanLeftToDo; count: number }[]
  lastRunCompletedAt: Date | null
}

/** The workspace of each folder that is still there, where the person can open it. */
async function openableFolders(
  { userId }: GleanImportActor,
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
 * sign-in, so it can be read while the import is off and after the person's Glean is gone.
 */
export async function readReport(actor: GleanImportActor): Promise<GleanReport> {
  const row = await readImport(actor)
  if (!row) return { sections: [], whatsLeft: [], lastRunCompletedAt: null }

  const inImport = eq(sourceImportItem.importId, row.id)
  const [counts, noted, modeOf, workspaceOf] = await Promise.all([
    db
      .select({
        section: sourceImportItem.section,
        found: sql<number>`count(*)::int`,
        selected: tally(sourceImportItem.selected),
        imported: tally(itemInSim),
        skipped: tally(eq(sourceImportItem.status, 'skipped')),
        waiting: tally(itemWaiting),
        failed: tally(itemFailed),
        tickable: tally(tickedWithSection(actor.scope)),
        tickableSelected: tally(and(sourceImportItem.selected, tickedWithSection(actor.scope))),
        importedSelected: tally(and(sourceImportItem.selected, itemInSim)),
        deletedInSim: tally(and(sourceImportItem.selected, itemDeletedInSim)),
        retryable: tally(itemRetryable),
        notSynced: tally(
          and(
            sourceImportItem.selected,
            eq(sourceImportItem.status, 'found'),
            isNull(sourceImportItem.goneAt)
          )
        ),
        keptSimEdit: tally(itemKeptSimEdit),
        separateCopies: tally(and(itemKeptSimEdit, isNotNull(sourceImportItem.conflictObjectId))),
        shareable: tally(
          and(eq(sourceImportItem.status, 'imported'), itemInSim, sourceImportItem.ownedByCaller)
        ),
        needInstructions: tally(itemNeedsInstructions),
        nameConflicts: tally(eq(sourceImportItem.reason, 'name_conflict')),
      })
      .from(sourceImportItem)
      .where(inImport)
      .groupBy(sourceImportItem.section),
    db
      .select({
        section: sourceImportItem.section,
        note: sql<string>`note.value`,
        count: sql<number>`count(*)::int`,
      })
      .from(sourceImportItem)
      .innerJoin(
        sql`jsonb_array_elements_text(${sourceImportItem.notes}) AS note(value)`,
        sql`true`
      )
      .where(and(inImport, itemHasObject))
      .groupBy(sourceImportItem.section, sql`note.value`),
    readModes(db, row.id),
    openableFolders(actor, Object.values(row.destinations)),
  ])
  const discovered = readDiscoveryState(row.discoveryState)
  const state = Object.values(discovered)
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
      unopened: isSharedSection(section) ? 0 : (discovered[section]?.unopened ?? 0),
      ownersUnknown: section === 'shared_agent' && (discovered.agent?.ownersUnknown ?? false),
      mode: modeOf(section),
      tickable: found?.tickable ?? 0,
      tickableSelected: found?.tickableSelected ?? 0,
      importedSelected: found?.importedSelected ?? 0,
      deletedInSim: found?.deletedInSim ?? 0,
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
  /** Anyone's agents: the person picked each one that is not their own. */
  const agents = [of('agent'), of('shared_agent')].filter((count) => count !== undefined)
  const needInstructions = agents.reduce((sum, count) => sum + count.needInstructions, 0)
  const imported = agents.reduce((sum, count) => sum + count.imported, 0)
  const whatsLeft: GleanReport['whatsLeft'] = [
    { action: 'share_again', count: of('artifact')?.shareable ?? 0 },
    { action: 'rename_link', count: of('go_link')?.nameConflicts ?? 0 },
    { action: 'rebuild_agent', count: imported - needInstructions },
    { action: 'copy_instructions', count: needInstructions },
  ]
  return {
    sections,
    whatsLeft: whatsLeft.filter(({ count }) => count > 0),
    lastRunCompletedAt: row.lastRunCompletedAt,
  }
}
