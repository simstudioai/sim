import { db } from '@sim/db'
import { folder, sourceImportItem } from '@sim/db/schema'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { GleanImportReport } from '@/lib/api/contracts/glean-import'
import {
  itemCameInPart,
  itemDeletedInSim,
  itemFailed,
  itemInSim,
  itemKeptSimEdit,
  itemNotedInSim,
  itemRelevant,
  itemRetryable,
  itemToExport,
  itemToRebuild,
  itemWaiting,
  tally,
} from '@/lib/glean/import/conditions'
import { GLEAN_LANDINGS } from '@/lib/glean/import/folders'
import {
  GLEAN_IMPORT_NOTES,
  GLEAN_IMPORT_SECTIONS,
  gleanImportKindOf,
  type GleanImportSection,
  isSharedSection,
} from '@/lib/glean/import/ledger'
import { readDiscoveryState } from '@/lib/glean/import/progress'
import { readImport } from '@/lib/glean/import/runs'
import { readModes, tickedWithSection } from '@/lib/glean/import/ticking'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

/** The report as the API gives it, with its date still one. */
export type GleanReport = Omit<GleanImportReport, 'lastRunCompletedAt'> & {
  lastRunCompletedAt: Date | null
}
type GleanReportSection = GleanReport['sections'][number]

/** What is counted of a section's items, for one that has none. */
const NONE = {
  found: 0,
  selected: 0,
  imported: 0,
  skipped: 0,
  waiting: 0,
  failed: 0,
  tickable: 0,
  tickableSelected: 0,
  importedSelected: 0,
  deletedInSim: 0,
  retryable: 0,
  retryableLeftOut: 0,
  retryableInPart: 0,
  notSynced: 0,
  keptSimEdit: 0,
  shareable: 0,
  toExport: 0,
  toRebuild: 0,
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
 * sign-in, so it can be read while the import is off and after the person's Glean is gone.
 */
export async function readReport(person: GleanImportPerson): Promise<GleanReport> {
  const row = await readImport(person)
  if (!row) return { sections: [], whatsLeft: [], lastRunCompletedAt: null, folder: null }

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
        tickable: tally(tickedWithSection),
        tickableSelected: tally(and(sourceImportItem.selected, tickedWithSection)),
        importedSelected: tally(and(sourceImportItem.selected, itemInSim)),
        deletedInSim: tally(and(sourceImportItem.selected, itemDeletedInSim)),
        retryable: tally(itemRetryable),
        retryableLeftOut: tally(
          and(itemRetryable, or(itemFailed, eq(sourceImportItem.status, 'skipped')))
        ),
        retryableInPart: tally(and(itemRetryable, itemCameInPart)),
        notSynced: tally(
          and(
            sourceImportItem.selected,
            eq(sourceImportItem.status, 'found'),
            isNull(sourceImportItem.goneAt)
          )
        ),
        keptSimEdit: tally(itemKeptSimEdit),
        shareable: tally(
          and(eq(sourceImportItem.status, 'imported'), itemInSim, sourceImportItem.ownedByCaller)
        ),
        toExport: tally(itemToExport),
        toRebuild: tally(itemToRebuild),
      })
      .from(sourceImportItem)
      .where(and(inImport, itemRelevant))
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
      .where(and(inImport, itemNotedInSim))
      .groupBy(sourceImportItem.section, sql`note.value`),
    readModes(db, row.id),
    openableFolders(person, Object.values(row.destinations)),
  ])
  const discovered = readDiscoveryState(row.discoveryState)
  const state = Object.values(discovered)
  const notImportable = (section: GleanImportSection) =>
    state.reduce((sum, kind) => sum + (kind.notImportable[section] ?? 0), 0)

  const countsOf = (section: GleanImportSection) =>
    counts.find((count) => count.section === section) ?? NONE

  const sections = GLEAN_IMPORT_SECTIONS.map((section): GleanReportSection => {
    const { shareable, toExport, toRebuild, ...counted } = countsOf(section)
    const { type, folder } = GLEAN_LANDINGS[section]
    const folderId = folder && row.destinations[folder]
    const workspaceId = (folderId && workspaceOf.get(folderId)) || null
    /** Named only where it can be opened, so a page never links to a folder that is gone. */
    const id = (workspaceId && folderId) || null
    return {
      ...counted,
      section,
      notImportable: notImportable(section),
      unopened: isSharedSection(section) ? 0 : (discovered[section]?.unopened ?? 0),
      ownersUnknown:
        isSharedSection(section) &&
        (discovered[gleanImportKindOf(section)]?.ownersUnknown ?? false),
      mode: modeOf(section),
      destination: counted.imported > 0 ? { type, id, workspaceId } : null,
      notes: GLEAN_IMPORT_NOTES.flatMap((note) => {
        const match = noted.find((entry) => entry.section === section && entry.note === note)
        return match ? [{ note, count: match.count }] : []
      }),
    }
  })
  /** Other people's agents too: the person picked each of those. */
  const ofAgents = (key: 'toExport' | 'toRebuild') =>
    countsOf('agent')[key] + countsOf('shared_agent')[key]
  const rootFolder = row.destinations.root
  const rootWorkspace = rootFolder && workspaceOf.get(rootFolder)
  /** The folder is made before any item is read, so it says nothing until something lands in it. */
  const landed = sections.some(({ destination }) => destination?.workspaceId === rootWorkspace)
  const whatsLeft: GleanReport['whatsLeft'] = [
    { action: 'share_again', count: countsOf('artifact').shareable },
    { action: 'rebuild_agent', count: ofAgents('toRebuild') },
    { action: 'export_agent', count: ofAgents('toExport') },
  ]
  return {
    sections,
    whatsLeft: whatsLeft.filter(({ count }) => count > 0),
    lastRunCompletedAt: row.lastRunCompletedAt,
    folder:
      rootFolder && rootWorkspace && landed ? { id: rootFolder, workspaceId: rootWorkspace } : null,
  }
}
