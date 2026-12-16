import { db } from '@sim/db'
import { sourceImport, sourceImportRun, sourceImportSettings } from '@sim/db/schema'
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { IMPORT_SOURCE } from '@/lib/glean/import/conditions'
import { GLEAN_IMPORT_MIN_INTERVAL_MINUTES } from '@/lib/glean/import/ledger'
import { nextRunAfter } from '@/lib/glean/import/schedule'

export type GleanImportSettingsRow = typeof sourceImportSettings.$inferSelect

/** The settings as they apply, also where no admin has saved any. */
export function effectiveSettings(row: GleanImportSettingsRow | null) {
  return {
    enabled: row?.enabled ?? false,
    syncIntervalMinutes: row?.syncIntervalMinutes ?? GLEAN_IMPORT_MIN_INTERVAL_MINUTES,
  }
}

const settingsOf = (organizationId: string) =>
  and(
    eq(sourceImportSettings.organizationId, organizationId),
    eq(sourceImportSettings.source, IMPORT_SOURCE)
  )

const importsOf = (organizationId: string) =>
  and(eq(sourceImport.organizationId, organizationId), eq(sourceImport.source, IMPORT_SOURCE))

function selectSettings(executor: DbOrTx, organizationId: string) {
  return executor.select().from(sourceImportSettings).where(settingsOf(organizationId))
}

/** The organization's import settings; null until an admin has saved any, which is the same as off. */
export async function readSettings(organizationId: string): Promise<GleanImportSettingsRow | null> {
  const [row] = await selectSettings(db, organizationId)
  return row ?? null
}

/**
 * The settings, held until commit, so turning the import off or changing how often it runs waits
 * for what goes by them; `update` is for changing them. Taken before any lock on a run or an import.
 */
export async function holdSettings(
  tx: DbTransaction,
  organizationId: string,
  strength: 'share' | 'update' = 'share'
): Promise<GleanImportSettingsRow | null> {
  const [row] = await selectSettings(tx, organizationId).for(strength)
  return row ?? null
}

/**
 * Moves every run of the organization between going and parked. It waits for the item being
 * written by each, so once the import is off nothing more is written.
 */
async function moveRuns(
  tx: DbTransaction,
  organizationId: string,
  to: 'paused' | 'queued',
  now: Date
): Promise<void> {
  const imports = tx
    .select({ id: sourceImport.id })
    .from(sourceImport)
    .where(importsOf(organizationId))
  await tx
    .update(sourceImportRun)
    .set({ status: to, heartbeatAt: now })
    .where(
      and(
        inArray(sourceImportRun.importId, imports),
        to === 'paused'
          ? sql`${sourceImportRun.status} IN ('queued', 'running')`
          : sql`${sourceImportRun.status} = 'paused'`
      )
    )
}

/**
 * Moves what is already scheduled by as much as the interval changed. Someone who has to sign in
 * again is looked at sooner than any interval, and only ever moved closer.
 */
async function moveNextRuns(
  tx: DbTransaction,
  organizationId: string,
  change: { from: number; to: number },
  now: Date
): Promise<void> {
  const { nextRunAt, reconnectNotifiedAt } = sourceImport
  const at = (time: Date) => sql`${sql.param(time, nextRunAt)}::timestamp`
  await tx
    .update(sourceImport)
    .set({
      nextRunAt: sql`CASE
        WHEN ${reconnectNotifiedAt} IS NOT NULL THEN least(${nextRunAt}, ${at(nextRunAfter(now, change.to))})
        ELSE greatest(${nextRunAt} + make_interval(mins => ${change.to - change.from}::int), ${at(now)})
      END`,
      updatedAt: now,
    })
    .where(and(importsOf(organizationId), isNotNull(nextRunAt)))
}

/** Turns the organization's import on or off, changes how often it runs, or both. */
export async function saveSettings(
  organizationId: string,
  userId: string,
  { enabled, syncIntervalMinutes }: { enabled?: boolean; syncIntervalMinutes?: number }
): Promise<GleanImportSettingsRow> {
  const now = new Date()
  return db.transaction(async (tx) => {
    await tx
      .insert(sourceImportSettings)
      .values({
        ...effectiveSettings(null),
        organizationId,
        source: IMPORT_SOURCE,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
    const current = await holdSettings(tx, organizationId, 'update')
    if (!current) throw new Error('The import settings were not saved')
    const [saved] = await tx
      .update(sourceImportSettings)
      .set({ enabled, syncIntervalMinutes, updatedAt: now, updatedBy: userId })
      .where(settingsOf(organizationId))
      .returning()
    if (saved.enabled !== current.enabled) {
      await moveRuns(tx, organizationId, saved.enabled ? 'queued' : 'paused', now)
    }
    const change = { from: current.syncIntervalMinutes, to: saved.syncIntervalMinutes }
    if (change.from !== change.to) await moveNextRuns(tx, organizationId, change, now)
    return saved
  })
}

/** Turns the import off with nobody asking. The caller has the settings locked. */
export async function turnOff(tx: DbTransaction, organizationId: string): Promise<void> {
  const now = new Date()
  await tx
    .update(sourceImportSettings)
    .set({ enabled: false, updatedAt: now, updatedBy: null })
    .where(settingsOf(organizationId))
  await moveRuns(tx, organizationId, 'paused', now)
}
