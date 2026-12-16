import { db } from '@sim/db'
import { sourceImportItem, sourceImportRun, user } from '@sim/db/schema'
import { and, desc, eq, lte, ne, or, type SQL, sql } from 'drizzle-orm'
import type {
  GleanOrganizationBlock,
  GleanOrganizationOutcome,
} from '@/lib/api/contracts/glean-import'
import { type GleanImportActor, runUnfinished } from '@/lib/glean/import/conditions'
import { GLEAN_WAIT_REASONS } from '@/lib/glean/import/ledger'
import type { GleanImportRunRow } from '@/lib/glean/import/progress'
import { isConfirmed, readImport, readLastListing } from '@/lib/glean/import/runs'
import { readSettings } from '@/lib/glean/import/settings'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'

/** Where the organization's own import stands, for every admin who can run it. */

export interface OrganizationPerson {
  userId: string
  name: string
}

/** Without its progress, which holds the ID of every item it was for. */
const runColumns = {
  id: sourceImportRun.id,
  trigger: sourceImportRun.trigger,
  status: sourceImportRun.status,
  error: sourceImportRun.error,
  counts: sourceImportRun.counts,
  createdAt: sourceImportRun.createdAt,
  completedAt: sourceImportRun.completedAt,
}
export type OrganizationRunRow = Pick<GleanImportRunRow, keyof typeof runColumns>

async function blockOf(actor: GleanImportActor): Promise<GleanOrganizationBlock | null> {
  const [settings, linksOn, connection] = await Promise.all([
    readSettings(actor.organizationId),
    isSimLinksEnabled(actor.organizationId),
    gleanImportWiring.source.connection(actor),
  ])
  if (!settings?.enabled) return 'imports_off'
  if (!linksOn) return 'links_off'
  return connection === 'connected' ? null : connection
}

export async function readStarter({
  startedBy,
}: Pick<GleanImportRunRow, 'startedBy'>): Promise<OrganizationPerson | null> {
  if (startedBy === null) return null
  const [row] = await db
    .select({ userId: user.id, name: user.name })
    .from(user)
    .where(eq(user.id, startedBy))
  return row ?? null
}

/** The latest run there is of a sort, with who started it. */
async function latestRun(importId: string, where: SQL) {
  const [row] = await db
    .select({ run: runColumns, startedBy: { userId: user.id, name: user.name } })
    .from(sourceImportRun)
    .leftJoin(user, eq(user.id, sourceImportRun.startedBy))
    .where(and(eq(sourceImportRun.importId, importId), where))
    .orderBy(desc(sourceImportRun.createdAt), desc(sourceImportRun.id))
    .limit(1)
  return row ?? null
}

/**
 * The latest import, if it has ended. What became of its items is read from the items themselves,
 * so it can be told only until the next one begins to settle them.
 */
export async function readLastImport(importId: string) {
  const latest = await latestRun(importId, ne(sourceImportRun.trigger, 'preview'))
  return latest?.run.completedAt ? latest : null
}

const goneDuring = ({ completedAt }: OrganizationRunRow) =>
  completedAt ? lte(sourceImportItem.goneAt, completedAt) : sql`false`

/** The items an import settled, or could not because Glean had stopped listing them by then. */
export const dealtWithBy = (run: OrganizationRunRow): SQL | undefined =>
  or(
    eq(sourceImportItem.settledRunId, run.id),
    and(isConfirmed({ runId: run.id }), goneDuring(run))
  )

type SettledItem = Pick<typeof sourceImportItem.$inferSelect, 'status' | 'reason' | 'goneAt'>

const isWaitReason = (reason: string) => GLEAN_WAIT_REASONS.some((wait) => wait === reason)

/** What became of an item an import dealt with. */
export function outcomeOf(
  { completedAt }: OrganizationRunRow,
  { status, reason, goneAt }: SettledItem
): GleanOrganizationOutcome {
  if (goneAt && completedAt && goneAt <= completedAt) return 'gone'
  if (status === 'deleted_in_sim') return status
  switch (reason) {
    /** One Glean has listed again since is not marked as gone any more, but was never brought. */
    case null:
      return status === 'imported' ? 'brought' : 'gone'
    case 'already_in_sim':
    case 'name_conflict':
    case 'edited_in_sim':
    case 'rejected':
      return reason
    default:
      return isWaitReason(reason) ? 'waiting' : 'failed'
  }
}

async function countOutcomes(importId: string, run: OrganizationRunRow) {
  const rows = await db
    .select({
      status: sourceImportItem.status,
      reason: sourceImportItem.reason,
      goneAt: sourceImportItem.goneAt,
      count: sql<number>`count(*)::int`,
    })
    .from(sourceImportItem)
    .where(and(eq(sourceImportItem.importId, importId), dealtWithBy(run)))
    .groupBy(sourceImportItem.status, sourceImportItem.reason, sourceImportItem.goneAt)
  const counts = new Map<GleanOrganizationOutcome, number>()
  for (const { count, ...item } of rows) {
    const outcome = outcomeOf(run, item)
    counts.set(outcome, (counts.get(outcome) ?? 0) + count)
  }
  return [...counts].map(([outcome, count]) => ({ outcome, count }))
}

export async function readOrganizationImport(actor: GleanImportActor) {
  const [blocked, row] = await Promise.all([blockOf(actor), readImport(actor)])
  if (!row) return { blocked, run: null, last: null, listing: null, listingError: null }
  const [run, last, listing] = await Promise.all([
    latestRun(row.id, runUnfinished),
    readLastImport(row.id),
    readLastListing(db, row.id),
  ])
  return {
    blocked,
    run,
    last: last && { ...last, outcomes: await countOutcomes(row.id, last.run) },
    listing: listing.confirmable,
    listingError: listing.error,
  }
}
