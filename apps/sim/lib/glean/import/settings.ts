import { db } from '@sim/db'
import { gleanImport, gleanImportRun, gleanImportSettings, member } from '@sim/db/schema'
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent, enqueueOutboxEvents } from '@/lib/core/outbox/service'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { askedToImport } from '@/lib/glean/import/conditions'
import {
  GLEAN_IMPORT_NOTICE_EVENT,
  GLEAN_IMPORT_SHUTOFF_EVENT,
  type GleanImportNotice,
  type GleanImportShutoff,
} from '@/lib/glean/import/events'
import { lastDailyRun, reportKeptUntil } from '@/lib/glean/import/schedule'

export type GleanImportSettingsRow = typeof gleanImportSettings.$inferSelect

function selectSettings(executor: DbOrTx, organizationId: string) {
  return executor
    .select()
    .from(gleanImportSettings)
    .where(eq(gleanImportSettings.organizationId, organizationId))
}

/** The organization's import settings; null until an admin has set the shutoff date. */
export async function readSettings(
  organizationId: string,
  executor: DbOrTx = db
): Promise<GleanImportSettingsRow | null> {
  const [row] = await selectSettings(executor, organizationId)
  return row ?? null
}

/** The settings, held until commit, so a pause or a new date waits for what is being started. */
export async function holdSettings(
  tx: DbTransaction,
  organizationId: string
): Promise<GleanImportSettingsRow | null> {
  const [row] = await selectSettings(tx, organizationId).for('share')
  return row ?? null
}

async function lockSettings(
  tx: DbTransaction,
  organizationId: string
): Promise<GleanImportSettingsRow | null> {
  const [row] = await selectSettings(tx, organizationId).for('update')
  return row ?? null
}

/**
 * Moves every run of the organization between going and parked. It waits for the item being
 * written by each, so once a pause returns nothing more is written.
 */
async function moveRuns(
  tx: DbTransaction,
  organizationId: string,
  to: 'paused' | 'queued',
  now: Date
): Promise<void> {
  const imports = tx
    .select({ id: gleanImport.id })
    .from(gleanImport)
    .where(eq(gleanImport.organizationId, organizationId))
  await tx
    .update(gleanImportRun)
    .set({ status: to, heartbeatAt: now })
    .where(
      and(
        inArray(gleanImportRun.importId, imports),
        to === 'paused'
          ? sql`${gleanImportRun.status} IN ('queued', 'running')`
          : sql`${gleanImportRun.status} = 'paused'`
      )
    )
}

/** Changes the shutoff date, the pause switch, or both. */
export async function saveSettings(
  organizationId: string,
  userId: string,
  { shutoffAt, paused }: { shutoffAt?: Date; paused?: boolean }
): Promise<GleanImportSettingsRow> {
  const now = new Date()
  if (shutoffAt && shutoffAt <= now) {
    throw new OrchestrationError('validation', 'The shutoff date has to be in the future')
  }
  return db.transaction(async (tx) => {
    if (shutoffAt) {
      await tx
        .insert(gleanImportSettings)
        .values({ organizationId, shutoffAt, updatedBy: userId, createdAt: now, updatedAt: now })
        .onConflictDoNothing()
    }
    const current = await lockSettings(tx, organizationId)
    if (!current) throw new OrchestrationError('validation', 'Set the shutoff date first')
    if (shutoffAt && reportKeptUntil(current.shutoffAt) <= now) {
      throw new OrchestrationError('conflict', 'This import is over and its reports are deleted')
    }
    const pauses = paused === true && current.pausedAt === null
    const resumes = paused === false && current.pausedAt !== null
    const [saved] = await tx
      .update(gleanImportSettings)
      .set({
        ...(shutoffAt && { shutoffAt }),
        ...(pauses && { pausedAt: now, pausedBy: userId }),
        ...(resumes && { pausedAt: null, pausedBy: null }),
        updatedAt: now,
        updatedBy: userId,
      })
      .where(eq(gleanImportSettings.organizationId, organizationId))
      .returning()
    if (pauses) await moveRuns(tx, organizationId, 'paused', now)
    if (resumes) await moveRuns(tx, organizationId, 'queued', now)
    if (shutoffAt) {
      /** Where the date moves again, the event for the old one finds that out and does nothing. */
      await enqueueOutboxEvent<GleanImportShutoff>(
        tx,
        GLEAN_IMPORT_SHUTOFF_EVENT,
        { organizationId },
        { availableAt: shutoffAt }
      )
    }
    if (shutoffAt && shutoffAt > current.shutoffAt) {
      /** People whose last daily run had been and gone have days left again. */
      await tx
        .update(gleanImport)
        .set({ nextRunAt: now, updatedAt: now })
        .where(
          and(
            eq(gleanImport.organizationId, organizationId),
            eq(gleanImport.keepImporting, true),
            isNull(gleanImport.nextRunAt),
            askedToImport
          )
        )
    } else if (shutoffAt) {
      /** Nobody's last run may be left for a time when Glean is already off. */
      const last = lastDailyRun(now, shutoffAt)
      await tx
        .update(gleanImport)
        .set({ nextRunAt: last, updatedAt: now })
        .where(and(eq(gleanImport.organizationId, organizationId), gt(gleanImport.nextRunAt, last)))
    }
    return saved
  })
}

/**
 * Pauses an organization whose Glean registration stopped working, and tells its admins. Nobody's
 * import can go on until one of them has fixed it and resumed, and each then goes on from where it
 * stood. An organization already paused is left as it is, so the admins are told once.
 */
export async function pauseForRegistration(
  organizationId: string,
  now = new Date()
): Promise<void> {
  await db.transaction(async (tx) => {
    const settings = await lockSettings(tx, organizationId)
    if (!settings || settings.pausedAt) return
    await tx
      .update(gleanImportSettings)
      .set({ pausedAt: now, pausedBy: null, updatedAt: now, updatedBy: null })
      .where(eq(gleanImportSettings.organizationId, organizationId))
    await moveRuns(tx, organizationId, 'paused', now)
    const admins = await tx
      .select({ userId: member.userId })
      .from(member)
      .where(
        and(eq(member.organizationId, organizationId), inArray(member.role, ['owner', 'admin']))
      )
    await enqueueOutboxEvents<GleanImportNotice>(
      tx,
      GLEAN_IMPORT_NOTICE_EVENT,
      admins.map(({ userId }) => ({ kind: 'registration_rejected', organizationId, userId }))
    )
  })
}
