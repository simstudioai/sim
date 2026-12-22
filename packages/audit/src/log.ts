import { AsyncLocalStorage } from 'node:async_hooks'
import { auditLog, db, user, workspace } from '@sim/db'
import { createLogger, getRequestContext } from '@sim/logger'
import { createClientIpResolver } from '@sim/security/ip'
import { generateShortId } from '@sim/utils/id'
import { eq, type SQL, sql } from 'drizzle-orm'
import { type AuditActionType, AuditResourceType, type AuditResourceTypeValue } from './types'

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
  /**
   * Set when the entry is not about what the current request's caller did, such as a consequence
   * that reaches other organizations, or an entry that must not identify them. Nothing of the
   * request is then stored with it: no address, session, or operator.
   */
  detached?: true
}

/** Who an entry names, for code that records on behalf of a caller whose principal it does not see. */
export type AuditActor = Pick<AuditLogParams, 'actorId' | 'actorName'>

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
 * Credential kinds whose request comes straight from the actor's own client. Delegated, system, and
 * internal calls arrive from Sim's infrastructure or a provider, whose address would be misread as
 * the actor's.
 */
const DIRECT_CALLER_AUTH_KINDS = new Set([
  'session',
  'personal_api_key',
  'workspace_api_key',
  'organization_api_key',
  'oauth_access_token',
  'scim_connection',
  'admin',
])

/** The {@link DIRECT_CALLER_AUTH_KINDS} behind which there is one person. */
const PERSONAL_AUTH_KINDS = new Set(['session', 'personal_api_key', 'oauth_access_token'])

/** What the request being served says about every entry recorded while serving it. */
export interface AuditRequestContext {
  surface?: string
  /** The request itself, when its client is the actor's own. */
  request?: AuditLogParams['request']
  /** Whether one person made the request, whom an entry that names no actor must not reveal. */
  isPersonal?: boolean
  /** Stored as `metadata.context`: what ties the entry to its request, session, and operator. */
  context?: { requestId?: string; sessionId?: string; impersonatedBy?: string }
}

/** Reads the {@link AuditRequestContext} of the request being served; empty outside a request. */
function ambientAuditContext(): AuditRequestContext {
  const ambient = getRequestContext()
  if (!ambient) return {}
  const { requestId, session, headers, auth } = ambient
  return {
    isPersonal: session !== undefined || (auth !== undefined && PERSONAL_AUTH_KINDS.has(auth.kind)),
    surface: ambient.client?.surface,
    ...(headers && auth && DIRECT_CALLER_AUTH_KINDS.has(auth.kind) ? { request: { headers } } : {}),
    context: {
      requestId,
      ...(session ? { sessionId: session.id } : {}),
      ...(session?.impersonatedBy ? { impersonatedBy: session.impersonatedBy } : {}),
    },
  }
}

/**
 * What of the request being served an entry may keep, for a writer that stores the entry later:
 * nothing when it is detached, and nothing of the person signed in when it names no actor.
 */
export function auditContextFor(params: AuditLogParams): AuditRequestContext {
  if (params.detached) return {}
  const served = ambientAuditContext()
  return params.actorId ? served : withoutPerson(served)
}

/**
 * The request being served, for an entry that names no actor and is about its caller, such as a
 * refused outsider whose address the organization needs. Undefined when the request comes from
 * Sim's own infrastructure or a provider acting for someone.
 */
export function servedRequest(): AuditLogParams['request'] {
  const ambient = getRequestContext()
  if (!ambient?.headers) return undefined
  const { headers, auth } = ambient
  return !auth || DIRECT_CALLER_AUTH_KINDS.has(auth.kind) ? { headers } : undefined
}

/**
 * Bytes of metadata an entry may hold. Kept under the smallest row limit of the SIEM destinations
 * audit entries are exported to (64,000 bytes), with room for the entry's other fields.
 */
const MAX_METADATA_BYTES = 48_000

/**
 * `metadata`, without its largest fields when it is over {@link MAX_METADATA_BYTES}. The dropped
 * fields are named in `truncatedFields`, so a reader can tell the entry is partial.
 */
function boundedMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
  let size = sizeOf(metadata)
  if (size <= MAX_METADATA_BYTES) return metadata

  const kept = { ...metadata }
  const truncatedFields: string[] = []
  const largestFirst = Object.keys(metadata)
    .map((name) => ({ name, size: sizeOf(metadata[name]) }))
    .sort((a, b) => b.size - a.size)
  for (const field of largestFirst) {
    if (size <= MAX_METADATA_BYTES) break
    delete kept[field.name]
    truncatedFields.push(field.name)
    size -= field.size
  }
  return { ...kept, truncatedFields }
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
 * `served` for an entry that names no actor. The person signed in may be someone else entirely, such
 * as a visitor from another organization to a shared file, so their address and session stay out.
 */
function withoutPerson(served: AuditRequestContext): AuditRequestContext {
  if (!served.isPersonal) return served
  const requestId = served.context?.requestId
  return { surface: served.surface, ...(requestId ? { context: { requestId } } : {}) }
}

/**
 * The organization an entry belongs to: its workspace's, read by the insert itself so no write waits
 * for another query, or the one an organization-level entry names.
 */
function owningOrganization(params: AuditLogParams): string | SQL | null {
  if (params.workspaceId) {
    return sql`(select ${workspace.organizationId} from ${workspace} where ${workspace.id} = ${params.workspaceId})`
  }
  const named = params.metadata?.organizationId
  if (typeof named === 'string' && named) return named
  return params.resourceType === AuditResourceType.ORGANIZATION ? (params.resourceId ?? null) : null
}

/**
 * Build the `audit_log` row for an entry. Shared by the single and batch
 * insert paths so the write shape cannot drift between them. Actor fields
 * are taken as-is — lazy actor resolution is layered on top by
 * {@link recordAudit} only.
 *
 * The request context is passed explicitly: immediate writes take it from
 * {@link ambientAuditContext}, deferred writes from when the entry was recorded.
 */
function buildAuditRow(
  params: AuditLogParams,
  actor: { actorId: string | null; actorName?: string | null; actorEmail?: string | null },
  served: AuditRequestContext,
  id = generateShortId()
) {
  const ambient = params.detached ? {} : actor.actorId ? served : withoutPerson(served)
  const request = params.request ?? ambient.request
  return {
    id,
    workspaceId: params.workspaceId || null,
    organizationId: owningOrganization(params),
    actorId: actor.actorId,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    actorName: actor.actorName ?? undefined,
    actorEmail: actor.actorEmail ?? undefined,
    resourceName: params.resourceName,
    description: params.description,
    metadata: boundedMetadata({
      ...correlatedMetadata(params.metadata),
      ...(ambient.context ? { context: ambient.context } : {}),
    }),
    ipAddress: request ? clientIpResolver.resolve(request.headers) : undefined,
    userAgent: request?.headers.get('user-agent') ?? undefined,
    surface: ambient.surface,
  }
}

/**
 * Writes an entry recorded earlier, outside the request that produced it, with
 * the request context captured when it was recorded. Throws on failure so the caller
 * logs what it lost.
 */
export async function insertDeferredAuditEntry(
  params: AuditLogParams,
  ambient: AuditRequestContext
): Promise<void> {
  const actor = await resolveAuditActor(params)
  await db.insert(auditLog).values(buildAuditRow(params, actor, ambient))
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

  const ambient = ambientAuditContext()
  const actor = await resolveAuditActor(params, executor)
  await executor
    .insert(auditLog)
    .values(buildAuditRow(params, actor, ambient, id))
    .onConflictDoNothing({ target: auditLog.id })
}

async function insertAuditLogBatch(entries: AuditLogParams[]): Promise<void> {
  if (entries.length === 0) return

  const ambient = ambientAuditContext()
  const rows = entries.map((params) =>
    buildAuditRow(
      params,
      {
        actorId: params.actorId,
        actorName: params.actorName,
        actorEmail: params.actorEmail,
      },
      ambient
    )
  )

  for (let index = 0; index < rows.length; index += AUDIT_BATCH_CHUNK_SIZE) {
    await db.insert(auditLog).values(rows.slice(index, index + AUDIT_BATCH_CHUNK_SIZE))
  }
}

async function insertAuditLog(params: AuditLogParams): Promise<void> {
  const ambient = ambientAuditContext()
  const actor = await resolveAuditActor(params)
  await db.insert(auditLog).values(buildAuditRow(params, actor, ambient))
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
