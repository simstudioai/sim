import { permissionAccessRequest, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { escapeLikePattern } from '@sim/utils/string'
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNull,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { type AccessGrantedFor, workspaceEntryScopeKey } from '@/lib/access-requests/requested-for'
import {
  storedAccessRequestContextSchema,
  storedAccessRequestDecisionSchema,
  storedAccessRequestTargetSchema,
} from '@/lib/access-requests/schemas'
import type {
  AccessRequestList,
  AccessRequestPaging,
  AccessRequestParty,
  AccessRequestRecord,
  AccessRequestRequester,
} from '@/lib/access-requests/types'
import {
  keysetColumns,
  keysetPage,
  listOrderBy,
  resumeKeyset,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('AccessRequestRepository')

export type StoredAccessRequest = typeof permissionAccessRequest.$inferSelect

export async function loadStoredAccessRequest(
  executor: DbOrTx,
  organizationId: string,
  requestId: string,
  forUpdate = false
): Promise<StoredAccessRequest> {
  const query = executor
    .select()
    .from(permissionAccessRequest)
    .where(
      and(
        eq(permissionAccessRequest.id, requestId),
        eq(permissionAccessRequest.organizationId, organizationId)
      )
    )
  const [row] = forUpdate ? await query.for('update').limit(1) : await query.limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Access request not found')
  return row
}

/** A stored request's target; one this version cannot read is treated as not found. */
export function readAccessRequestTarget(row: Pick<StoredAccessRequest, 'id' | 'target'>) {
  const target = storedAccessRequestTargetSchema.safeParse(row.target)
  if (!target.success) {
    logger.warn('Refused an access request with an unreadable target', { requestId: row.id })
    throw new OrchestrationError('not_found', 'Access request not found')
  }
  return target.data
}

/**
 * The open requests decided together with one for this item: everyone asking for the workspace.
 * An item only a workspace can use counts requests stored before they could say so.
 */
export function pendingEntryCondition(
  entry: { organizationId: string; workspaceId: string; targetKey: string },
  workspaceOnly: boolean
): SQL | undefined {
  return and(
    eq(permissionAccessRequest.organizationId, entry.organizationId),
    eq(permissionAccessRequest.status, 'pending'),
    eq(permissionAccessRequest.targetKey, entry.targetKey),
    workspaceOnly
      ? eq(permissionAccessRequest.workspaceId, entry.workspaceId)
      : eq(permissionAccessRequest.scopeKey, workspaceEntryScopeKey(entry.workspaceId))
  )
}

/** Everyone's open request in the entry, oldest first, locked when the caller decides them. */
export async function loadPendingEntry(
  executor: DbOrTx,
  entry: { organizationId: string; workspaceId: string; targetKey: string },
  workspaceOnly: boolean,
  forUpdate: boolean
): Promise<StoredAccessRequest[]> {
  const query = executor
    .select()
    .from(permissionAccessRequest)
    .where(pendingEntryCondition(entry, workspaceOnly))
    .orderBy(asc(permissionAccessRequest.createdAt), asc(permissionAccessRequest.id))
  return forUpdate ? query.for('update') : query
}

type EntryRow = Pick<
  StoredAccessRequest,
  'organizationId' | 'requestedFor' | 'scopeKey' | 'targetKey' | 'status' | 'decidedAt'
>

/** The rows of one entry: open ones, or ones a single decision ended. */
function entryCondition(row: EntryRow): SQL | undefined {
  return and(
    eq(permissionAccessRequest.organizationId, row.organizationId),
    eq(permissionAccessRequest.requestedFor, 'workspace'),
    eq(permissionAccessRequest.scopeKey, row.scopeKey),
    eq(permissionAccessRequest.targetKey, row.targetKey),
    eq(permissionAccessRequest.status, row.status),
    row.decidedAt
      ? eq(permissionAccessRequest.decidedAt, row.decidedAt)
      : isNull(permissionAccessRequest.decidedAt)
  )
}

const entryKey = (row: EntryRow) =>
  JSON.stringify([row.scopeKey, row.targetKey, row.status, row.decidedAt?.getTime() ?? null])

/** Everyone asking in each workspace entry among `rows`, by {@link entryKey}, oldest first. */
async function loadEntryRequesters(
  executor: DbOrTx,
  rows: readonly EntryRow[]
): Promise<Map<string, AccessRequestRequester[]>> {
  const requesters = new Map<string, AccessRequestRequester[]>()
  const entries = rows.filter((row) => row.requestedFor === 'workspace')
  if (entries.length === 0) return requesters
  for (const { row, requester } of await selectRequesters(
    executor,
    or(...entries.map(entryCondition))
  )) {
    const key = entryKey(row)
    const entry = requesters.get(key) ?? []
    entry.push(requester)
    requesters.set(key, entry)
  }
  return requesters
}

/** Who asked in each of these requests, oldest first. */
export async function loadRequesters(
  executor: DbOrTx,
  requests: readonly StoredAccessRequest[]
): Promise<AccessRequestRequester[]> {
  const rows = await selectRequesters(
    executor,
    inArray(
      permissionAccessRequest.id,
      requests.map(({ id }) => id)
    )
  )
  return rows.map(({ requester }) => requester)
}

async function selectRequesters(executor: DbOrTx, where: SQL | undefined) {
  const people = await executor
    .select({
      requestId: permissionAccessRequest.id,
      organizationId: permissionAccessRequest.organizationId,
      requestedFor: permissionAccessRequest.requestedFor,
      scopeKey: permissionAccessRequest.scopeKey,
      targetKey: permissionAccessRequest.targetKey,
      status: permissionAccessRequest.status,
      decidedAt: permissionAccessRequest.decidedAt,
      reason: permissionAccessRequest.reason,
      createdAt: permissionAccessRequest.createdAt,
      id: user.id,
      name: user.name,
      email: user.email,
    })
    .from(permissionAccessRequest)
    .innerJoin(user, eq(user.id, permissionAccessRequest.requesterId))
    .where(where)
    .orderBy(asc(permissionAccessRequest.createdAt), asc(permissionAccessRequest.id))
  return people.map(({ requestId, reason, createdAt, id, name, email, ...row }) => ({
    row,
    requester: { requestId, id, name, email, reason, createdAt: createdAt.toISOString() },
  }))
}

/** `wholeEntry` names everyone in a workspace entry, for whoever decides it. */
export async function presentAccessRequest(
  executor: DbOrTx,
  row: StoredAccessRequest,
  wholeEntry = false
): Promise<AccessRequestRecord> {
  const [requester] = await executor
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, row.requesterId))
    .limit(1)
  const entry = wholeEntry ? await loadEntryRequesters(executor, [row]) : undefined
  const record = requester ? projectAccessRequest(row, requester, entry?.get(entryKey(row))) : null
  if (!record) throw new OrchestrationError('not_found', 'Access request not found')
  return record
}

type AccessRequestPresentation = Pick<
  StoredAccessRequest,
  | 'id'
  | 'organizationId'
  | 'workspaceId'
  | 'target'
  | 'targetLabel'
  | 'reason'
  | 'status'
  | 'decisionReason'
  | 'createdAt'
  | 'decidedAt'
  | 'groupName'
  | 'filedByKind'
  | 'filedByUserId'
  | 'filedByApiKeyId'
  | 'filedByName'
  | 'decidedByKind'
  | 'decidedBy'
  | 'decidedByApiKeyId'
  | 'decidedByName'
  | 'requestContext'
  | 'requestedFor'
  | 'scopeKey'
  | 'targetKey'
  | 'decision'
>

/**
 * Whom a fulfilled permission request gave access to, from the decision it stored. Null for a group
 * change approved before requests said whom they were for, which nobody chose over what was asked.
 */
export function storedGrantedFor(
  row: Pick<StoredAccessRequest, 'status' | 'decision' | 'workspaceId'>
): AccessGrantedFor | null {
  if (row.status !== 'fulfilled') return null
  const decision = storedAccessRequestDecisionSchema.safeParse(row.decision).data
  if (decision?.resolutionKind !== 'permission') return null
  if (decision.outcome === 'workspace_grant') return 'workspace'
  if (decision.outcome !== 'grant')
    return isRecordLike(row.decision) && 'appliesIn' in row.decision ? 'group' : null
  return decision.appliesIn === 'everywhere' && row.workspaceId
    ? 'requester_everywhere'
    : 'requester'
}

function projectParty(
  kind: AccessRequestPresentation['filedByKind'],
  userId: string | null,
  apiKeyId: string | null,
  name: string | null
): AccessRequestParty | null {
  if (!kind || name === null) return null
  return { kind, id: kind === 'user' ? userId : apiKeyId, name }
}

/**
 * The request as callers see it, or null for one whose target this version cannot read: a kind
 * a newer version stored during a rolling deploy. Lists leave such a request out rather than fail.
 */
function projectAccessRequest(
  row: AccessRequestPresentation,
  requester: AccessRequestRecord['requester'],
  requesters?: AccessRequestRequester[]
): AccessRequestRecord | null {
  const target = storedAccessRequestTargetSchema.safeParse(row.target)
  if (!target.success) {
    logger.warn('Skipped an access request with an unreadable target', { requestId: row.id })
    return null
  }
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    target: target.data,
    targetLabel: row.targetLabel,
    reason: row.reason,
    status: row.status,
    decisionReason: row.decisionReason,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    groupName: row.groupName,
    requester,
    requestedFor: row.requestedFor,
    grantedFor: storedGrantedFor(row),
    requesters: requesters ?? [
      {
        requestId: row.id,
        ...requester,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      },
    ],
    filedBy: projectParty(row.filedByKind, row.filedByUserId, row.filedByApiKeyId, row.filedByName),
    decidedBy: projectParty(
      row.decidedByKind,
      row.decidedBy,
      row.decidedByApiKeyId,
      row.decidedByName
    ),
    context:
      row.requestContext === null
        ? null
        : storedAccessRequestContextSchema.parse(row.requestContext),
  }
}

interface PageRow {
  row: AccessRequestPresentation
  requester: AccessRequestRecord['requester']
}

const sibling = alias(permissionAccessRequest, 'entry_sibling')
const siblingUser = alias(user, 'entry_sibling_user')

/** The other rows of a listed workspace request's entry, matched as {@link entryCondition} does. */
function siblingCondition(): SQL | undefined {
  return and(
    eq(permissionAccessRequest.requestedFor, 'workspace'),
    eq(sibling.requestedFor, 'workspace'),
    eq(sibling.organizationId, permissionAccessRequest.organizationId),
    eq(sibling.scopeKey, permissionAccessRequest.scopeKey),
    eq(sibling.targetKey, permissionAccessRequest.targetKey),
    eq(sibling.status, permissionAccessRequest.status),
    sql`${sibling.decidedAt} IS NOT DISTINCT FROM ${permissionAccessRequest.decidedAt}`
  )
}

/** Keeps one row of each entry, its oldest, so an entry is listed and counted once. */
function oldestOfEntry(executor: DbOrTx): SQL {
  return not(
    exists(
      executor
        .select({ one: sql`1` })
        .from(sibling)
        .where(
          and(
            siblingCondition(),
            sql`(${sibling.createdAt}, ${sibling.id}) < (${permissionAccessRequest.createdAt}, ${permissionAccessRequest.id})`
          )
        )
    )
  )
}

/**
 * A page of requests. `entries` lists each workspace entry once, naming everyone in it and
 * matching a search for any of them; otherwise every row stands alone.
 */
export async function listAccessRequestRecords(
  executor: DbOrTx,
  where: SQL,
  {
    limit,
    offset,
    search,
    paging,
    entries = false,
  }: {
    limit: number
    offset: number
    search?: string
    paging?: AccessRequestPaging
    entries?: boolean
  }
): Promise<AccessRequestList> {
  const searchTerm = search?.trim()
  const pattern = searchTerm ? `%${escapeLikePattern(searchTerm)}%` : undefined
  const filteredWhere = and(
    where,
    entries ? oldestOfEntry(executor) : undefined,
    pattern
      ? or(
          ilike(permissionAccessRequest.targetLabel, pattern),
          ilike(user.name, pattern),
          ilike(user.email, pattern),
          entries
            ? exists(
                executor
                  .select({ one: sql`1` })
                  .from(sibling)
                  .innerJoin(siblingUser, eq(siblingUser.id, sibling.requesterId))
                  .where(
                    and(
                      siblingCondition(),
                      or(ilike(siblingUser.name, pattern), ilike(siblingUser.email, pattern))
                    )
                  )
              )
            : undefined
        )
      : undefined
  )
  const keys = [
    paging?.sortBy === 'targetLabel'
      ? textKey<PageRow>(permissionAccessRequest.targetLabel, ({ row }) => row.targetLabel)
      : timestampKey<PageRow>(permissionAccessRequest.createdAt, ({ row }) => row.createdAt),
    textKey<PageRow>(permissionAccessRequest.id, ({ row }) => row.id),
  ]
  const rows = await executor
    .select({
      row: {
        id: permissionAccessRequest.id,
        organizationId: permissionAccessRequest.organizationId,
        workspaceId: permissionAccessRequest.workspaceId,
        target: permissionAccessRequest.target,
        targetLabel: permissionAccessRequest.targetLabel,
        reason: permissionAccessRequest.reason,
        status: permissionAccessRequest.status,
        decisionReason: permissionAccessRequest.decisionReason,
        createdAt: permissionAccessRequest.createdAt,
        decidedAt: permissionAccessRequest.decidedAt,
        groupName: permissionAccessRequest.groupName,
        filedByKind: permissionAccessRequest.filedByKind,
        filedByUserId: permissionAccessRequest.filedByUserId,
        filedByApiKeyId: permissionAccessRequest.filedByApiKeyId,
        filedByName: permissionAccessRequest.filedByName,
        decidedByKind: permissionAccessRequest.decidedByKind,
        decidedBy: permissionAccessRequest.decidedBy,
        decidedByApiKeyId: permissionAccessRequest.decidedByApiKeyId,
        decidedByName: permissionAccessRequest.decidedByName,
        requestContext: permissionAccessRequest.requestContext,
        requestedFor: permissionAccessRequest.requestedFor,
        scopeKey: permissionAccessRequest.scopeKey,
        targetKey: permissionAccessRequest.targetKey,
        decision: permissionAccessRequest.decision,
      },
      requester: { id: user.id, name: user.name, email: user.email },
    })
    .from(permissionAccessRequest)
    .innerJoin(user, eq(user.id, permissionAccessRequest.requesterId))
    .where(
      and(
        filteredWhere,
        paging ? resumeKeyset(keys, paging.cursorKeys, paging.sortOrder) : undefined
      )
    )
    .orderBy(
      ...(paging
        ? listOrderBy(keysetColumns(keys), paging.sortOrder)
        : [desc(permissionAccessRequest.createdAt), desc(permissionAccessRequest.id)])
    )
    .limit(paging ? limit + 1 : limit)
    .offset(paging ? 0 : offset)
  const [aggregate] = await executor
    .select({ total: count() })
    .from(permissionAccessRequest)
    .innerJoin(user, eq(user.id, permissionAccessRequest.requesterId))
    .where(filteredWhere)
  const total = aggregate?.total ?? 0
  /** Leaves out a request this version cannot read rather than failing the page. */
  const present = async (page: PageRow[]): Promise<AccessRequestRecord[]> => {
    const requesters = entries
      ? await loadEntryRequesters(
          executor,
          page.map(({ row }) => row)
        )
      : undefined
    return page.flatMap(
      ({ row, requester }) =>
        projectAccessRequest(row, requester, requesters?.get(entryKey(row))) ?? []
    )
  }
  if (paging) {
    const page = keysetPage(keys, rows, limit)
    return {
      requests: await present(page.data),
      nextCursorKeys: page.nextCursorKeys,
      hasMore: page.nextCursorKeys !== null,
      total,
    }
  }
  return {
    requests: await present(rows),
    total,
    hasMore: offset + rows.length < total,
  }
}
