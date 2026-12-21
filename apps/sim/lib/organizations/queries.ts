import { db } from '@sim/db'
import {
  invitation,
  type InvitationStatus,
  invitationWorkspaceGrant,
  member,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { and, eq, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm'
import {
  type CursorKey,
  encodeKeyset,
  keysetColumns,
  type KeysetKey,
  keysetPage,
  listOrderBy,
  type ListSortOrder,
  resumeKeyset,
  searchFilter,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { inactiveWorkspaceCutoff, isInactiveWorkspace } from '@/lib/workspaces/inactivity'
import { isMemberWorkspace, isNotMemberWorkspace } from '@/lib/workspaces/member-workspaces/scope'
import { keptForMember, retiredWorkspaceDeletesAt } from '@/lib/workspaces/retirement/state'

export interface OrganizationListOptions<SortBy extends string> {
  sortBy: SortBy
  sortOrder: ListSortOrder
  limit: number
  cursorKeys?: CursorKey[]
  search?: string
}
export type OrganizationSortBy = 'name' | 'createdAt'
export type OrganizationMemberSortBy = 'name' | 'email' | 'joinedAt'
export type OrganizationWorkspaceSortBy = 'name' | 'id'
export type OrganizationInvitationSortBy = 'email' | 'createdAt'

const organizationSelection = {
  id: organization.id,
  name: organization.name,
  slug: organization.slug,
  logo: organization.logo,
  createdAt: organization.createdAt,
}
type OrganizationRow = { id: string; name: string; createdAt: Date }
const organizationSortKeys = {
  name: textKey<OrganizationRow>(organization.name, (row) => row.name),
  createdAt: timestampKey<OrganizationRow>(organization.createdAt, (row) => row.createdAt),
} satisfies Record<OrganizationSortBy, KeysetKey<OrganizationRow>>

function organizationKeys(sortBy: OrganizationSortBy) {
  return [organizationSortKeys[sortBy], textKey<OrganizationRow>(organization.id, (row) => row.id)]
}

export function organizationCursorKeys(row: OrganizationRow, sortBy: OrganizationSortBy) {
  return encodeKeyset(organizationKeys(sortBy), row)
}

export async function listOrganizationRecordsForUser(
  userId: string,
  options: OrganizationListOptions<OrganizationSortBy>
) {
  const keys = organizationKeys(options.sortBy)
  const rows = await db
    .select({ ...organizationSelection, role: member.role })
    .from(organization)
    .innerJoin(member, eq(member.organizationId, organization.id))
    .where(
      and(
        eq(member.userId, userId),
        searchFilter(organization.name, options.search),
        resumeKeyset(keys, options.cursorKeys, options.sortOrder)
      )
    )
    .orderBy(...listOrderBy(keysetColumns(keys), options.sortOrder))
    .limit(options.limit + 1)
  return keysetPage(keys, rows, options.limit)
}

export async function requireOrganizationRecord(organizationId: string) {
  const [row] = await db
    .select({
      ...organizationSelection,
      metadata: organization.metadata,
      updatedAt: organization.updatedAt,
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Organization not found')
  return row
}

export const organizationMemberSelection = {
  id: member.id,
  userId: member.userId,
  organizationId: member.organizationId,
  role: member.role,
  seatClass: member.seatClass,
  createdAt: member.createdAt,
  userName: user.name,
  userEmail: user.email,
}
type MemberRow = { userId: string; userName: string; userEmail: string; createdAt: Date }
const memberSortKeys = {
  name: textKey<MemberRow>(user.name, (row) => row.userName),
  email: textKey<MemberRow>(user.email, (row) => row.userEmail),
  joinedAt: timestampKey<MemberRow>(member.createdAt, (row) => row.createdAt),
} satisfies Record<OrganizationMemberSortBy, KeysetKey<MemberRow>>

/** A member whose name or email matches `search`. The query must join `user`. */
export function memberSearch(search: string | undefined): SQL | undefined {
  if (search === undefined) return undefined
  return or(searchFilter(user.name, search), searchFilter(user.email, search))
}

export async function listOrganizationMemberRecords(
  organizationId: string,
  options: OrganizationListOptions<OrganizationMemberSortBy>
) {
  const keys = [
    memberSortKeys[options.sortBy],
    textKey<MemberRow>(member.userId, (row) => row.userId),
  ]
  const rows = await db
    .select(organizationMemberSelection)
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(
      and(
        eq(member.organizationId, organizationId),
        memberSearch(options.search),
        resumeKeyset(keys, options.cursorKeys, options.sortOrder)
      )
    )
    .orderBy(...listOrderBy(keysetColumns(keys), options.sortOrder))
    .limit(options.limit + 1)
  return keysetPage(keys, rows, options.limit)
}

export async function findOrganizationMemberRecord(
  organizationId: string,
  userId: string,
  executor: DbOrTx = db
) {
  const [row] = await executor
    .select(organizationMemberSelection)
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1)
  return row ?? null
}

/** What an organization workspace is: a member's own, created by the organization, or a team one. */
type OrganizationWorkspaceKind = 'team' | 'member' | 'managed'
/**
 * Whether the member a member workspace belongs to has left, so it is retired. `deleted` is a
 * retired workspace since archived; every other status lists only workspaces that are not.
 */
type OrganizationWorkspaceStatus = 'active' | 'retired' | 'deleted'

export interface OrganizationWorkspaceFilters {
  /** One kind, or any of several. */
  kind?: OrganizationWorkspaceKind | readonly OrganizationWorkspaceKind[]
  status?: OrganizationWorkspaceStatus
  memberUserId?: string
  /** Only workspaces nobody has visited or run anything in for 90 days ({@link isInactiveWorkspace}). */
  activity?: 'inactive'
}

const workspaceKindFilters = {
  member: isMemberWorkspace,
  managed: and(isNotMemberWorkspace, eq(workspace.managedByOrganization, true)),
  team: and(isNotMemberWorkspace, eq(workspace.managedByOrganization, false)),
} satisfies Record<OrganizationWorkspaceKind, SQL | undefined>

function workspaceKindFilter(kind: OrganizationWorkspaceFilters['kind']): SQL | undefined {
  if (kind === undefined) return undefined
  if (typeof kind === 'string') return workspaceKindFilters[kind]
  return or(...kind.map((each) => workspaceKindFilters[each]))
}

const workspaceStatusFilters = {
  active: isNull(workspace.retiredAt),
  retired: isNotNull(workspace.retiredAt),
  deleted: isNotNull(workspace.retiredAt),
} satisfies Record<OrganizationWorkspaceStatus, SQL>

interface OrganizationWorkspaceRow {
  id: string
  name: string
  memberUserId: string | null
  managedByOrganization: boolean
  retiredAt: Date | null
  isKept: boolean
  archivedAt: Date | null
  memberName: string | null
  memberEmail: string | null
}

function presentOrganizationWorkspace(row: OrganizationWorkspaceRow) {
  const kind: OrganizationWorkspaceKind =
    row.memberUserId !== null || row.retiredAt !== null
      ? 'member'
      : row.managedByOrganization
        ? 'managed'
        : 'team'
  return {
    id: row.id,
    name: row.name,
    kind,
    retiredAt: row.retiredAt,
    /** When the daily sweep deletes it; null while it is active or kept for its member. */
    deletesAt:
      row.retiredAt && (row.archivedAt || !row.isKept)
        ? retiredWorkspaceDeletesAt(row.retiredAt)
        : null,
    archivedAt: row.archivedAt,
    member:
      row.memberUserId !== null && row.memberName !== null && row.memberEmail !== null
        ? { userId: row.memberUserId, name: row.memberName, email: row.memberEmail }
        : null,
  }
}

type OrganizationWorkspace = ReturnType<typeof presentOrganizationWorkspace>

/**
 * `retiredAt` orders retired workspaces and `archivedAt` deleted ones, so pair each with a status
 * whose every row has it: `retired` or `deleted`, and `deleted`.
 */
export type OrganizationWorkspaceListSortBy =
  OrganizationWorkspaceSortBy | 'retiredAt' | 'archivedAt'

const workspaceIdKey = textKey<OrganizationWorkspace>(workspace.id, (row) => row.id)
const workspaceSortKeys = {
  id: [workspaceIdKey],
  name: [textKey<OrganizationWorkspace>(workspace.name, (row) => row.name), workspaceIdKey],
  retiredAt: [
    /** The key reads a `Date`; under the paired status every row has one, so the epoch never appears. */
    timestampKey<OrganizationWorkspace>(workspace.retiredAt, (row) => row.retiredAt ?? new Date(0)),
    workspaceIdKey,
  ],
  archivedAt: [
    timestampKey<OrganizationWorkspace>(
      workspace.archivedAt,
      (row) => row.archivedAt ?? new Date(0)
    ),
    workspaceIdKey,
  ],
} satisfies Record<OrganizationWorkspaceListSortBy, KeysetKey<OrganizationWorkspace>[]>

/**
 * A workspace whose name, or whose member's name or email, matches `search`. The query must
 * left-join `user` on `workspace.member_user_id`. Only for organization admins, who may see who
 * each member workspace belongs to.
 */
export function workspaceOrMemberSearch(search: string | undefined): SQL | undefined {
  if (search === undefined) return undefined
  return or(searchFilter(workspace.name, search), memberSearch(search))
}

/**
 * The organization's workspaces, every kind unless filtered. A search matches the workspace name
 * or the name or email of the member a member workspace belongs to, so an admin can find a
 * member's workspace by who they are.
 */
export async function listOrganizationWorkspaceRecords(
  organizationId: string,
  options: OrganizationListOptions<OrganizationWorkspaceListSortBy> & OrganizationWorkspaceFilters
) {
  const keys = workspaceSortKeys[options.sortBy]
  const rows = await db
    .select({
      id: workspace.id,
      name: workspace.name,
      memberUserId: workspace.memberUserId,
      managedByOrganization: workspace.managedByOrganization,
      retiredAt: workspace.retiredAt,
      isKept: keptForMember,
      archivedAt: workspace.archivedAt,
      memberName: user.name,
      memberEmail: user.email,
    })
    .from(workspace)
    .leftJoin(user, eq(user.id, workspace.memberUserId))
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        options.status === 'deleted'
          ? isNotNull(workspace.archivedAt)
          : isNull(workspace.archivedAt),
        workspaceKindFilter(options.kind),
        options.status ? workspaceStatusFilters[options.status] : undefined,
        options.memberUserId ? eq(workspace.memberUserId, options.memberUserId) : undefined,
        options.activity === 'inactive'
          ? isInactiveWorkspace(inactiveWorkspaceCutoff())
          : undefined,
        workspaceOrMemberSearch(options.search),
        resumeKeyset(keys, options.cursorKeys, options.sortOrder)
      )
    )
    .orderBy(...listOrderBy(keysetColumns(keys), options.sortOrder))
    .limit(options.limit + 1)
  return keysetPage(keys, rows.map(presentOrganizationWorkspace), options.limit)
}

/**
 * Whether the organization has any member workspace to show an administrator, retired and deleted
 * ones included, and any active one. A member workspace archived without being retired has no
 * report and counts as neither.
 */
export async function readOrganizationMemberWorkspacePresence(
  organizationId: string
): Promise<{ any: boolean; active: boolean }> {
  const [row] = await db
    .select({ retiredAt: workspace.retiredAt })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        or(isNull(workspace.archivedAt), isNotNull(workspace.retiredAt)),
        isMemberWorkspace
      )
    )
    .orderBy(sql`${workspace.retiredAt} is not null`)
    .limit(1)
  return { any: row !== undefined, active: row !== undefined && row.retiredAt === null }
}

/** Expiration is projected without mutating invitations during a read. */
const invitationStatus = sql<InvitationStatus>`case when ${invitation.status} = 'pending' and ${invitation.expiresAt} <= now() then 'expired' else ${invitation.status}::text end`
const invitationSelection = {
  id: invitation.id,
  organizationId: invitation.organizationId,
  email: invitation.email,
  role: invitation.role,
  seatClass: invitation.seatClass,
  kind: invitation.kind,
  membershipIntent: invitation.membershipIntent,
  status: invitationStatus,
  createdAt: invitation.createdAt,
  expiresAt: invitation.expiresAt,
}
type InvitationRow = { id: string; email: string; createdAt: Date }
const invitationSortKeys = {
  email: textKey<InvitationRow>(invitation.email, (row) => row.email),
  createdAt: timestampKey<InvitationRow>(invitation.createdAt, (row) => row.createdAt),
} satisfies Record<OrganizationInvitationSortBy, KeysetKey<InvitationRow>>

export async function listOrganizationInvitationRecords(
  organizationId: string,
  options: OrganizationListOptions<OrganizationInvitationSortBy> & { status?: InvitationStatus }
) {
  const keys = [
    invitationSortKeys[options.sortBy],
    textKey<InvitationRow>(invitation.id, (row) => row.id),
  ]
  const rows = await db
    .select(invitationSelection)
    .from(invitation)
    .where(
      and(
        eq(invitation.organizationId, organizationId),
        searchFilter(invitation.email, options.search),
        options.status ? eq(invitationStatus, options.status) : undefined,
        resumeKeyset(keys, options.cursorKeys, options.sortOrder)
      )
    )
    .orderBy(...listOrderBy(keysetColumns(keys), options.sortOrder))
    .limit(options.limit + 1)
  return keysetPage(keys, rows, options.limit)
}

export async function requireOrganizationInvitationRecord(
  organizationId: string,
  invitationId: string
) {
  const [row] = await db
    .select(invitationSelection)
    .from(invitation)
    .where(and(eq(invitation.organizationId, organizationId), eq(invitation.id, invitationId)))
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Invitation not found')
  return row
}

/** Includes retained archived grants without exposing workspaces moved to another organization. */
export async function listOrganizationInvitationWorkspaceRecords(
  organizationId: string,
  invitationId: string,
  options: OrganizationListOptions<OrganizationWorkspaceSortBy>
) {
  type InvitationWorkspaceRow = { id: string; name: string }
  const idKey = textKey<InvitationWorkspaceRow>(workspace.id, (row) => row.id)
  const keys =
    options.sortBy === 'id'
      ? [idKey]
      : [textKey<InvitationWorkspaceRow>(workspace.name, (row) => row.name), idKey]
  const rows = await db
    .select({
      id: workspace.id,
      name: workspace.name,
      permission: invitationWorkspaceGrant.permission,
      archivedAt: workspace.archivedAt,
    })
    .from(invitationWorkspaceGrant)
    .innerJoin(invitation, eq(invitation.id, invitationWorkspaceGrant.invitationId))
    .innerJoin(workspace, eq(workspace.id, invitationWorkspaceGrant.workspaceId))
    .where(
      and(
        eq(invitation.organizationId, organizationId),
        eq(invitationWorkspaceGrant.invitationId, invitationId),
        eq(workspace.organizationId, organizationId),
        searchFilter(workspace.name, options.search),
        resumeKeyset(keys, options.cursorKeys, options.sortOrder)
      )
    )
    .orderBy(...listOrderBy(keysetColumns(keys), options.sortOrder))
    .limit(options.limit + 1)
  return keysetPage(keys, rows, options.limit)
}
