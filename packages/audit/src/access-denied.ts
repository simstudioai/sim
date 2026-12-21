import { AsyncLocalStorage } from 'node:async_hooks'
import { createLogger } from '@sim/logger'
import { clientNetwork, createClientIpResolver } from '@sim/security/ip'
import {
  ambientAuditContext,
  type AuditLogParams,
  type AuditRequestContext,
  insertDeferredAuditEntry,
} from './log'

const logger = createLogger('AuditAccessDenied')
const clientIpResolver = createClientIpResolver(process.env.AUTH_TRUSTED_PROXIES)

/** How long repeats of a refusal are counted before they are written as one row. */
const REPEAT_WINDOW_MS = 5 * 60_000

/** Distinct refusals tracked for one tenant, action, and actor; the rest share one row. */
const MAX_TRACKED_PER_ACTOR = 20

/** Distinct refusals tracked by the process, and so the most rows it starts in one window. */
const MAX_TRACKED = 1_000

/** Resource ids a merged row names. */
const MAX_SAMPLED_RESOURCES = 10

/**
 * Window timers start here, so a pending row neither keeps the request that opened it in memory
 * nor is written with that request's correlation id.
 */
const outsideRequest = AsyncLocalStorage.snapshot()

export interface AccessDeniedEntry {
  /**
   * What must match for two refusals to be the same one (the operation, the reason, the
   * credential), beyond the tenant, actor, action, client address, surface, and impersonating
   * operator. It never holds the resource: ids are sampled, so naming many does not split the row.
   */
  key: string
  /**
   * The row to write. An entry for a workspace-less tenant carries `metadata.organizationId`.
   * `request` is needed only where the caller never authenticated.
   */
  params: AuditLogParams
}

interface TrackedRefusal {
  scope: string
  params: AuditLogParams
  ambient: AuditRequestContext
  repeats: number
  firstRepeatAt: Date
  lastRepeatAt: Date
  resourceIds: Set<string>
}

const tracked = new Map<string, TrackedRefusal>()
const trackedPerScope = new Map<string, number>()

/**
 * Records a refused access. Fire-and-forget like `recordAudit`: it never throws and never delays
 * the refusal.
 *
 * The first occurrence is written at once. Its repeats are counted, and written as one row at the
 * end of each {@link REPEAT_WINDOW_MS} that saw any. Whoever is being refused decides how often and
 * with what, so both the entries held and the rows written are capped: past
 * {@link MAX_TRACKED_PER_ACTOR} distinct refusals, an actor's further ones share a single row.
 *
 * Counting is per process, and repeats still being counted when it exits are lost; the row of the
 * first occurrence is not.
 */
export function recordAccessDenied({ key, params }: AccessDeniedEntry): void {
  try {
    const ambient = refusalContext(params)
    const request = params.request ?? ambient.request
    const ip = request ? clientIpResolver.resolve(request.headers) : null
    const scope = JSON.stringify([
      params.workspaceId ?? null,
      params.metadata?.organizationId ?? null,
      params.actorId,
      params.action,
    ])
    const id = JSON.stringify([
      scope,
      params.actorName ?? null,
      ambient.surface ?? null,
      ambient.context?.impersonatedBy ?? null,
      key,
      ip && clientNetwork(ip),
    ])

    const existing = tracked.get(id)
    if (existing) {
      countRepeat(existing, params)
      return
    }
    if ((trackedPerScope.get(scope) ?? 0) < MAX_TRACKED_PER_ACTOR) {
      track(id, scope, params, ambient, ip)
      return
    }

    const sharedId = JSON.stringify([scope])
    const shared = tracked.get(sharedId)
    if (shared) countRepeat(shared, params)
    else track(sharedId, scope, sharedParams(params), { surface: ambient.surface }, null)
  } catch (error) {
    logger.error('Failed to record a refused access', { error, action: params.action })
  }
}

/** The request context of a refusal, without the session that would name an unnamed caller. */
function refusalContext(params: AuditLogParams): AuditRequestContext {
  const ambient = ambientAuditContext()
  if (params.actorId !== null || !ambient.context) return ambient
  return { ...ambient, context: { requestId: ambient.context.requestId } }
}

/** The row for refusals too varied to list, which keeps only what all of them have in common. */
function sharedParams(params: AuditLogParams): AuditLogParams {
  const organizationId = params.metadata?.organizationId
  return {
    workspaceId: params.workspaceId,
    actorId: params.actorId,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    description: 'Further refusals, too many different ones to list separately',
    metadata: organizationId === undefined ? {} : { organizationId },
  }
}

/** Writes the first occurrence and starts counting its repeats. */
function track(
  id: string,
  scope: string,
  params: AuditLogParams,
  ambient: AuditRequestContext,
  ip: string | null
): void {
  if (tracked.size >= MAX_TRACKED) {
    logger.warn('Too many distinct refusals to record', { action: params.action })
    return
  }
  const now = new Date()
  const { request, ...repeated } = params
  tracked.set(id, {
    scope,
    params: repeated,
    ambient: {
      surface: ambient.surface,
      ...(ip
        ? { request: { headers: { get: (name) => (name === 'x-forwarded-for' ? ip : null) } } }
        : {}),
      ...(ambient.context?.impersonatedBy
        ? { context: { impersonatedBy: ambient.context.impersonatedBy } }
        : {}),
    },
    repeats: 0,
    firstRepeatAt: now,
    lastRepeatAt: now,
    resourceIds: new Set(),
  })
  trackedPerScope.set(scope, (trackedPerScope.get(scope) ?? 0) + 1)
  closeWindowLater(id)
  write(params, ambient)
}

function countRepeat(refusal: TrackedRefusal, { resourceId }: AuditLogParams): void {
  refusal.lastRepeatAt = new Date()
  if (refusal.repeats === 0) refusal.firstRepeatAt = refusal.lastRepeatAt
  refusal.repeats += 1
  if (resourceId && refusal.resourceIds.size < MAX_SAMPLED_RESOURCES) {
    refusal.resourceIds.add(resourceId)
  }
}

function closeWindowLater(id: string): void {
  outsideRequest(() => setTimeout(() => closeWindow(id), REPEAT_WINDOW_MS).unref())
}

/** Writes the window's repeats and counts on, or stops tracking a refusal that did not repeat. */
function closeWindow(id: string): void {
  const refusal = tracked.get(id)
  if (!refusal) return
  if (refusal.repeats === 0) {
    tracked.delete(id)
    const remaining = (trackedPerScope.get(refusal.scope) ?? 0) - 1
    if (remaining > 0) trackedPerScope.set(refusal.scope, remaining)
    else trackedPerScope.delete(refusal.scope)
    return
  }
  write(repeatParams(refusal), refusal.ambient)
  refusal.repeats = 0
  refusal.resourceIds = new Set()
  closeWindowLater(id)
}

function repeatParams(refusal: TrackedRefusal): AuditLogParams {
  const { params, repeats, firstRepeatAt, lastRepeatAt } = refusal
  const resourceIds = [...refusal.resourceIds]
  const oneResource = resourceIds.every((resourceId) => resourceId === params.resourceId)
  return {
    ...params,
    ...(oneResource ? {} : { resourceId: undefined, resourceName: undefined }),
    description: `${params.description ?? 'Refused access'} (${repeats} more ${repeats === 1 ? 'time' : 'times'})`,
    metadata: {
      ...params.metadata,
      ...(oneResource ? {} : { resourceIds }),
      rollup: {
        entries: repeats,
        firstAt: firstRepeatAt.toISOString(),
        lastAt: lastRepeatAt.toISOString(),
      },
    },
  }
}

function write(params: AuditLogParams, ambient: AuditRequestContext): void {
  insertDeferredAuditEntry(params, ambient).catch((error) => {
    logger.error('Failed to record a refused access', { error, action: params.action })
  })
}
