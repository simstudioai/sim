import { db } from '@sim/db'
import { account, webhook, workflow, workflowDeploymentVersion } from '@sim/db/schema'
import type { Logger } from '@sim/logger'
import { toNumberOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm'
import { getDeterministicAdmissionRejectionCode } from '@/lib/core/admission/rejection'
import { isReservationHeadroomDenial } from '@/lib/core/admission/transient-failure'
import { isUnavailableFailure } from '@/lib/core/orchestration/types'
import { CredentialRevokedError } from '@/lib/oauth/credential-revoked'
import {
  getOAuthToken,
  refreshAccessTokenIfNeeded,
  resolveOAuthAccountId,
  resolveServiceAccountToken,
} from '@/lib/oauth/credential-service'
import { deliverableWebhookPredicate } from '@/lib/webhooks/delivery-predicate'
import { notifyWebhookAutoDisabled } from '@/lib/webhooks/polling/disable-notifications'
import type { PollOutcome, WebhookRecord, WorkflowRecord } from '@/lib/webhooks/polling/types'
import type { PolledWebhookEventResult } from '@/lib/webhooks/processor'
import { mergedProviderConfigSql } from '@/lib/webhooks/provider-config-merge'
import { MAX_CONSECUTIVE_FAILURES } from '@/triggers/constants'

/** Concurrency limit for parallel webhook processing. Standardized across all providers. */
const CONCURRENCY = 10

/** Wait after one failed source fetch; doubles with each further consecutive one. */
const POLL_BACKOFF_BASE_MS = 60_000
const POLL_BACKOFF_MAX_MS = 60 * 60_000
/** Absorbs cron jitter so a window ending just after a tick starts does not cost that tick. */
const POLL_TICK_TOLERANCE_MS = 10_000
/** Ceiling on a source's own `Retry-After`, so a hostile feed cannot park a trigger for days. */
const POLL_RETRY_AFTER_MAX_MS = 24 * 60 * 60_000

/**
 * Longest an email poller downloads one email's attachments before running it without them. Shorter
 * than the lease of `pollingIdempotency`, so another poll never runs an email still being read.
 */
export const POLL_ATTACHMENT_TIMEOUT_MS = 45 * 60_000

export const POLL_BACKOFF_UNTIL_KEY = 'pollBackoffUntil'
export const POLL_SOURCE_FAILURES_KEY = 'pollSourceFailures'

/**
 * Whether a webhook is inside the backoff window {@link recordPollSourceFailure}
 * set after a poll failed. Item-processing failures never set one.
 */
export function isPollBackedOff(providerConfig: unknown, now: number): boolean {
  const value = toRecord(providerConfig)[POLL_BACKOFF_UNTIL_KEY]
  const until = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return !Number.isNaN(until) && until - POLL_TICK_TOLERANCE_MS > now
}

/**
 * Stops a poller's batch when execution admission refused an item. The refusal
 * says nothing about the item, so it must be delivered once admission lets it
 * through. Thrown from inside the item's idempotency callback, so the refused
 * item is not recorded as processed; the poller returns `skipped` without
 * counting a failure. `clearsOnItsOwn` is false for a refusal that holds until a
 * person acts (`lib/core/admission/rejection`), which can outlast the duplicate
 * checks of items completed before it.
 */
export class PollAdmissionRefusedError extends Error {
  readonly clearsOnItsOwn: boolean

  constructor(
    result: Pick<PolledWebhookEventResult, 'statusCode' | 'error'>,
    clearsOnItsOwn: boolean
  ) {
    super(`Execution admission refused (${result.statusCode}): ${result.error}`)
    this.name = 'PollAdmissionRefusedError'
    this.clearsOnItsOwn = clearsOnItsOwn
  }
}

/**
 * Throws {@link PollAdmissionRefusedError} when execution admission refused a polled event: for a
 * reason that holds until a person acts, or for capacity that frees up on its own (a refusal
 * marked `retryable`, or base-charge headroom held by runs in flight).
 */
export function throwIfAdmissionRefused(result: PolledWebhookEventResult): void {
  if (getDeterministicAdmissionRejectionCode(result) !== undefined) {
    throw new PollAdmissionRefusedError(result, false)
  }
  const clearsOnItsOwn =
    result.retryable === true ||
    (result.statusCode !== undefined &&
      isReservationHeadroomDenial({ statusCode: result.statusCode, code: result.code }))
  if (clearsOnItsOwn) throw new PollAdmissionRefusedError(result, true)
}

/**
 * Whether a poll stopped by `error` is stopped by something that is not the webhook's fault: an
 * execution admission refusal ({@link PollAdmissionRefusedError}) or an outage of Sim's own egress
 * route.
 */
export function isUncountedPollFailure(error: unknown): boolean {
  return error instanceof PollAdmissionRefusedError || isUnavailableFailure(error)
}

/**
 * Whether a poller whose cursor moves past what it fetched should stop its batch on `error` even
 * after earlier items completed, leaving its cursor for the next poll. Only for a stop that clears
 * within minutes: the completed items' duplicate checks then still hold when the next poll fetches
 * them again. A refusal that holds until a person acts can outlast those checks, so after a
 * completed item the poller keeps only what it can prove complete: IMAP saves its UIDs up to the
 * refused email, Outlook that email's received time with the emails it already delivered from there
 * on, and Gmail its history cursor before the refused email's record, with the emails it already
 * delivered from that record. A Gmail search, whose cursor cannot stop mid-batch, counts it as an
 * item failure.
 */
export function holdsCursorPastCompletedItems(error: unknown): boolean {
  return (
    isUnavailableFailure(error) ||
    (error instanceof PollAdmissionRefusedError && error.clearsOnItsOwn)
  )
}

/**
 * Logs and skips an {@link isUncountedPollFailure}, so it never counts toward
 * `MAX_CONSECUTIVE_FAILURES`; `null` for any other error, which the poller records as a failure.
 */
export function skipUncountedPollFailure(
  error: unknown,
  logger: Logger,
  webhookId: string
): 'skipped' | null {
  if (!isUncountedPollFailure(error)) return null
  if (error instanceof PollAdmissionRefusedError) {
    logger.info('Execution admission refused the webhook; left its items for a later poll', {
      webhookId,
    })
  } else {
    logger.warn('Egress route unavailable; left the webhook for a later poll', { webhookId })
  }
  return 'skipped'
}

/**
 * A source answered a poll's fetch with a non-2xx status. `retryAfterMs` is the
 * wait it asked for, from `Retry-After` or a Telegram-style `FLOOD_WAIT_<seconds>`.
 */
export class PollFetchError extends Error {
  readonly status: number
  readonly retryAfterMs: number | null

  constructor(message: string, status: number, retryAfterMs: number | null) {
    super(message)
    this.name = 'PollFetchError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

/** The wait a rate-limited source asked for, from `Retry-After` or a `FLOOD_WAIT_<seconds>` body. */
export function readPollRetryAfterMs(retryAfterHeader: string | null, body: string): number | null {
  const fromHeader = parseRetryAfter(retryAfterHeader, POLL_RETRY_AFTER_MAX_MS)
  if (fromHeader !== null) return fromHeader
  const floodWait = /FLOOD_WAIT_(\d+)/.exec(body)
  return floodWait ? Math.min(Number(floodWait[1]) * 1000, POLL_RETRY_AFTER_MAX_MS) : null
}

/** Config updates that clear a recorded source backoff once a fetch succeeds. */
export function clearPollBackoff(providerConfig: unknown): Record<string, undefined> {
  const config = toRecord(providerConfig)
  return POLL_SOURCE_FAILURES_KEY in config || POLL_BACKOFF_UNTIL_KEY in config
    ? { [POLL_SOURCE_FAILURES_KEY]: undefined, [POLL_BACKOFF_UNTIL_KEY]: undefined }
    : {}
}

/**
 * Records a failed poll (its source fetch, or the credential it needed): logs it once (a source's own 4xx at
 * `warn`, anything else at `error`) and counts the failure. The next fetch waits
 * about 2^(n-1) minutes after n consecutive source failures, capped at an hour and
 * measured from the failed poll's start so a slow poll does not also cost the next
 * tick, or longer when the source's `Retry-After`, counted from its answer, asks.
 * Skipped polls do not count toward `MAX_CONSECUTIVE_FAILURES`, so a source failing
 * nonstop reaches the auto-disable after roughly four days instead of 100 minutes. An
 * outage of Sim's own egress route backs off the same way but never counts. A credential
 * the provider revoked turns the webhook off at once: only its owner reconnecting can
 * restore it, so retrying for days would only delay telling them.
 */
export async function recordPollSourceFailure(
  webhookData: Pick<WebhookRecord, 'id' | 'providerConfig'>,
  pollStartedAt: number,
  error: unknown,
  message: string,
  logger: Logger
): Promise<void> {
  if (error instanceof CredentialRevokedError) {
    logger.warn(message, { error: error.message })
    await disableWebhookForRevokedCredential(webhookData.id, logger)
    return
  }
  const retryAfterMs = error instanceof PollFetchError ? error.retryAfterMs : null
  if (error instanceof PollFetchError && error.status >= 400 && error.status < 500) {
    logger.warn(message, {
      status: error.status,
      error: error.message,
      ...(retryAfterMs !== null ? { retryAfterMs } : {}),
    })
  } else {
    logger.error(message, error)
  }

  const failures =
    (toNumberOrNull(toRecord(webhookData.providerConfig)[POLL_SOURCE_FAILURES_KEY]) ?? 0) + 1
  const backoffMs = backoffWithJitter(failures, null, {
    baseMs: POLL_BACKOFF_BASE_MS,
    maxMs: POLL_BACKOFF_MAX_MS,
  })
  const backoffUntil = Math.max(pollStartedAt + backoffMs, Date.now() + (retryAfterMs ?? 0))
  await updateWebhookProviderConfig(
    webhookData.id,
    {
      [POLL_SOURCE_FAILURES_KEY]: failures,
      [POLL_BACKOFF_UNTIL_KEY]: new Date(backoffUntil).toISOString(),
    },
    logger
  )
  if (!isUnavailableFailure(error)) await markWebhookFailed(webhookData.id, logger)
}

/**
 * Turns off a webhook whose credential the provider revoked, and tells its owner and the
 * workspace admins. Only the update that actually turns it off notifies.
 */
async function disableWebhookForRevokedCredential(webhookId: string, logger: Logger) {
  try {
    const now = new Date()
    const [disabled] = await db
      .update(webhook)
      .set({ isActive: false, lastFailedAt: now, updatedAt: now })
      .where(and(eq(webhook.id, webhookId), eq(webhook.isActive, true)))
      .returning({ id: webhook.id })
    if (!disabled) return
    logger.warn('Webhook auto-disabled after its credential was revoked', { webhookId })
    await notifyWebhookAutoDisabled({ webhookId, reason: 'credential_revoked' })
  } catch (err) {
    logger.error('Failed to disable webhook with a revoked credential', { webhookId, error: err })
  }
}

/**
 * Increment the webhook's failure count, auto-disabling it once the count
 * reaches MAX_CONSECUTIVE_FAILURES. One statement, so an enable that resets the
 * count concurrently is never followed by a disable decided on the old count.
 * The locked `prior` read reports whether this update is the one that disabled
 * the webhook, so a failure on an already-disabled webhook neither logs nor
 * notifies anyone.
 */
export async function markWebhookFailed(webhookId: string, logger: Logger): Promise<void> {
  try {
    const now = new Date()
    const reachesLimit = sql`COALESCE(${webhook.failedCount}, 0) + 1 >= ${MAX_CONSECUTIVE_FAILURES}`
    const prior = db
      .select({ wasActive: webhook.isActive })
      .from(webhook)
      .where(eq(webhook.id, webhookId))
      .for('update')
      .as('prior')
    const [result] = await db
      .update(webhook)
      .set({
        failedCount: sql`COALESCE(${webhook.failedCount}, 0) + 1`,
        lastFailedAt: now,
        isActive: sql`CASE WHEN ${reachesLimit} THEN false ELSE ${webhook.isActive} END`,
        updatedAt: now,
      })
      .from(prior)
      .where(eq(webhook.id, webhookId))
      .returning({ isActive: webhook.isActive, wasActive: prior.wasActive })

    if (result?.wasActive && !result.isActive) {
      logger.warn('Webhook auto-disabled after consecutive failures', {
        webhookId,
        consecutiveFailures: MAX_CONSECUTIVE_FAILURES,
      })
      await notifyWebhookAutoDisabled({
        webhookId,
        reason: 'consecutive_failures',
        failedCount: MAX_CONSECUTIVE_FAILURES,
      })
    }
  } catch (err) {
    logger.error('Failed to mark webhook as failed', { webhookId, error: err })
  }
}

/**
 * Resets the webhook's failure count on a successful poll, and drops any source
 * backoff {@link recordPollSourceFailure} left, so the next failure starts over.
 */
export async function markWebhookSuccess(webhookId: string, logger: Logger): Promise<void> {
  try {
    /** Only an object config can hold a backoff. */
    const backoffRecorded = sql`(jsonb_typeof(${webhook.providerConfig}::jsonb) = 'object' AND ${webhook.providerConfig}::jsonb ? ${POLL_SOURCE_FAILURES_KEY}::text)`
    await db
      .update(webhook)
      .set({
        failedCount: 0,
        providerConfig: sql`CASE WHEN ${backoffRecorded} THEN (${webhook.providerConfig}::jsonb - ${POLL_SOURCE_FAILURES_KEY}::text - ${POLL_BACKOFF_UNTIL_KEY}::text)::json ELSE ${webhook.providerConfig} END`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(webhook.id, webhookId),
          or(isNull(webhook.failedCount), ne(webhook.failedCount, 0), backoffRecorded)
        )
      )
  } catch (err) {
    logger.error('Failed to mark webhook as successful', { webhookId, error: err })
  }
}

/**
 * Fetch all active webhooks for a provider, joined with their workflow; with a
 * `workspaceId`, only those whose workflow lives in that workspace.
 */
export async function fetchActiveWebhooks(
  provider: string,
  scope?: { workspaceId: string }
): Promise<{ webhook: WebhookRecord; workflow: WorkflowRecord }[]> {
  const rows = await db
    .select({ webhook, workflow })
    .from(webhook)
    .innerJoin(workflow, eq(webhook.workflowId, workflow.id))
    .leftJoin(
      workflowDeploymentVersion,
      and(
        eq(workflowDeploymentVersion.workflowId, workflow.id),
        eq(workflowDeploymentVersion.isActive, true)
      )
    )
    .where(
      and(
        eq(webhook.provider, provider),
        deliverableWebhookPredicate(webhook),
        eq(workflow.isDeployed, true),
        isNull(workflow.archivedAt),
        scope ? eq(workflow.workspaceId, scope.workspaceId) : undefined,
        or(
          eq(webhook.deploymentVersionId, workflowDeploymentVersion.id),
          and(isNull(workflowDeploymentVersion.id), isNull(webhook.deploymentVersionId))
        )
      )
    )

  return rows
}

/**
 * Run an async function over entries with bounded concurrency.
 * Returns aggregate success/failure counts.
 */
export async function runWithConcurrency(
  entries: { webhook: WebhookRecord; workflow: WorkflowRecord }[],
  processFn: (entry: { webhook: WebhookRecord; workflow: WorkflowRecord }) => Promise<PollOutcome>,
  logger: Logger
): Promise<{ successCount: number; failureCount: number; skippedCount: number }> {
  const running: Promise<void>[] = []
  let successCount = 0
  let failureCount = 0
  let skippedCount = 0

  for (const entry of entries) {
    const promise: Promise<void> = processFn(entry)
      .then((result) => {
        if (result === 'success') {
          successCount++
        } else if (result === 'skipped') {
          skippedCount++
        } else {
          failureCount++
        }
      })
      .catch((err) => {
        logger.error('Unexpected error in webhook processing:', err)
        failureCount++
      })
      .finally(() => {
        const idx = running.indexOf(promise)
        if (idx !== -1) running.splice(idx, 1)
      })

    running.push(promise)

    if (running.length >= CONCURRENCY) {
      await Promise.race(running)
    }
  }

  await Promise.allSettled(running)

  return { successCount, failureCount, skippedCount }
}

/**
 * Atomically merge provider-specific config fields into `webhook.provider_config`.
 * Each provider passes its specific state updates (historyId, lastSeenGuids, etc.); a field
 * set to `undefined` is removed. Failures are logged, not thrown.
 */
export async function updateWebhookProviderConfig(
  webhookId: string,
  configUpdates: Record<string, unknown>,
  logger: Logger
): Promise<void> {
  try {
    await db
      .update(webhook)
      .set({
        providerConfig: mergedProviderConfigSql(configUpdates),
        updatedAt: new Date(),
      })
      .where(eq(webhook.id, webhookId))
  } catch (err) {
    logger.error('Failed to update webhook config', { webhookId, error: err })
  }
}

/**
 * {@link updateWebhookProviderConfig} for updates that depend on what is stored, which an
 * overlapping poll may have changed. The row stays locked from the read to the write, so
 * `getUpdates` must not wait on anything.
 */
export async function updateWebhookProviderConfigFromStored(
  webhookId: string,
  getUpdates: (stored: Record<string, unknown>) => Record<string, unknown>,
  logger: Logger
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ providerConfig: webhook.providerConfig })
        .from(webhook)
        .where(eq(webhook.id, webhookId))
        .for('update')
      if (!row) return
      await tx
        .update(webhook)
        .set({
          providerConfig: mergedProviderConfigSql(getUpdates(toRecord(row.providerConfig))),
          updatedAt: new Date(),
        })
        .where(eq(webhook.id, webhookId))
    })
  } catch (err) {
    logger.error('Failed to update webhook config', { webhookId, error: err })
  }
}

/**
 * Resolve OAuth credentials for a webhook. Shared by Gmail and Outlook.
 * Returns the access token or throws on failure.
 */
export async function resolveOAuthCredential(
  webhookData: WebhookRecord,
  oauthProvider: string,
  requestId: string
): Promise<string> {
  const metadata = webhookData.providerConfig as Record<string, unknown> | null
  const credentialId = metadata?.credentialId as string | undefined
  const userId = metadata?.userId as string | undefined

  if (!credentialId && !userId) {
    throw new Error(`Missing credential info for webhook ${webhookData.id}`)
  }

  let accessToken: string | null = null

  if (credentialId) {
    const resolved = await resolveOAuthAccountId(credentialId)
    if (!resolved) {
      throw new Error(
        `Failed to resolve OAuth account for credential ${credentialId}, webhook ${webhookData.id}`
      )
    }
    if (resolved.credentialType === 'service_account' && resolved.credentialId) {
      const { accessToken: serviceAccountToken } = await resolveServiceAccountToken(
        resolved.credentialId,
        resolved.providerId
      )
      return serviceAccountToken
    }
    const rows = await db
      .select({ userId: account.userId })
      .from(account)
      .where(eq(account.id, resolved.accountId))
      .limit(1)
    if (!rows.length) {
      throw new Error(`Credential ${credentialId} not found for webhook ${webhookData.id}`)
    }
    const ownerUserId = rows[0].userId
    accessToken = await refreshAccessTokenIfNeeded(
      resolved.accountId,
      ownerUserId,
      requestId,
      undefined,
      undefined,
      { throwIfRevoked: true }
    )
  } else if (userId) {
    accessToken = await getOAuthToken(userId, oauthProvider)
  }

  if (!accessToken) {
    throw new Error(`Failed to get ${oauthProvider} access token for webhook ${webhookData.id}`)
  }

  return accessToken
}
