import { AsyncLocalStorage } from 'node:async_hooks'
import { runOutsideTransactionContext } from '@sim/db'
import { createLogger } from '@sim/logger'
import { clientNetwork, createClientIpResolver } from '@sim/security/ip'
import {
  auditContextFor,
  type AuditLogParams,
  type AuditRequestContext,
  insertDeferredAuditEntry,
} from './log'

const logger = createLogger('AuditAccessDenied')
const clientIpResolver = createClientIpResolver(process.env.AUTH_TRUSTED_PROXIES)

/** How long repeats are counted before they are written as one row. */
const REPEAT_WINDOW_MS = 5 * 60_000

/** Distinct entries tracked for one tenant, action, resource type, and actor; the rest share one row. */
const MAX_TRACKED_PER_ACTOR = 20

/** Distinct entries tracked by the process, and so the most rows it starts in one window. */
const MAX_TRACKED = 1_000

/** Resource ids a merged row names. */
const MAX_SAMPLED_RESOURCES = 10

/**
 * Window timers start here, so a pending row neither keeps the request that opened it in memory
 * nor is written with that request's correlation id.
 */
const outsideRequest = AsyncLocalStorage.snapshot()

interface AccessEntry {
  /**
   * What must match for two entries to be the same one (the operation, the reason, the
   * credential), beyond the tenant, actor, action, client address, surface, and impersonating
   * operator. It never holds the resource: ids are sampled, so naming many does not split the row.
   */
  key: string
  /**
   * The row to write. An entry for a workspace-less tenant carries `metadata.organizationId`.
   * `request` is needed only where the caller never authenticated.
   */
  params: AuditLogParams
  /** Metadata true of this occurrence alone (its run), so left off the row that counts repeats. */
  occurrenceMetadata?: Record<string, unknown>
}

interface TrackedEntry {
  scope: string
  params: AuditLogParams
  ambient: AuditRequestContext
  repeats: number
  firstRepeatAt: Date
  lastRepeatAt: Date
  resourceIds: Set<string>
}

const tracked = new Map<string, TrackedEntry>()
const trackedPerScope = new Map<string, number>()

/** Records a refused access, merging repeats ({@link recordMerged}). */
export function recordAccessDenied(entry: AccessEntry): void {
  recordMerged(entry, 'Further refusals, too many different ones to list separately')
}

/**
 * Records that someone exempt from a restriction was let past it, merging repeats
 * ({@link recordMerged}).
 */
export function recordExemptedAccess(entry: AccessEntry): void {
  recordMerged(entry, 'Further exempted access, too many different restrictions to list separately')
}

/**
 * Records an access decision. Fire-and-forget like `recordAudit`: it never throws and never delays
 * the caller.
 *
 * The first occurrence is written at once. Its repeats are counted, and written as one row at the
 * end of each {@link REPEAT_WINDOW_MS} that saw any. The caller decides how often and with
 * what, so both the entries held and the rows written are capped: past
 * {@link MAX_TRACKED_PER_ACTOR} distinct entries, an actor's further ones share a single row
 * described by `overflowDescription`.
 *
 * Counting is per process, and repeats still being counted when it exits are lost; the row of the
 * first occurrence is not.
 */
function recordMerged(
  { key, params, occurrenceMetadata }: AccessEntry,
  overflowDescription: string
): void {
  try {
    const ambient = auditContextFor(params)
    const request = params.request ?? ambient.request
    const ip = request ? clientIpResolver.resolve(request.headers) : null
    const scope = JSON.stringify([
      params.workspaceId ?? null,
      params.metadata?.organizationId ?? null,
      params.actorId,
      params.action,
      params.resourceType,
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
      track(id, scope, params, ambient, ip, occurrenceMetadata)
      return
    }

    const sharedId = JSON.stringify([scope])
    const shared = tracked.get(sharedId)
    if (shared) countRepeat(shared, params)
    else
      track(
        sharedId,
        scope,
        sharedParams(params, overflowDescription),
        { surface: ambient.surface },
        null
      )
  } catch (error) {
    logger.error('Failed to record an access entry', { error, action: params.action })
  }
}

/** The row for entries too varied to list: what all of them share, and the resource of the first. */
function sharedParams(params: AuditLogParams, description: string): AuditLogParams {
  const organizationId = params.metadata?.organizationId
  return {
    workspaceId: params.workspaceId,
    actorId: params.actorId,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    description,
    metadata: organizationId === undefined ? {} : { organizationId },
  }
}

/** Writes the first occurrence and starts counting its repeats. */
function track(
  id: string,
  scope: string,
  params: AuditLogParams,
  ambient: AuditRequestContext,
  ip: string | null,
  occurrenceMetadata?: Record<string, unknown>
): void {
  if (tracked.size >= MAX_TRACKED) {
    logger.warn('Too many distinct access entries to record', { action: params.action })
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
  write({ ...params, metadata: { ...params.metadata, ...occurrenceMetadata } }, ambient)
}

function countRepeat(entry: TrackedEntry, { resourceId }: AuditLogParams): void {
  entry.lastRepeatAt = new Date()
  if (entry.repeats === 0) entry.firstRepeatAt = entry.lastRepeatAt
  entry.repeats += 1
  if (resourceId && entry.resourceIds.size < MAX_SAMPLED_RESOURCES) {
    entry.resourceIds.add(resourceId)
  }
}

function closeWindowLater(id: string): void {
  outsideRequest(() => setTimeout(() => closeWindow(id), REPEAT_WINDOW_MS).unref())
}

/** Writes the window's repeats and counts on, or stops tracking an entry that did not repeat. */
function closeWindow(id: string): void {
  const entry = tracked.get(id)
  if (!entry) return
  if (entry.repeats === 0) {
    tracked.delete(id)
    const remaining = (trackedPerScope.get(entry.scope) ?? 0) - 1
    if (remaining > 0) trackedPerScope.set(entry.scope, remaining)
    else trackedPerScope.delete(entry.scope)
    return
  }
  write(repeatParams(entry), entry.ambient)
  entry.repeats = 0
  entry.resourceIds = new Set()
  closeWindowLater(id)
}

function repeatParams(entry: TrackedEntry): AuditLogParams {
  const { params, repeats, firstRepeatAt, lastRepeatAt } = entry
  const resourceIds = [...entry.resourceIds]
  const oneResource = resourceIds.every((resourceId) => resourceId === params.resourceId)
  return {
    ...params,
    ...(oneResource ? {} : { resourceId: undefined, resourceName: undefined }),
    description: `${params.description ?? params.action} (${repeats} more ${repeats === 1 ? 'time' : 'times'})`,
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

/** A gate may decide inside a transaction, which the entry must neither join nor hold up. */
function write(params: AuditLogParams, ambient: AuditRequestContext): void {
  runOutsideTransactionContext(() => insertDeferredAuditEntry(params, ambient)).catch((error) => {
    logger.error('Failed to record an access entry', { error, action: params.action })
  })
}
