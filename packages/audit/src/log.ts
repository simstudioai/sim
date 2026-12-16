import { AsyncLocalStorage } from 'node:async_hooks'
import { auditLog, db, user } from '@sim/db'
import { createLogger, getRequestContext } from '@sim/logger'
import { createClientIpResolver } from '@sim/security/ip'
import { generateShortId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import type { AuditActionType, AuditResourceTypeValue } from './types'

/** The audit actor id every Admin API action records; it has no user row and reads as "Admin API". */
export const ADMIN_API_ACTOR_ID = 'admin-api'
const logger = createLogger('AuditLog')
const clientIpResolver = createClientIpResolver(process.env.AUTH_TRUSTED_PROXIES)

export interface AuditLogParams {
  workspaceId?: string | null
  /**
   * The acting user's id (FK to `user.id`). Pass `null` for genuinely
   * actor-less events such as anonymous public-share access — the row is then
   * persisted with a null actor and the forensic context (ip/user-agent,
   * metadata) carries the trail instead.
   */
  actorId: string | null
  action: AuditActionType
  resourceType: AuditResourceTypeValue
  resourceId?: string
  actorName?: string | null
  actorEmail?: string | null
  resourceName?: string
  description?: string
  metadata?: Record<string, unknown>
  request?: { headers: { get(name: string): string | null } }
}

const correlation = new AsyncLocalStorage<string>()

/**
 * Runs `work` so that every audit entry recorded inside it (by any use case it calls, rolled up
 * or not) carries `correlationId` in its metadata: one operation that writes through many use
 * cases, such as a workspace source apply, can then be read back as one group.
 */
export function withAuditCorrelation<T>(correlationId: string, work: () => Promise<T>): Promise<T> {
  return correlation.run(correlationId, work)
}

/** The correlation id of the {@link withAuditCorrelation} the caller runs in, if any. */
export function ambientAuditCorrelation(): string | undefined {
  return correlation.getStore()
}

/** `metadata` with the ambient correlation id, unless it already carries one. */
function correlatedMetadata(metadata: Record<string, unknown> = {}): Record<string, unknown> {
  const correlationId = ambientAuditCorrelation()
  if (correlationId === undefined || metadata.correlationId !== undefined) return metadata
  return { ...metadata, correlationId }
}

/**
 * Fire-and-forget audit log write. Never throws; failures are logged.
 * Resolves actorName/actorEmail from the user table when both are omitted.
 */
export function recordAudit(params: AuditLogParams): void {
  insertAuditLog(params).catch((error) => {
    logger.error('Failed to record audit log', { error, action: params.action })
  })
}

/**
 * Rows per INSERT statement. Keeps each statement's bind-parameter count
 * far below Postgres's 65k limit while still writing large batches in a
 * handful of round-trips.
 */
const AUDIT_BATCH_CHUNK_SIZE = 500

/**
 * Fire-and-forget batch audit write: one INSERT per chunk instead of one
 * pooled query per entry, so callers auditing many resources at once (e.g.
 * a bulk workspace detach) do not fan out N concurrent pool checkouts.
 *
 * Unlike {@link recordAudit} there is no lazy actor resolution — entries
 * are inserted exactly as provided. Callers must pass an `actorId` that is
 * a real `user.id` or `null`, and should supply `actorName`/`actorEmail`
 * labels for system actors.
 */
export function recordAuditBatch(entries: AuditLogParams[]): void {
  insertAuditLogBatch(entries).catch((error) => {
    logger.error('Failed to record audit log batch', { error, count: entries.length })
  })
}

/**
 * Build the `audit_log` row for an entry. Shared by the single and batch
 * insert paths so the write shape cannot drift between them. Actor fields
 * are taken as-is — lazy actor resolution is layered on top by
 * {@link recordAudit} only.
 *
 * The surface is passed explicitly: immediate writes take it from
 * {@link ambientSurface}, deferred writes from when the entry was recorded.
 */
function buildAuditRow(
  params: AuditLogParams,
  actor: { actorId: string | null; actorName?: string | null; actorEmail?: string | null },
  surface: string | undefined,
  id = generateShortId()
) {
  return {
    id,
    workspaceId: params.workspaceId || null,
    actorId: actor.actorId,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    actorName: actor.actorName ?? undefined,
    actorEmail: actor.actorEmail ?? undefined,
    resourceName: params.resourceName,
    description: params.description,
    metadata: correlatedMetadata(params.metadata),
    ipAddress: params.request ? clientIpResolver.resolve(params.request.headers) : undefined,
    userAgent: params.request?.headers.get('user-agent') ?? undefined,
    surface,
  }
}

/**
 * The surface of the request being served, which the route wrapper resolves
 * once per request, so every entry recorded while serving it is attributed
 * without each caller passing it. It is absent outside a request.
 */
export function ambientSurface(): string | undefined {
  return getRequestContext()?.client?.surface
}

/**
 * Writes an entry recorded earlier, outside the request that produced it, with
 * the surface captured when it was recorded. Throws on failure so the caller
 * logs what it lost.
 */
export async function insertDeferredAuditEntry(
  params: AuditLogParams,
  surface: string | undefined
): Promise<void> {
  const actor = await resolveAuditActor(params)
  await db.insert(auditLog).values(buildAuditRow(params, actor, surface))
}

/**
 * Persists one audit row under a caller-owned idempotency key.
 *
 * External operations use this after recovering a provider result from an
 * ambiguous response loss. Awaiting the insert closes the crash gap before the
 * operation is reported as recovered, while the primary-key conflict turns a
 * retry into an authoritative no-op instead of a duplicate audit row.
 */
export async function recordAuditOnce(
  id: string,
  params: AuditLogParams,
  executor: Pick<typeof db, 'insert' | 'select'> = db
): Promise<void> {
  if (!id.trim()) throw new Error('Idempotent audit ID must not be empty')

  const actor = await resolveAuditActor(params, executor)
  await executor
    .insert(auditLog)
    .values(buildAuditRow(params, actor, ambientSurface(), id))
    .onConflictDoNothing({ target: auditLog.id })
}

async function insertAuditLogBatch(entries: AuditLogParams[]): Promise<void> {
  if (entries.length === 0) return

  const surface = ambientSurface()
  const rows = entries.map((params) =>
    buildAuditRow(
      params,
      {
        actorId: params.actorId,
        actorName: params.actorName,
        actorEmail: params.actorEmail,
      },
      surface
    )
  )

  for (let index = 0; index < rows.length; index += AUDIT_BATCH_CHUNK_SIZE) {
    await db.insert(auditLog).values(rows.slice(index, index + AUDIT_BATCH_CHUNK_SIZE))
  }
}

async function insertAuditLog(params: AuditLogParams): Promise<void> {
  const actor = await resolveAuditActor(params)
  await db.insert(auditLog).values(buildAuditRow(params, actor, ambientSurface()))
}

async function resolveAuditActor(
  params: AuditLogParams,
  executor: Pick<typeof db, 'select'> = db
): Promise<{
  actorId: string | null
  actorName?: string | null
  actorEmail?: string | null
}> {
  let { actorName, actorEmail } = params

  /**
   * `actorId` is a FK to `user.id`. System actors (e.g. the shared `'admin-api'`
   * key) have no user row, so we persist a null FK with a readable label instead
   * of letting the insert fail. When the caller already supplies actorName/Email
   * we trust the id is a real user and skip the lookup.
   */
  let actorId: string | null = params.actorId

  if (actorName === undefined && actorEmail === undefined && actorId) {
    try {
      const [row] = await executor
        .select({ name: user.name, email: user.email })
        .from(user)
        .where(eq(user.id, actorId))
        .limit(1)
      if (row) {
        actorName = row.name ?? undefined
        actorEmail = row.email ?? undefined
      } else {
        actorName = actorId === ADMIN_API_ACTOR_ID ? 'Admin API' : 'System'
        actorId = null
      }
    } catch (error) {
      // Couldn't confirm the user exists — null the FK so the insert can't violate
      // it (system actor like 'admin-api', or a deleted user); the label remains.
      logger.warn('Failed to resolve actor info', { error, actorId })
      actorName = actorId === ADMIN_API_ACTOR_ID ? 'Admin API' : 'System'
      actorId = null
    }
  }

  return { actorId, actorName, actorEmail }
}
