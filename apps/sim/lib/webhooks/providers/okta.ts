import { db } from '@sim/db'
import { webhook } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { generateRandomHex } from '@sim/utils/random'
import { compareStrings, truncate } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { validateOktaDomain } from '@/lib/core/security/input-validation'
import {
  isPayloadSizeLimitError,
  readResponseTextWithLimit,
  tryParseJson,
} from '@/lib/core/utils/stream-limits'
import { OKTA_SERVICE_ACCOUNT_PROVIDER_ID } from '@/lib/credentials/token-service-accounts/descriptors'
import {
  getNotificationUrl,
  getProviderConfig,
  getServiceAccountCredential,
} from '@/lib/webhooks/provider-subscription-utils'
import {
  SubscriptionActivationRefusedError,
  WebhookDeploymentConfigurationError,
} from '@/lib/webhooks/providers/errors'
import type {
  AuthContext,
  DeleteSubscriptionContext,
  EventMatchContext,
  FormatInputContext,
  FormatInputResult,
  SubscriptionContext,
  SubscriptionResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import { verifyTokenAuth } from '@/lib/webhooks/providers/utils'
import { oktaHeaders } from '@/tools/okta/utils'
import { getOktaTriggerEventTypes } from '@/triggers/okta/utils'

const logger = createLogger('WebhookProvider:Okta')

const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 1024 * 1024
/** Okta returns every event hook in the org in one unpaginated array, inactive ones included. */
const MAX_HOOK_LIST_BYTES = 4 * 1024 * 1024
/** Okta's documented ceiling on active, verified event hooks per org. */
const MAX_ACTIVE_EVENT_HOOKS = 25
const VERIFICATION_HEADER = 'x-okta-verification-challenge'

interface OktaConnection {
  apiToken: string
  domain: string
}

interface OktaResult {
  ok: boolean
  status: number
  data: unknown
  errorSummary: string | null
}

async function getOktaConnection(config: Record<string, unknown>): Promise<OktaConnection | null> {
  const credentialId = toStringOrNull(config.credentialId)
  if (!credentialId) return null
  const credential = await getServiceAccountCredential(
    credentialId,
    OKTA_SERVICE_ACCOUNT_PROVIDER_ID
  )
  if (!credential?.accessToken || !credential.domain) return null
  return { apiToken: credential.accessToken, domain: validateOktaDomain(credential.domain) }
}

async function callOkta(
  connection: OktaConnection,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
  maxBytes = MAX_RESPONSE_BYTES
): Promise<OktaResult> {
  const response = await outboundFetch(`https://${connection.domain}${path}`, {
    method,
    headers: oktaHeaders(connection.apiToken),
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes,
    label: 'Okta event hook response',
  })
  const data = tryParseJson(text, null)
  const error = toRecord(data)
  const causes = toArray(error.errorCauses)
    .map((cause) => toStringOrNull(toRecord(cause).errorSummary))
    .filter((summary): summary is string => Boolean(summary))
  const summary = [toStringOrNull(error.errorSummary), ...causes].filter(Boolean).join(': ')
  return {
    ok: response.ok,
    status: response.status,
    data,
    errorSummary: summary || null,
  }
}

function describeFailure(action: string, result: OktaResult): string {
  if (result.status === 401) {
    return 'Okta rejected the API token. Check that the saved Okta credential is still active.'
  }
  if (result.status === 403) {
    return 'This Okta API token cannot manage event hooks. Use a token created by an admin who can, such as a Super Administrator.'
  }
  const detail = result.errorSummary ? `: ${truncate(result.errorSummary, 300)}` : ''
  return `Okta event hook ${action} failed (HTTP ${result.status})${detail}`
}

/** For registration: an answer a retry cannot fix fails the deploy instead of being retried. */
function registrationError(action: string, result: OktaResult): Error {
  const message = describeFailure(action, result)
  return result.status === 429 || result.status >= 500
    ? new Error(message)
    : new WebhookDeploymentConfigurationError(message)
}

function eventHookPath(hookId: string, suffix = ''): string {
  return `/api/v1/eventHooks/${encodeURIComponent(hookId)}${suffix}`
}

/**
 * A redeploy creates the new hook while the old one still serves the same path. Naming the
 * registration in the query keeps the two URIs distinct, so a hook whose ID was never stored can
 * be found without matching the live one.
 */
function getEventHookUri(webhookRow: Record<string, unknown>): string {
  const url = new URL(getNotificationUrl(webhookRow))
  url.searchParams.set('registration', String(webhookRow.id))
  return url.toString()
}

async function listEventHooks(connection: OktaConnection): Promise<Record<string, unknown>[]> {
  let result: OktaResult
  try {
    result = await callOkta(connection, 'GET', '/api/v1/eventHooks', undefined, MAX_HOOK_LIST_BYTES)
  } catch (error) {
    if (!isPayloadSizeLimitError(error)) throw error
    throw new WebhookDeploymentConfigurationError(
      'This Okta org has more event hooks than Sim can read. Delete unused hooks under Workflow > Event Hooks in the Okta Admin Console, then deploy again.'
    )
  }
  if (!result.ok) throw registrationError('lookup', result)
  return toArray(result.data).map(toRecord)
}

function readHookUri(hook: Record<string, unknown>): string | null {
  return toStringOrNull(toRecord(toRecord(hook.channel).config).uri)
}

/**
 * Counts the hooks that will hold one of Okta's slots once this registration is live. Sim's own
 * unverified hooks count, because Sim verifies them right after cutover. This path's previous hook
 * does not: if it still fills the last slot when the new one is verified, that attempt fails, the
 * deploy then deletes the previous hook, and the verification is retried.
 */
function countOtherHooks(hooks: Record<string, unknown>[], ownUrl: URL): number {
  return hooks.filter((hook) => {
    if (hook.status !== 'ACTIVE') return false
    const url = URL.parse(readHookUri(hook) ?? '')
    if (url?.origin !== ownUrl.origin) return hook.verificationStatus === 'VERIFIED'
    return url.pathname !== ownUrl.pathname
  }).length
}

async function findEventHookId(connection: OktaConnection, uri: string): Promise<string | null> {
  const hooks = await listEventHooks(connection)
  return toStringOrNull(hooks.find((hook) => readHookUri(hook) === uri)?.id)
}

/** Okta deletes only inactive hooks; a hook that is already gone counts as removed. */
async function removeEventHook(connection: OktaConnection, hookId: string): Promise<void> {
  const deactivated = await callOkta(
    connection,
    'POST',
    eventHookPath(hookId, '/lifecycle/deactivate')
  )
  if (deactivated.status === 404) return
  if (!deactivated.ok) throw new Error(describeFailure('deactivation', deactivated))
  const deleted = await callOkta(connection, 'DELETE', eventHookPath(hookId))
  if (!deleted.ok && deleted.status !== 404) throw new Error(describeFailure('deletion', deleted))
}

function readEvents(body: unknown): Record<string, unknown>[] {
  return toArray(toRecord(toRecord(body).data).events).map(toRecord)
}

function readEventType(event: Record<string, unknown>): string {
  return toStringOrNull(event.eventType) ?? ''
}

function getTriggerEventTypes(providerConfig: Record<string, unknown>) {
  return getOktaTriggerEventTypes(toStringOrNull(providerConfig.triggerId) ?? '')
}

/**
 * The delivered events this webhook's trigger subscribed to, earliest first. Okta does not order
 * the events in a delivery and says to order them by `published` instead.
 */
function getMatchingEvents(body: unknown, providerConfig: Record<string, unknown>) {
  const eventTypes = getTriggerEventTypes(providerConfig)
  if (!eventTypes) return []
  return readEvents(body)
    .filter((event) => eventTypes.has(readEventType(event)))
    .sort((left, right) =>
      compareStrings(toStringOrNull(left.published) ?? '', toStringOrNull(right.published) ?? '')
    )
}

function findTarget(event: Record<string, unknown>, type: string): Record<string, unknown> {
  return toRecord(
    toArray(event.target)
      .map(toRecord)
      .find((target) => target.type === type)
  )
}

/**
 * The user an event is about. An automatic lock carries no target: the user whose failed
 * sign-ins locked the account is the actor. Only that event falls back to the actor, since on
 * admin actions the actor is the admin.
 */
function findAffectedUser(event: Record<string, unknown>): Record<string, unknown> {
  const target = findTarget(event, 'User')
  if (toStringOrNull(target.id) || event.eventType !== 'user.account.lock') return target
  const actor = toRecord(event.actor)
  return actor.type === 'User' ? actor : target
}

export const oktaHandler: WebhookProviderHandler = {
  challengeMethods: ['GET'],

  /**
   * Okta proves endpoint ownership with one GET carrying `x-okta-verification-challenge`, and
   * expects the value back as `{ "verification": value }`. It is answered only on a path that
   * holds an Okta webhook, so the header cannot draw an answer from another provider's path.
   */
  async handleChallenge(_body: unknown, request: NextRequest, requestId: string, path: string) {
    const challenge = request.headers.get(VERIFICATION_HEADER)
    if (!challenge) return null
    const [row] = await db
      .select({ id: webhook.id })
      .from(webhook)
      .where(and(eq(webhook.provider, 'okta'), eq(webhook.path, path), eq(webhook.isActive, true)))
      .limit(1)
    if (!row) return null
    logger.info('Answered Okta event hook verification', { requestId, webhookId: row.id })
    return NextResponse.json({ verification: challenge })
  },

  /** Okta sends the secret it was registered with, verbatim, in `Authorization`. */
  verifyAuth({ request, requestId, providerConfig }: AuthContext): NextResponse | null {
    const secret = toStringOrNull(providerConfig.webhookSecret)
    if (secret && verifyTokenAuth(request, secret, 'authorization')) return null
    logger.warn('Okta event hook authorization failed', {
      requestId,
      hasSecret: Boolean(secret),
      hasAuthorization: request.headers.has('authorization'),
    })
    return new NextResponse('Unauthorized - Invalid Okta event hook secret', { status: 401 })
  },

  matchEvent({ body, providerConfig }: EventMatchContext): boolean {
    const eventTypes = getTriggerEventTypes(providerConfig)
    return Boolean(
      eventTypes && readEvents(body).some((event) => eventTypes.has(readEventType(event)))
    )
  },

  /** Okta's `eventId` names the delivery and stays the same when Okta retries it. */
  extractIdempotencyId(body: unknown): string | null {
    const eventId = toStringOrNull(toRecord(body).eventId)
    return eventId ? `okta:${eventId}` : null
  },

  async formatInput({ body, webhook: webhookRow }: FormatInputContext): Promise<FormatInputResult> {
    const payload = toRecord(body)
    const events = getMatchingEvents(body, getProviderConfig(webhookRow))
    const first = events[0] ?? {}
    const actor = toRecord(first.actor)
    const user = findAffectedUser(first)
    const group = findTarget(first, 'UserGroup')
    const app = findTarget(first, 'AppInstance')
    return {
      input: {
        eventId: toStringOrNull(payload.eventId),
        eventTime: toStringOrNull(payload.eventTime),
        eventType: toStringOrNull(first.eventType),
        uuid: toStringOrNull(first.uuid),
        published: toStringOrNull(first.published),
        displayMessage: toStringOrNull(first.displayMessage),
        outcome: toStringOrNull(toRecord(first.outcome).result),
        actor: {
          id: toStringOrNull(actor.id),
          alternateId: toStringOrNull(actor.alternateId),
          displayName: toStringOrNull(actor.displayName),
        },
        user: {
          id: toStringOrNull(user.id),
          alternateId: toStringOrNull(user.alternateId),
          displayName: toStringOrNull(user.displayName),
        },
        group: {
          id: toStringOrNull(group.id),
          displayName: toStringOrNull(group.displayName),
        },
        app: {
          id: toStringOrNull(app.id),
          displayName: toStringOrNull(app.displayName),
        },
        eventCount: events.length,
        events,
      },
    }
  },

  async createSubscription({
    webhook: webhookRow,
    requestId,
  }: SubscriptionContext): Promise<SubscriptionResult> {
    const config = getProviderConfig(webhookRow)
    const triggerId = toStringOrNull(config.triggerId) ?? ''
    const eventTypes = getOktaTriggerEventTypes(triggerId)
    if (!eventTypes) {
      throw new WebhookDeploymentConfigurationError(`Unknown Okta trigger: ${triggerId}`)
    }
    const connection = await getOktaConnection(config)
    if (!connection) {
      throw new WebhookDeploymentConfigurationError(
        'Select a saved Okta API token in the trigger configuration and deploy again.'
      )
    }

    const activeCount = countOtherHooks(
      await listEventHooks(connection),
      new URL(getNotificationUrl(webhookRow))
    )
    if (activeCount >= MAX_ACTIVE_EVENT_HOOKS) {
      throw new WebhookDeploymentConfigurationError(
        `Okta allows at most ${MAX_ACTIVE_EVENT_HOOKS} active event hooks per org, and this org has ${activeCount}. Deactivate one under Workflow > Event Hooks in the Okta Admin Console, or use the All User, Group, and App Events trigger to cover several events with one hook, then deploy again.`
      )
    }

    const webhookSecret = generateRandomHex(32)
    const created = await callOkta(connection, 'POST', '/api/v1/eventHooks', {
      name: `Sim ${truncate(String(webhookRow.id), 40)}`,
      description: 'Created by Sim for a workflow trigger. Sim deletes it on undeploy.',
      events: { type: 'EVENT_TYPE', items: [...eventTypes] },
      channel: {
        type: 'HTTP',
        version: '1.0.0',
        config: {
          uri: getEventHookUri(webhookRow),
          authScheme: { type: 'HEADER', key: 'Authorization', value: webhookSecret },
        },
      },
    })
    if (!created.ok) throw registrationError('creation', created)

    const externalId = toStringOrNull(toRecord(created.data).id)
    if (!externalId) throw new Error('Okta created the event hook but returned no ID')
    logger.info('Created Okta event hook', { requestId, externalId, triggerId })
    return {
      providerConfigUpdates: { externalId, webhookSecret, subscriptionActivationPending: true },
    }
  },

  /**
   * Okta delivers nothing until the hook is verified, and verifying makes Okta call the endpoint
   * at once, so it waits until the webhook row is live and can answer.
   */
  async activateSubscription({ webhook: webhookRow, requestId }: SubscriptionContext) {
    const config = getProviderConfig(webhookRow)
    const externalId = toStringOrNull(config.externalId)
    const connection = await getOktaConnection(config)
    if (!externalId || !connection) {
      throw new WebhookDeploymentConfigurationError(
        'The Okta event hook ID and API token are required to verify it.'
      )
    }
    const verified = await callOkta(
      connection,
      'POST',
      eventHookPath(externalId, '/lifecycle/verify')
    )
    if (!verified.ok) {
      throw new SubscriptionActivationRefusedError(
        describeFailure('verification', verified),
        verified.status
      )
    }
    logger.info('Verified Okta event hook', { requestId, externalId })
  },

  async deleteSubscription({
    webhook: webhookRow,
    requestId,
    strict,
  }: DeleteSubscriptionContext): Promise<void> {
    const config = getProviderConfig(webhookRow)
    try {
      const connection = await getOktaConnection(config)
      if (!connection) throw new Error('Missing Okta API token for event hook deletion')
      const hookId =
        toStringOrNull(config.externalId) ??
        (await findEventHookId(connection, getEventHookUri(webhookRow)))
      if (!hookId) return
      await removeEventHook(connection, hookId)
      logger.info('Removed Okta event hook', { requestId, hookId })
    } catch (error) {
      if (strict) throw error
      logger.warn('Okta event hook deletion failed', error, { requestId })
    }
  },
}
