import { createHmac } from 'node:crypto'
import { db } from '@sim/db'
import { webhook } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toError } from '@sim/utils/errors'
import { isRecordLike, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { generateRandomHex } from '@sim/utils/random'
import { eq } from 'drizzle-orm'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import {
  getCredentialAccessToken,
  getNotificationUrl,
  getProviderConfig,
} from '@/lib/webhooks/provider-subscription-utils'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import type {
  DeleteSubscriptionContext,
  EventMatchContext,
  FormatInputContext,
  FormatInputResult,
  SubscriptionContext,
  SubscriptionResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import {
  buildFallbackDeliveryFingerprint,
  createHmacVerifier,
} from '@/lib/webhooks/providers/utils'
import {
  AUTODESK_DERIVATIVE_WORKFLOW_ID_PATTERN,
  AUTODESK_REGION_LABELS,
  type AutodeskRegion,
  autodeskApiUrl,
  autodeskHeaders,
  ensureDataManagementProjectId,
  formatAutodeskError,
  isAutodeskRegion,
  resolveAutodeskRegion,
  toFormaProjectId,
} from '@/tools/autodesk/shared'

const logger = createLogger('WebhookProvider:Autodesk')

const SIGNATURE_PREFIX = 'sha1hash='
/** The Field Guide describes the hook `token` as alphanumeric, so the secret is hex (192 bits). */
const HOOK_SECRET_HEX_LENGTH = 48
const DATA_MANAGEMENT_PREFIX = 'b.'
const MAX_RESPONSE_BYTES = 1024 * 1024
/** Pages of an event's hook list read while looking for a hook by callback URL. */
const MAX_HOOK_LIST_PAGES = 10
const HOOK_ID_PATTERN = /^[A-Za-z0-9-]+$/
/** `externalId` is the hook's own path, `/systems/{system}/events/{event}/hooks/{hookId}`. */
const HOOK_PATH_PATTERN =
  /^\/systems\/([A-Za-z0-9._-]+)\/events\/([A-Za-z0-9._-]+)\/hooks\/([A-Za-z0-9-]+)$/

/**
 * Verifies `x-adsk-signature: sha1hash=<hex>`, the HMAC-SHA1 of the raw body keyed with the hook's
 * secret token.
 *
 * @see https://aps.autodesk.com/en/docs/webhooks/v1/tutorials/how-to-verify-payload-signature/
 */
function validateAutodeskSignature(secret: string, signature: string, rawBody: string): boolean {
  if (!secret || !signature) return false
  const expected = `${SIGNATURE_PREFIX}${createHmac('sha1', secret).update(rawBody, 'utf8').digest('hex')}`
  return safeCompare(expected, signature.trim().toLowerCase())
}

interface HookTarget {
  system: string
  event: string
  region: AutodeskRegion
  accessToken: string
}

function hooksPath(system: string, event: string): string {
  return `/webhooks/v1/systems/${encodeURIComponent(system)}/events/${encodeURIComponent(event)}/hooks`
}

function hookHeaders(target: HookTarget): Record<string, string> {
  return autodeskHeaders({
    accessToken: target.accessToken,
    region: target.region,
    contentType: 'application/json',
  })
}

async function readErrorBody(response: Response): Promise<unknown> {
  try {
    const text = await readResponseTextWithLimit(response, {
      maxBytes: MAX_RESPONSE_BYTES,
      label: 'Autodesk webhook error response',
    })
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  } catch {
    return null
  }
}

/**
 * Finds the hook of an event that delivers to `callbackUrl`. APS answers `204` with no body when
 * the event has no hooks, and pages with `links.next` carrying a `pageState` cursor.
 */
async function findHookIdByCallbackUrl(
  target: HookTarget,
  scope: Record<string, string>,
  callbackUrl: string
): Promise<string | null> {
  const scopeEntry = Object.entries(scope)[0]
  if (!scopeEntry) return null
  const [scopeName, scopeValue] = scopeEntry
  let pageState: string | null = null

  for (let page = 0; page < MAX_HOOK_LIST_PAGES; page++) {
    const query = new URLSearchParams({ scopeName, scopeValue })
    if (pageState) query.set('pageState', pageState)
    const response = await outboundFetch(
      autodeskApiUrl(`${hooksPath(target.system, target.event)}?${query.toString()}`),
      { method: 'GET', headers: hookHeaders(target) }
    )
    if (response.status === 204) return null
    if (!response.ok) {
      throw new Error(formatAutodeskError(response.status, await readErrorBody(response)))
    }

    const body = toRecord(
      JSON.parse(
        await readResponseTextWithLimit(response, {
          maxBytes: MAX_RESPONSE_BYTES,
          label: 'Autodesk webhook list response',
        })
      )
    )
    const match = toArray(body.data)
      .map(toRecord)
      .find((hook) => hook.callbackUrl === callbackUrl)
    const hookId = toStringOrNull(match?.hookId)
    if (hookId && HOOK_ID_PATTERN.test(hookId)) return hookId

    const next = toStringOrNull(toRecord(body.links).next)
    pageState = next
      ? new URL(next, 'https://developer.api.autodesk.com').searchParams.get('pageState')
      : null
    if (!pageState) return null
  }
  return null
}

/** Deletes a hook. A `404` means it is already gone (or never existed in that region). */
async function deleteHook(target: HookTarget, hookId: string): Promise<void> {
  const response = await outboundFetch(
    autodeskApiUrl(`${hooksPath(target.system, target.event)}/${encodeURIComponent(hookId)}`),
    { method: 'DELETE', headers: hookHeaders(target) }
  )
  if (!response.ok && response.status !== 404) {
    throw new Error(formatAutodeskError(response.status, await readErrorBody(response)))
  }
}

/** The hook ID from the create response's `Location` header, which ends in `/hooks/{hookId}`. */
function hookIdFromLocation(location: string | null): string | null {
  if (!location) return null
  const segment = new URL(location, 'https://developer.api.autodesk.com').pathname
    .split('/')
    .filter(Boolean)
    .pop()
  return segment && HOOK_ID_PATTERN.test(segment) ? segment : null
}

/**
 * The hook's callback URL. APS refuses a second hook with the same callback URL, scope, and event,
 * and a redeploy creates the new hook while the old one still serves the same path. Naming the
 * registration in the query keeps the two URLs distinct, so a `409` can only come from this
 * registration's own hook: its recorded one or a leftover. The trigger route resolves the webhook
 * by path alone.
 */
function getHookCallbackUrl(webhook: Record<string, unknown>): string {
  const url = new URL(getNotificationUrl(webhook))
  url.searchParams.set('registration', String(webhook.id))
  return url.toString()
}

/**
 * The replacement for a callback URL whose hook is this registration's recorded, still-serving
 * hook. APS refuses a second hook on the same callback URL, so the replacement is created under a
 * URL that names the hook it replaces, and the old hook stays until the replacement exists.
 */
function getReplacementCallbackUrl(callbackUrl: string, replacedHookId: string): string {
  const url = new URL(callbackUrl)
  url.searchParams.set('replaces', replacedHookId)
  return url.toString()
}

/**
 * The hook ID this registration's saved row records for the target's event, or `null` when the
 * row does not exist yet or records another event's hook. That hook may be serving deliveries, so
 * a conflict with it is never resolved by deleting it first.
 */
async function readRecordedHookId(webhookId: unknown, target: HookTarget): Promise<string | null> {
  if (typeof webhookId !== 'string' || !webhookId) return null
  const [row] = await db
    .select({ providerConfig: webhook.providerConfig })
    .from(webhook)
    .where(eq(webhook.id, webhookId))
    .limit(1)
  const externalId = toStringOrNull(toRecord(row?.providerConfig).externalId)
  const match = externalId ? HOOK_PATH_PATTERN.exec(externalId) : null
  if (!match) return null
  const [, system, event, hookId] = match
  return system === target.system && event === target.event ? hookId : null
}

/**
 * Whether the watched folder or project came from its picker. The hub and project pickers keep
 * their values when the field is switched to a typed URN or ID, so they describe the watched data
 * only while the picker is the active source.
 */
function isPickedInHub(
  scopeKey: 'folder' | 'workflow' | 'project',
  config: Record<string, unknown>
): boolean {
  const [active, picked] =
    scopeKey === 'folder'
      ? [config.triggerFolderUrn, config.triggerFolderSelector]
      : scopeKey === 'project'
        ? [config.triggerProjectId, config.triggerProjectSelector]
        : [null, null]
  const pickedValue = toStringOrNull(picked)?.trim()
  return Boolean(pickedValue) && pickedValue === toStringOrNull(active)?.trim()
}

/** The `scope` body of the create request, from the trigger's configured folder, workflow, or project. */
function buildHookScope(
  scopeKey: 'folder' | 'workflow' | 'project',
  config: Record<string, unknown>
): Record<string, string> {
  if (scopeKey === 'folder') {
    const folderUrn = toStringOrNull(config.triggerFolderUrn)?.trim()
    if (!folderUrn || !folderUrn.startsWith('urn:') || /\s/.test(folderUrn)) {
      throw new WebhookDeploymentConfigurationError(
        'Enter the URN of the Autodesk Docs folder to watch, e.g. urn:adsk.wipprod:fs.folder:co.abc123.'
      )
    }
    return { folder: folderUrn }
  }
  if (scopeKey === 'workflow') {
    const workflowId = toStringOrNull(config.triggerDerivativeWorkflowId)?.trim()
    if (!workflowId || !AUTODESK_DERIVATIVE_WORKFLOW_ID_PATTERN.test(workflowId)) {
      throw new WebhookDeploymentConfigurationError(
        'Enter a Model Derivative workflow ID of up to 36 letters, digits, or hyphens.'
      )
    }
    return { workflow: workflowId }
  }
  const projectId = toStringOrNull(config.triggerProjectId)?.trim() ?? ''
  if (projectId.startsWith('a.')) {
    throw new WebhookDeploymentConfigurationError(
      'Issue triggers need an Autodesk Construction Cloud project. Select a project in an ACC or BIM 360 hub.'
    )
  }
  try {
    return { project: toFormaProjectId(projectId) }
  } catch (error) {
    throw new WebhookDeploymentConfigurationError(toError(error).message)
  }
}

/** The region of a Data Management hub, from `data.attributes.region` of `GET /project/v1/hubs/{hubId}`. */
async function fetchHubRegion(hubId: string, accessToken: string): Promise<AutodeskRegion> {
  const response = await outboundFetch(
    autodeskApiUrl(`/project/v1/hubs/${encodeURIComponent(hubId)}`),
    { method: 'GET', headers: autodeskHeaders({ accessToken, regionHeader: false }) }
  )
  if (!response.ok) {
    const message = `Could not read the selected Autodesk hub to find its region: ${formatAutodeskError(response.status, await readErrorBody(response))}`
    const permanent = response.status >= 400 && response.status < 500 && response.status !== 429
    throw permanent ? new WebhookDeploymentConfigurationError(message) : new Error(message)
  }
  const body = toRecord(
    JSON.parse(
      await readResponseTextWithLimit(response, {
        maxBytes: MAX_RESPONSE_BYTES,
        label: 'Autodesk hub response',
      })
    )
  )
  const region = toStringOrNull(toRecord(toRecord(body.data).attributes).region)?.toUpperCase()
  if (!isAutodeskRegion(region)) {
    throw new WebhookDeploymentConfigurationError(
      "Autodesk did not report the selected hub's region. Choose the region where the data is stored."
    )
  }
  return region
}

/**
 * The region the hook is created in. A hook only fires in the region where the watched data is
 * stored, so a folder or project hook takes the selected hub's region, and an explicit region
 * that disagrees with the hub is rejected rather than creating a hook that never fires. When the
 * folder or project is typed as a URN or ID (it may sit in another hub), or for a Model Derivative
 * workflow, the explicit region is used.
 *
 * @see https://aps.autodesk.com/en/docs/webhooks/v1/developers_guide/regionalization/
 */
async function resolveHookRegion(
  scopeKey: 'folder' | 'workflow' | 'project',
  config: Record<string, unknown>,
  accessToken: string
): Promise<AutodeskRegion> {
  const configured = toStringOrNull(config.triggerRegion)?.trim() || null
  let explicit: AutodeskRegion | null = null
  try {
    explicit = configured ? resolveAutodeskRegion(configured) : null
  } catch (error) {
    throw new WebhookDeploymentConfigurationError(toError(error).message)
  }

  const hubId = isPickedInHub(scopeKey, config) ? toStringOrNull(config.triggerHub)?.trim() : null
  if (!hubId) {
    if (explicit) return explicit
    if (scopeKey === 'workflow') return resolveAutodeskRegion(null)
    throw new WebhookDeploymentConfigurationError(
      'Pick the watched data with the hub and project pickers, or choose the region where it is stored.'
    )
  }

  let dataManagementHubId: string
  try {
    dataManagementHubId = ensureDataManagementProjectId(hubId)
  } catch (error) {
    throw new WebhookDeploymentConfigurationError(toError(error).message)
  }
  const hubRegion = await fetchHubRegion(dataManagementHubId, accessToken)
  if (explicit && explicit !== hubRegion) {
    throw new WebhookDeploymentConfigurationError(
      `The selected hub is stored in ${AUTODESK_REGION_LABELS[hubRegion]} (${hubRegion}), but Region is set to ${explicit}. Set Region to Use hub region, or to ${hubRegion}.`
    )
  }
  return hubRegion
}

/**
 * The `hubId` and `projectId` hints for a Data Management hook, in `b.` form. APS asks for them
 * when the calling user belongs to many projects. They are sent only when the folder came from the
 * picker (a typed URN may sit in another hub or project), and only BIM 360/ACC (`b.`) hubs take them.
 *
 * @see https://aps.autodesk.com/en/docs/webhooks/v1/reference/http/webhooks/systems-system-events-event-hooks-POST/
 */
function dataManagementHints(config: Record<string, unknown>): Record<string, string> {
  if (!isPickedInHub('folder', config)) return {}
  const hubId = toStringOrNull(config.triggerHub)?.trim()
  const projectId = toStringOrNull(config.triggerProject)?.trim()
  if (!hubId || !projectId) return {}
  try {
    const hints = {
      hubId: ensureDataManagementProjectId(hubId),
      projectId: ensureDataManagementProjectId(projectId),
    }
    return hints.hubId.startsWith(DATA_MANAGEMENT_PREFIX) &&
      hints.projectId.startsWith(DATA_MANAGEMENT_PREFIX)
      ? hints
      : {}
  } catch {
    return {}
  }
}

/** A user-facing message for a rejected create. 4xx other than 429 cannot succeed on retry. */
function createFailure(
  status: number,
  body: unknown,
  scopeKey: 'folder' | 'workflow' | 'project'
): Error {
  let message = formatAutodeskError(status, body)
  if (status === 401) {
    message = 'Autodesk rejected the connection. Reconnect the Autodesk account and deploy again.'
  } else if (status === 409) {
    message =
      'An Autodesk webhook for this URL and scope already exists and belongs to another Autodesk user. Delete it, or deploy with the account that created it.'
  } else if (status === 403 && scopeKey === 'project') {
    message = `${message}. Creating issue webhooks needs a user who is a Project Admin of the project.`
  }
  const permanent = status >= 400 && status < 500 && status !== 429
  return permanent ? new WebhookDeploymentConfigurationError(message) : new Error(message)
}

function parseModificationFlags(value: unknown): unknown {
  if (isRecordLike(value)) return value
  if (typeof value !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(value)
    return toRecordOrNull(parsed)
  } catch {
    return null
  }
}

/** Every Data Management field Sim maps, read from its key in the event payload. */
function readDataManagementField(field: string, payload: Record<string, unknown>): unknown {
  switch (field) {
    case 'sizeInBytes':
      return toNumberOrNull(payload.sizeInBytes)
    case 'hidden':
    case 'indexable':
      return toBooleanOrNull(payload[field])
    case 'userId':
      return toStringOrNull(toRecord(payload.user_info).id)
    case 'ancestors':
      return Array.isArray(payload.ancestors) ? payload.ancestors : null
    case 'contentUrl':
      return toStringOrNull(payload.contentURL)
    case 'modificationFlags':
      return parseModificationFlags(payload.modification_flags)
    case 'context':
      return toRecordOrNull(payload.context)
    default:
      return toStringOrNull(payload[field])
  }
}

function toStringArrayOrNull(value: unknown): string[] | null {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : null
}

export const autodeskHandler: WebhookProviderHandler = {
  verifyAuth: createHmacVerifier({
    configKey: 'webhookSecret',
    headerName: 'x-adsk-signature',
    validateFn: validateAutodeskSignature,
    providerLabel: 'Autodesk',
    requireSecret: true,
  }),

  async matchEvent({ body, requestId, providerConfig }: EventMatchContext) {
    const { getAutodeskTriggerEvent } = await import('@/triggers/autodesk/utils')
    const expected = getAutodeskTriggerEvent(toStringOrNull(providerConfig.triggerId) ?? '')
    if (!expected) return false
    const received = toStringOrNull(toRecord(toRecord(body).hook).event)
    if (received && received !== expected.event) {
      logger.debug('Autodesk event does not match the trigger, skipping', {
        requestId,
        expected: expected.event,
        received,
      })
      return false
    }
    return true
  },

  /**
   * APS delivers at least once and retries a failed delivery for 48 hours. `x-adsk-delivery-id`
   * is documented only for tracing, not as stable across retries, so the key is built from the
   * event itself: the hook, event, resource URN, and a fingerprint of the event payload. The hook
   * envelope is left out because its status and dates can change between retries.
   */
  extractIdempotencyId(body: unknown): string | null {
    const envelope = toRecord(body)
    const hook = toRecord(envelope.hook)
    const hookId = toStringOrNull(hook.hookId)
    const event = toStringOrNull(hook.event)
    if (!hookId || !event || !isRecordLike(envelope.payload)) return null
    const resourceUrn = toStringOrNull(envelope.resourceUrn) ?? ''
    return `autodesk:${hookId}:${event}:${resourceUrn}:${buildFallbackDeliveryFingerprint(envelope.payload)}`
  },

  async formatInput({ body, webhook }: FormatInputContext): Promise<FormatInputResult> {
    const { AUTODESK_DM_EVENT_FIELDS } = await import('@/triggers/autodesk/utils')
    const envelope = toRecord(body)
    const hook = toRecord(envelope.hook)
    const payload = toRecord(envelope.payload)
    const triggerId = toStringOrNull(toRecord(webhook.providerConfig).triggerId) ?? ''

    const base = {
      event: toStringOrNull(hook.event),
      hookId: toStringOrNull(hook.hookId),
      resourceUrn: toStringOrNull(envelope.resourceUrn),
    }

    if (Object.hasOwn(AUTODESK_DM_EVENT_FIELDS, triggerId)) {
      const fields = AUTODESK_DM_EVENT_FIELDS[triggerId as keyof typeof AUTODESK_DM_EVENT_FIELDS]
      const mapped: Record<string, unknown> = {}
      for (const field of fields) mapped[field] = readDataManagementField(field, payload)
      return { input: { ...base, ...mapped, payload } }
    }

    if (
      triggerId === 'autodesk_model_derivative_translation_finished' ||
      triggerId === 'autodesk_model_derivative_translation_updated'
    ) {
      const result = toRecord(payload.Payload)
      const translation = {
        ...base,
        workflowId: toStringOrNull(toRecord(hook.scope).workflow) ?? toStringOrNull(hook.tenant),
        urn: toStringOrNull(payload.URN),
        status: toStringOrNull(result.status),
        eventType: toStringOrNull(payload.EventType),
        timestamp: toNumberOrNull(payload.TimeStamp),
      }
      if (triggerId === 'autodesk_model_derivative_translation_updated') {
        return {
          input: {
            ...translation,
            progress: toStringOrNull(toRecord(result.bubble).progress),
            payload,
          },
        }
      }
      return { input: { ...translation, payload } }
    }

    const issue = {
      issueId: toStringOrNull(payload.id),
      projectId: toStringOrNull(payload.projectId),
      status: toStringOrNull(payload.status),
      issueTypeId: toStringOrNull(payload.issueTypeId),
      issueSubtypeId: toStringOrNull(payload.issueSubtypeId),
      assignedTo: toStringOrNull(payload.assignedTo),
      assignedToType: toStringOrNull(payload.assignedToType),
      dueDate: toStringOrNull(payload.dueDate),
      updatedAt: toStringOrNull(payload.updatedAt),
      watchers: toStringArrayOrNull(payload.watchers),
    }
    if (triggerId === 'autodesk_forma_issue_updated') {
      return {
        input: {
          ...base,
          ...issue,
          changedAttributes: toStringArrayOrNull(payload.changedAttributes),
          payload,
        },
      }
    }
    return { input: { ...base, ...issue, payload } }
  },

  /**
   * Creates the APS hook with a random per-hook `token`, so deliveries carry
   * `x-adsk-signature`. The app- or user-wide `/tokens` secret is never touched: it would change
   * the secret of every other hook the same app or user owns.
   */
  async createSubscription(ctx: SubscriptionContext): Promise<SubscriptionResult | undefined> {
    const config = getProviderConfig(ctx.webhook)
    const { getAutodeskTriggerEvent } = await import('@/triggers/autodesk/utils')
    const triggerId = toStringOrNull(config.triggerId) ?? ''
    const triggerEvent = getAutodeskTriggerEvent(triggerId)
    if (!triggerEvent) {
      throw new WebhookDeploymentConfigurationError(`Unknown Autodesk trigger: ${triggerId}`)
    }

    const credentialId = toStringOrNull(config.credentialId)
    if (!credentialId) {
      throw new WebhookDeploymentConfigurationError(
        'Select the Autodesk account Sim should create the webhook with.'
      )
    }

    const scope = buildHookScope(triggerEvent.scope, config)
    const accessToken = await getCredentialAccessToken(credentialId, ctx.requestId)
    if (!accessToken) {
      throw new WebhookDeploymentConfigurationError(
        'Could not get an Autodesk access token. Reconnect the Autodesk account and deploy again.'
      )
    }
    const region = await resolveHookRegion(triggerEvent.scope, config, accessToken)

    const target: HookTarget = {
      system: triggerEvent.system,
      event: triggerEvent.event,
      region,
      accessToken,
    }
    const webhookSecret = generateRandomHex(HOOK_SECRET_HEX_LENGTH)
    const hints = triggerEvent.system === 'data' ? dataManagementHints(config) : {}
    const createHook = (hookCallbackUrl: string) =>
      outboundFetch(autodeskApiUrl(hooksPath(target.system, target.event)), {
        method: 'POST',
        headers: hookHeaders(target),
        body: JSON.stringify({
          callbackUrl: hookCallbackUrl,
          scope,
          ...hints,
          token: webhookSecret,
          autoReactivateHook: true,
        }),
      })

    /**
     * Creates the hook at `hookCallbackUrl`. A `409` means a hook with this callback URL, scope,
     * and event already exists, and only this registration uses the URL. A leftover from an
     * earlier attempt holds a secret Sim no longer has, so it is deleted and the create retried.
     * The hook the saved row records may still be serving, so it is returned untouched instead;
     * its owner deletes it once the replacement is saved. The body is read first so a failed
     * lookup leaves nothing open.
     */
    const createReplacingLeftover = async (
      hookCallbackUrl: string
    ): Promise<{ response: Response } | { recordedHookId: string }> => {
      const response = await createHook(hookCallbackUrl)
      if (response.status !== 409) return { response }
      const conflictBody = await readErrorBody(response)
      const conflictingHookId = await findHookIdByCallbackUrl(target, scope, hookCallbackUrl)
      if (!conflictingHookId) throw createFailure(409, conflictBody, triggerEvent.scope)
      if (conflictingHookId === (await readRecordedHookId(ctx.webhook.id, target))) {
        return { recordedHookId: conflictingHookId }
      }
      logger.info('Replacing a leftover Autodesk webhook for the same callback URL', {
        requestId: ctx.requestId,
        webhookId: ctx.webhook.id,
        hookId: conflictingHookId,
      })
      await deleteHook(target, conflictingHookId)
      return { response: await createHook(hookCallbackUrl) }
    }

    let callbackUrl = getHookCallbackUrl(ctx.webhook)
    let attempt = await createReplacingLeftover(callbackUrl)
    if ('recordedHookId' in attempt) {
      callbackUrl = getReplacementCallbackUrl(callbackUrl, attempt.recordedHookId)
      attempt = await createReplacingLeftover(callbackUrl)
    }
    if ('recordedHookId' in attempt) {
      throw new Error('Autodesk refused the replacement webhook for the recorded one')
    }
    const { response } = attempt

    if (!response.ok) {
      throw createFailure(response.status, await readErrorBody(response), triggerEvent.scope)
    }

    const hookId =
      hookIdFromLocation(response.headers.get('location')) ??
      (await findHookIdByCallbackUrl(target, scope, callbackUrl))
    if (!hookId) {
      logger.error('Autodesk created a webhook Sim cannot manage: no ID returned or listed', {
        requestId: ctx.requestId,
        webhookId: ctx.webhook.id,
        system: target.system,
        event: target.event,
        scope,
        region,
      })
      throw new WebhookDeploymentConfigurationError(
        `Autodesk created the ${target.event} webhook but returned no ID, and it is not in this account's webhook list, so Sim cannot manage or delete it. Delete it in Autodesk (it delivers to this workflow's webhook URL), then deploy again.`
      )
    }

    logger.info('Created Autodesk webhook', {
      requestId: ctx.requestId,
      webhookId: ctx.webhook.id,
      hookId,
      event: target.event,
      region,
    })

    return {
      providerConfigUpdates: {
        externalId: `/systems/${target.system}/events/${target.event}/hooks/${hookId}`,
        webhookSecret,
        hookRegion: region,
      },
    }
  },

  /**
   * Deletes the APS hook. A hook can only be found in the region it was created in, which
   * `createSubscription` saved as `hookRegion` (the hub's region when `triggerRegion` is blank);
   * the system and event come from `externalId`.
   */
  async deleteSubscription(ctx: DeleteSubscriptionContext): Promise<void> {
    const config = getProviderConfig(ctx.webhook)
    const hookPath = toStringOrNull(config.externalId)
    const credentialId = toStringOrNull(config.credentialId)
    const match = hookPath ? HOOK_PATH_PATTERN.exec(hookPath) : null

    if (!match || !credentialId) {
      logger.warn('Missing Autodesk webhook ID or credential, skipping deletion', {
        requestId: ctx.requestId,
        webhookId: ctx.webhook.id,
      })
      if (ctx.strict) throw new Error('Missing Autodesk webhook deletion details')
      return
    }
    const [, system, event, hookId] = match

    try {
      const region = resolveAutodeskRegion(
        toStringOrNull(config.hookRegion) ?? toStringOrNull(config.triggerRegion)
      )
      const accessToken = await getCredentialAccessToken(credentialId, ctx.requestId)
      if (!accessToken) throw new Error('Could not get an Autodesk access token')
      await deleteHook({ system, event, region, accessToken }, hookId)
      logger.info('Deleted Autodesk webhook', {
        requestId: ctx.requestId,
        webhookId: ctx.webhook.id,
        hookId,
      })
    } catch (error) {
      logger.warn('Failed to delete Autodesk webhook', {
        requestId: ctx.requestId,
        webhookId: ctx.webhook.id,
        hookId,
        error: toError(error).message,
      })
      if (ctx.strict) throw error
    }
  },
}
