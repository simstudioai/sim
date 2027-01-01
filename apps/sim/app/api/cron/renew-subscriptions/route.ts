import { db } from '@sim/db'
import { webhook as webhookTable, workflow as workflowTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { and, eq, inArray, or } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { acquireLock, releaseLock } from '@/lib/core/config/redis'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { runDetached } from '@/lib/core/utils/background'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { deliverableWebhookPredicate } from '@/lib/webhooks/delivery-predicate'
import {
  resolveBackgroundWebhookEnv,
  resolveWebhookRecordProviderConfig,
} from '@/lib/webhooks/env-resolver'
import { mergedProviderConfigSql } from '@/lib/webhooks/provider-config-merge'
import {
  getCredentialAccessToken,
  getNotificationUrl,
} from '@/lib/webhooks/provider-subscription-utils'
import { getProviderHandler, listRenewableProviders } from '@/lib/webhooks/providers'
import { getTeamsSubscriptionChatId } from '@/lib/webhooks/providers/microsoft-teams'

const logger = createLogger('WebhookSubscriptionRenewal')

/** Kept from when this job renewed only Teams, so a rolling deploy never runs two jobs at once. */
const LOCK_KEY = 'teams-subscription-renewal-lock'
/** Lock TTL in seconds — generous enough to cover the provider renewal loop. */
const LOCK_TTL_SECONDS = 300

/** Renewals in flight at once, so a run with many due webhooks fits inside the lock TTL. */
const RENEWAL_CONCURRENCY = 10

/** Microsoft Graph subscriptions are hard-capped at ~3 days. */
const MAX_LIFETIME_MINUTES = 4230

/**
 * Recreate a Teams chat subscription from scratch after the existing one has
 * actually expired on Microsoft's side (PATCH returns 404/410). Without this,
 * a subscription that expires while every renewal attempt in its 48h window
 * failed (revoked consent, prolonged Graph outage, etc.) would stay dead
 * forever — the webhook remains `isActive` but never receives events again.
 */
async function recreateSubscription(
  webhook: Record<string, unknown>,
  config: Record<string, any>,
  accessToken: string
): Promise<{ id: string; expirationDateTime: string } | null> {
  const chatId = getTeamsSubscriptionChatId(config)
  if (!chatId) {
    logger.error(`Missing chatId for webhook ${webhook.id}, cannot recreate subscription`)
    return null
  }

  const notificationUrl = getNotificationUrl(webhook)
  const expirationDateTime = new Date(Date.now() + MAX_LIFETIME_MINUTES * 60 * 1000).toISOString()

  const res = await outboundFetch(microsoftGraphUrl('/v1.0/subscriptions'), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      changeType: 'created,updated',
      notificationUrl,
      lifecycleNotificationUrl: notificationUrl,
      resource: `/chats/${chatId}/messages`,
      includeResourceData: false,
      expirationDateTime,
      clientState: webhook.id,
    }),
  })

  if (!res.ok) {
    const error = await res.json()
    logger.error(`Failed to recreate Teams subscription for webhook ${webhook.id}`, {
      status: res.status,
      error: error.error,
    })
    return null
  }

  const payload = await res.json()
  return { id: payload.id as string, expirationDateTime: payload.expirationDateTime as string }
}

/**
 * Renews (or, once expired on Microsoft's side, recreates) one webhook's Graph subscription.
 * Returns whether the subscription is live again.
 */
async function renewSubscription(
  webhook: typeof webhookTable.$inferSelect,
  config: Record<string, unknown>,
  expiresAt: Date
): Promise<boolean> {
  const requestId = `renewal-${webhook.id}`
  logger.info(
    `Renewing Teams subscription for webhook ${webhook.id} (expires: ${expiresAt.toISOString()})`
  )

  const credentialId = config.credentialId as string | undefined
  const externalSubscriptionId = config.externalSubscriptionId as string | undefined

  if (!credentialId || !externalSubscriptionId) {
    logger.error(`Missing credentialId or externalSubscriptionId for webhook ${webhook.id}`)
    return false
  }

  const accessToken = await getCredentialAccessToken(credentialId, requestId)
  if (!accessToken) {
    logger.error('Failed to get access token for webhook', { webhookId: webhook.id })
    return false
  }

  const newExpirationDateTime = new Date(
    Date.now() + MAX_LIFETIME_MINUTES * 60 * 1000
  ).toISOString()

  const res = await outboundFetch(
    microsoftGraphUrl(`/v1.0/subscriptions/${encodeURIComponent(externalSubscriptionId)}`),
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ expirationDateTime: newExpirationDateTime }),
    }
  )

  let newSubscriptionId: string | undefined
  let newExpiration: string | undefined

  if (!res.ok) {
    const error = await res.json()
    logger.error(
      `Failed to renew Teams subscription ${externalSubscriptionId} for webhook ${webhook.id}`,
      { status: res.status, error: error.error }
    )

    if (res.status === 404 || res.status === 410) {
      const recreated = await recreateSubscription(webhook, config, accessToken)
      if (!recreated) return false
      newSubscriptionId = recreated.id
      newExpiration = recreated.expirationDateTime
      logger.info(
        `Recreated Teams subscription for webhook ${webhook.id} after the previous one expired (new id: ${newSubscriptionId})`
      )
    } else {
      return false
    }
  } else {
    const payload = await res.json()
    newExpiration = payload.expirationDateTime as string
  }

  // Merge only the renewed fields: `config` has `{{VAR}}` references resolved, which must not
  // replace the stored references.
  await db
    .update(webhookTable)
    .set({
      providerConfig: mergedProviderConfigSql({
        ...(newSubscriptionId ? { externalSubscriptionId: newSubscriptionId } : {}),
        subscriptionExpiration: newExpiration,
      }),
      updatedAt: new Date(),
    })
    .where(eq(webhookTable.id, webhook.id))

  logger.info(
    `Successfully renewed Teams subscription for webhook ${webhook.id}. New expiration: ${newExpiration}`
  )
  return true
}

/**
 * The webhook with `{{VAR}}` references in its config resolved the way delivery resolves them,
 * for provider API calls. Renewals persist only the fields they change, never this copy.
 */
async function resolveForRenewal(
  webhook: typeof webhookTable.$inferSelect,
  owner: { userId: string; ownerIsStandIn: boolean },
  workspaceId: string | null
) {
  const envVars = await resolveBackgroundWebhookEnv(owner, workspaceId ?? undefined)
  return resolveWebhookRecordProviderConfig(webhook, owner.userId, workspaceId ?? undefined, {
    envVars,
  })
}

/**
 * Renews provider subscriptions that are close to expiring: Microsoft Teams chat
 * subscriptions (Graph expires them after ~3 days) and every provider whose handler declares
 * a `renewal` hook (Airtable webhooks: disabled 7 days after the last refresh, and their
 * notifications switched off after repeated failed pings).
 *
 * Due renewals run {@link RENEWAL_CONCURRENCY} at a time. Runs detached from the HTTP
 * response so the cron caller does not wait for the provider API loop.
 */
async function renewExpiringSubscriptions(): Promise<{
  checked: number
  renewed: number
  failed: number
  total: number
}> {
  logger.info('Starting webhook subscription renewal job')

  let totalRenewed = 0
  let totalFailed = 0
  let totalChecked = 0

  const webhooksWithWorkflows = await db
    .select({
      webhook: webhookTable,
      workspaceId: workflowTable.workspaceId,
      userId: workflowTable.userId,
      ownerIsStandIn: workflowTable.ownerIsStandIn,
    })
    .from(webhookTable)
    .innerJoin(workflowTable, eq(webhookTable.workflowId, workflowTable.id))
    .where(
      and(
        deliverableWebhookPredicate(webhookTable, 'active_only'),
        or(
          eq(webhookTable.provider, 'microsoft-teams'),
          eq(webhookTable.provider, 'microsoftteams'),
          inArray(webhookTable.provider, listRenewableProviders())
        )
      )
    )

  logger.info('Checking active renewable webhooks for expiring subscriptions', {
    webhookCount: webhooksWithWorkflows.length,
  })

  /** Renew any subscription expiring within the next 48 hours. */
  const renewalThreshold = new Date(Date.now() + 48 * 60 * 60 * 1000)

  const running: Promise<void>[] = []
  const now = Date.now()

  for (const { webhook, workspaceId, ...owner } of webhooksWithWorkflows) {
    const config = (webhook.providerConfig as Record<string, any>) || {}
    const renewal = webhook.provider ? getProviderHandler(webhook.provider).renewal : undefined

    let renew: () => Promise<boolean>
    if (renewal) {
      if (!renewal.isDue(config, now)) continue
      renew = async () =>
        renewal.renew({
          webhook: await resolveForRenewal(webhook, owner, workspaceId),
          requestId: `renewal-${webhook.id}`,
        })
    } else {
      if (config.triggerId !== 'microsoftteams_chat_subscription') continue

      const expirationStr = config.subscriptionExpiration as string | undefined
      if (!expirationStr) continue

      const expiresAt = new Date(expirationStr)
      if (expiresAt > renewalThreshold) continue

      renew = async () => {
        const resolved = await resolveForRenewal(webhook, owner, workspaceId)
        return renewSubscription(webhook, resolved.providerConfig ?? {}, expiresAt)
      }
    }

    totalChecked++

    const task: Promise<void> = (
      workspaceId
        ? withResourceOutboundScope({ workspaceId }, renew, { includeArchived: true })
        : renew()
    )
      .then((renewed) => {
        if (renewed) totalRenewed++
        else totalFailed++
      })
      .catch((error) => {
        logger.error('Error renewing webhook subscription', {
          webhookId: webhook.id,
          error: getErrorMessage(error),
        })
        totalFailed++
      })
      .finally(() => {
        const index = running.indexOf(task)
        if (index !== -1) running.splice(index, 1)
      })
    running.push(task)

    if (running.length >= RENEWAL_CONCURRENCY) {
      await Promise.race(running)
    }
  }

  await Promise.allSettled(running)

  logger.info('Webhook subscription renewal job completed', {
    checked: totalChecked,
    renewed: totalRenewed,
    failed: totalFailed,
  })

  return {
    checked: totalChecked,
    renewed: totalRenewed,
    failed: totalFailed,
    total: webhooksWithWorkflows.length,
  }
}

/**
 * Cron endpoint to renew Teams subscriptions and Airtable webhooks before they expire.
 * Scheduled in docker/crontab (renew-subscriptions).
 *
 * Acknowledges the cron call immediately and renews subscriptions in the
 * background; a Redis lock prevents overlapping runs.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'Webhook subscription renewal')
  if (authError) {
    return authError
  }

  const lockValue = generateShortId()
  const locked = await acquireLock(LOCK_KEY, lockValue, LOCK_TTL_SECONDS, {
    reclaimOnFailure: true,
  })
  if (!locked) {
    return NextResponse.json(
      { success: true, message: 'Renewal already in progress – skipped', status: 'skip' },
      { status: 202 }
    )
  }

  runDetached('webhook-subscription-renewal', async () => {
    try {
      await renewExpiringSubscriptions()
    } finally {
      await releaseLock(LOCK_KEY, lockValue).catch(() => {})
    }
  })

  return NextResponse.json(
    { success: true, message: 'Webhook subscription renewal started', status: 'started' },
    { status: 202 }
  )
})
