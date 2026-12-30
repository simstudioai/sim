import { createLogger } from '@sim/logger'
import { hmacSha256Hex } from '@sim/security/hmac'
import { getErrorMessage } from '@sim/utils/errors'
import { omit, toRecord } from '@sim/utils/object'
import type { NextRequest } from 'next/server'
import { env } from '@/lib/core/config/env'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { isSensitiveKey } from '@/lib/core/security/redaction'
import {
  resolveBackgroundWebhookEnv,
  resolveWebhookProviderConfig,
  resolveWebhookRecordProviderConfig,
} from '@/lib/webhooks/env-resolver'
import { getProviderHandler } from '@/lib/webhooks/providers'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import {
  createResolvedSecretMatcher,
  projectResolvedSecretContent,
} from '@/executor/utils/resolved-secret-content-projection'
import { OPAQUE_RESOLVED_SECRET_REPLACEMENT } from '@/executor/utils/resolved-secret-matcher'

const logger = createLogger('WebhookProviderSubscriptions')

/**
 * Resolving credentials must not make a provider's exception a durable plaintext export. An egress
 * outage keeps its `unavailable` classification (with fixed text) so callers can report it as such.
 */
function projectProviderFailure(
  error: unknown,
  secrets: ReadonlyMap<string, string>,
  providerConfig: Record<string, unknown>
): Error {
  const classified = asOrchestrationError(error)
  if (classified?.code === 'unavailable') return classified
  let message = 'Webhook provider request failed'
  try {
    const matches = [...secrets].map(([name, plaintext]) => ({
      plaintext,
      replacement: `{{${name}}}`,
    }))
    const resolvedValues = new Set(secrets.values())
    for (const [field, value] of Object.entries(providerConfig)) {
      if (isSensitiveKey(field) && typeof value === 'string' && !resolvedValues.has(value)) {
        matches.push({ plaintext: value, replacement: OPAQUE_RESOLVED_SECRET_REPLACEMENT })
      }
    }
    const matcher = createResolvedSecretMatcher(matches)
    const projection = matcher
      ? projectResolvedSecretContent(getErrorMessage(error), matcher)
      : { safe: true, value: getErrorMessage(error) }
    if (projection.safe && typeof projection.value === 'string') message = projection.value
  } catch {
    /** Uninspectable diagnostics retain no provider-controlled content. */
  }
  const projected =
    error instanceof WebhookDeploymentConfigurationError
      ? new WebhookDeploymentConfigurationError(message)
      : new Error(message)
  if (error instanceof Error && 'status' in error && typeof error.status === 'number')
    Object.assign(projected, { status: error.status })
  return projected
}

type ExternalSubscriptionResult = {
  updatedProviderConfig: Record<string, unknown>
  externalSubscriptionCreated: boolean
}

/** System-managed fields that should not trigger recreation. */
const SYSTEM_MANAGED_FIELDS = new Set([
  'externalId',
  'previousSubscription',
  'subscriptionScope',
  'subscriptionActivationPending',
  'externalSubscriptionId',
  'eventTypes',
  'webhookTag',
  'webhookSecret',
  'signingSecret',
  'secretToken',
  'historyId',
  'partialRecord',
  'handledEmails',
  'lastCheckedTimestamp',
  'lastSeenGuids',
  'etag',
  'lastModified',
  'pollBackoffUntil',
  'pollSourceFailures',
  'setupCompleted',
  'subscriptionExpiration',
  'userId',
  // Provider-managed API origin (Zoho Desk's data center, BambooHR's company),
  // set by createSubscription rather than a user trigger field, so it must not
  // count as a config change that forces delete/recreate.
  'apiDomain',
  // Autodesk provider-managed: the APS region the hook was created in (the selected hub's
  // region when the trigger's Region is blank), set by createSubscription and read on delete.
  'hookRegion',
  // Airtable provider-managed: the payload cursor advanced on every ping, and the MAC secret
  // returned once when the webhook is created.
  'externalWebhookCursor',
  'macSecret',
  // Issued by createSubscription and kept out of webhook reads, so an editor's draft never carries
  // them back: RevenueCat's authorization header secret and every Grain hook id.
  'authHeaderSecret',
  'externalIds',
])

/**
 * System-managed fields that only a subscription the provider creates writes. On any other
 * trigger the user types them, so they are part of its registration identity.
 */
const SUBSCRIPTION_ISSUED_FIELDS = new Set([
  'webhookSecret',
  'signingSecret',
  'secretToken',
  'eventTypes',
])

/** Whether deploying `providerConfig` registers a subscription, rather than leaving it to the user. */
function registersSubscription(
  provider: string,
  providerConfig: Readonly<Record<string, unknown>>
): boolean {
  const handler = getProviderHandler(provider)
  return (
    Boolean(handler.createSubscription) && (handler.createsSubscription?.(providerConfig) ?? true)
  )
}

/**
 * Identifies what a subscription watches, from the settings it was created with after their
 * `{{VAR}}` references were resolved: a reference keeps its text when its value moves to another
 * account. Keyed, because the settings can include an API key.
 */
export function getSubscriptionScope(
  provider: string,
  resolvedProviderConfig: Readonly<Record<string, unknown>>
): string | undefined {
  const handover = getProviderHandler(provider).subscriptionHandover
  if (!handover) return undefined
  const settings = handover.scopeFields.map((field) => resolvedProviderConfig[field] || '')
  return hmacSha256Hex(
    `webhook-subscription-scope:${JSON.stringify([provider, ...settings])}`,
    env.BETTER_AUTH_SECRET
  )
}

/**
 * The signing secrets of a subscription that `next` replaces, or null when its last events must not
 * be accepted: the user typed the secret, the provider does not support a handover, or the new
 * subscription is not known to watch the same thing, so its workflow must not run for the old one's
 * events.
 */
export function getReplacedSubscriptionSecrets(
  provider: string,
  replaced: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): Record<string, string> | null {
  if (!getProviderHandler(provider).subscriptionHandover) return null
  if (!replaced.subscriptionScope || replaced.subscriptionScope !== next.subscriptionScope) {
    return null
  }
  if (!registersSubscription(provider, replaced) || !registersSubscription(provider, next)) {
    return null
  }
  const secrets: Record<string, string> = {}
  for (const field of ['webhookSecret', 'signingSecret', 'secretToken']) {
    const value = replaced[field]
    if (typeof value === 'string' && value) secrets[field] = value
  }
  return Object.keys(secrets).length > 0 ? secrets : null
}

/**
 * Returns the user-controlled projection used for stable registration identity.
 *
 * Provider-managed subscription metadata and mutable polling cursors are intentionally omitted.
 * Subscription-issued fields are omitted only when this config registers a subscription;
 * otherwise a redeploy that changes only one of them must register again.
 */
export function projectDesiredWebhookProviderConfig(
  provider: string,
  providerConfig: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const issuesSubscriptions = registersSubscription(provider, providerConfig)
  const omitted = [...SYSTEM_MANAGED_FIELDS].filter(
    (field) => issuesSubscriptions || !SUBSCRIPTION_ISSUED_FIELDS.has(field)
  )
  return omit(providerConfig, omitted)
}

/** Returns true when user-controlled persisted webhook configuration changed. */
export function hasWebhookConfigChanged(
  previousConfig: Record<string, unknown>,
  nextConfig: Record<string, unknown>
): boolean {
  const allKeys = new Set([...Object.keys(previousConfig), ...Object.keys(nextConfig)])

  for (const key of allKeys) {
    if (SYSTEM_MANAGED_FIELDS.has(key)) continue

    const previousValue = previousConfig[key]
    const nextValue = nextConfig[key]
    const previousComparable =
      typeof previousValue === 'object' ? JSON.stringify(previousValue ?? null) : previousValue
    const nextComparable =
      typeof nextValue === 'object' ? JSON.stringify(nextValue ?? null) : nextValue

    if (previousComparable !== nextComparable) return true
  }

  return false
}

/**
 * Ask the provider handler to create an external webhook subscription, if that
 * provider supports automatic registration.
 *
 * `providerConfig` may contain unresolved `{{ENV_VAR}}` references (e.g. an
 * API key field backed by an environment variable) — these are resolved here
 * before the provider call so deploy-triggered registration (this function is
 * also called from the async deployment outbox, not just the interactive
 * webhook-save route) behaves the same as a manual save. The persisted
 * `providerConfig` returned to the caller stays unresolved; only the
 * provider-managed fields from `result.providerConfigUpdates` get merged in.
 *
 * The returned provider-managed fields are merged back into `providerConfig`
 * by the caller.
 */
export async function createExternalWebhookSubscription(
  request: NextRequest,
  webhookData: Record<string, unknown>,
  workflow: Record<string, unknown>,
  userId: string,
  requestId: string,
  options: { signal?: AbortSignal } = {}
): Promise<ExternalSubscriptionResult> {
  const provider = webhookData.provider as string
  const providerConfig = toRecord(webhookData.providerConfig)
  const handler = getProviderHandler(provider)

  if (!handler.createSubscription) {
    return { updatedProviderConfig: providerConfig, externalSubscriptionCreated: false }
  }

  const workspaceId = typeof workflow.workspaceId === 'string' ? workflow.workspaceId : undefined

  const secrets = new Map<string, string>()
  const resolvedProviderConfig = await resolveWebhookProviderConfig(
    providerConfig,
    userId,
    workspaceId,
    { onResolved: (name, value) => secrets.set(name, value) }
  )

  /**
   * Last abort check before the irreversible external call: a lease-expired
   * outbox handler must not mint a provider resource it can no longer
   * durably record.
   */
  const result = await withResourceOutboundScope({ workspaceId }, () => {
    options.signal?.throwIfAborted()
    return handler.createSubscription!({
      webhook: { ...webhookData, providerConfig: resolvedProviderConfig },
      workflow,
      userId,
      requestId,
      request,
    })
  }).catch((error: unknown) => {
    throw projectProviderFailure(error, secrets, resolvedProviderConfig)
  })

  if (!result) {
    return { updatedProviderConfig: providerConfig, externalSubscriptionCreated: false }
  }

  return {
    updatedProviderConfig: {
      ...providerConfig,
      ...result.providerConfigUpdates,
      ...(handler.subscriptionHandover && {
        subscriptionScope: getSubscriptionScope(provider, resolvedProviderConfig),
      }),
    },
    externalSubscriptionCreated: true,
  }
}

/** Activates provider state after the authorized caller has durably stored its external ID and credentials. */
export async function activateExternalWebhookSubscription(
  request: NextRequest,
  webhookData: Record<string, unknown>,
  workflow: Record<string, unknown>,
  userId: string,
  requestId: string,
  options: { signal?: AbortSignal } = {}
): Promise<void> {
  const handler = getProviderHandler(String(webhookData.provider))
  const activateSubscription = handler.activateSubscription
  if (
    !activateSubscription ||
    toRecord(webhookData.providerConfig).subscriptionActivationPending === false
  )
    return
  const workspaceId = typeof workflow.workspaceId === 'string' ? workflow.workspaceId : undefined
  const secrets = new Map<string, string>()
  const providerConfig = await resolveWebhookProviderConfig(
    toRecord(webhookData.providerConfig),
    userId,
    workspaceId,
    { onResolved: (name, value) => secrets.set(name, value) }
  )
  await withResourceOutboundScope({ workspaceId }, () => {
    options.signal?.throwIfAborted()
    return activateSubscription({
      request,
      webhook: { ...webhookData, providerConfig },
      workflow,
      userId,
      requestId,
    })
  }).catch((error: unknown) => {
    throw projectProviderFailure(error, secrets, providerConfig)
  })
}

/**
 * Clean up external webhook subscriptions for a webhook.
 *
 * Resolves persisted `{{ENV_VAR}}` references the same way the delivery that
 * created the subscription resolved them — owner for personal variables, the
 * workspace billing account for workspace ones. Reading both slices as the owner
 * meant cleanup could see a narrower selection than execution did: a non-admin
 * owner without a credential grant for the referenced key left `{{VAR}}`
 * unresolved (`onMissing` defaults to `keep`), and the provider was then handed
 * the literal reference as its credential. Since the failure below is non-fatal
 * by default, that silently orphaned the subscription at the provider.
 *
 * By default, cleanup failure is logged but non-fatal for legacy best-effort callers.
 * Deployment outbox cleanup passes `throwOnError` so provider failures stay retryable.
 */
export async function cleanupExternalWebhook(
  webhook: Record<string, unknown>,
  workflow: Record<string, unknown>,
  requestId: string,
  options: { throwOnError?: boolean } = {}
): Promise<void> {
  const provider = webhook.provider as string
  const handler = getProviderHandler(provider)
  const previousSubscription = toRecord(toRecord(webhook.providerConfig).previousSubscription)

  if (!handler.deleteSubscription && typeof previousSubscription.provider !== 'string') {
    return
  }

  const secrets = new Map<string, string>()
  let resolvedProviderConfig: Record<string, unknown> = {}
  try {
    if (typeof workflow.userId !== 'string') {
      throw new Error('Cannot resolve webhook credentials without a workflow owner')
    }

    const workspaceId = typeof workflow.workspaceId === 'string' ? workflow.workspaceId : undefined
    const envVars = await resolveBackgroundWebhookEnv(workflow.userId, workspaceId)
    const resolvedWebhook = await resolveWebhookRecordProviderConfig(
      webhook,
      workflow.userId,
      workspaceId,
      { envVars, onResolved: (name, value) => secrets.set(name, value) }
    )
    resolvedProviderConfig = resolvedWebhook.providerConfig
    if (typeof previousSubscription.provider === 'string') {
      await cleanupExternalWebhook(
        {
          ...webhook,
          provider: previousSubscription.provider,
          providerConfig: previousSubscription.providerConfig,
        },
        workflow,
        requestId,
        options
      )
    }

    if (!handler.deleteSubscription) return

    /** Workspace archival precedes provider cleanup; routing still uses its canonical owner. */
    await withResourceOutboundScope(
      { workspaceId },
      () =>
        handler.deleteSubscription!({
          webhook: resolvedWebhook,
          workflow,
          requestId,
          strict: options.throwOnError,
        }),
      { includeArchived: true }
    )
  } catch (error) {
    const projected = projectProviderFailure(error, secrets, resolvedProviderConfig)
    logger.warn('Error cleaning up external webhook (non-fatal)', {
      requestId,
      provider,
      webhookId: webhook.id,
      error: projected.message,
    })
    if (options.throwOnError) {
      throw projected
    }
  }
}
