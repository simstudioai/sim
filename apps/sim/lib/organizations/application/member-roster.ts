import { db } from '@sim/db'
import {
  foldedEmail,
  invitation,
  invitationWorkspaceGrant,
  member,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { compareStrings } from '@sim/utils/string'
import {
  and,
  asc,
  count,
  countDistinct,
  eq,
  gt,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import type { SelectedFields } from 'drizzle-orm/pg-core'
import { type CursorKey, searchFilter } from '@/lib/api/list-query'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type {
  OrganizationRoster,
  RosterMember,
  RosterWorkspaceAccess,
} from '@/lib/organizations/application/member-roster-schema'
import { memberSearch } from '@/lib/organizations/queries'
import {
  capabilityRefusal,
  isOrganizationCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { listDirectoryManagedMemberIds } from '@/ee/scim/lib/managed-membership'

/** permission-group-exempt: members are checked below; admins retain access to manage the directory setting. */
export const readOrganizationRosterOperation = defineOrganizationOperation({
  id: 'organization.members.roster',
  contentDelivery: 'none',
  minimumRole: 'member',
  capability: 'none',
  principalKinds: ['session', 'organization_delegated'],
  delegationAudience: 'sim:settings',
  delegatedServices: ['copilot'],
})

interface ReadOrganizationRosterInput {
  organizationId: string
  /**
   * Reads one page of people (members and, for admins, outside collaborators) in email order.
   * Absent reads the whole roster, as the Assistant settings tools do.
   */
  limit?: number
  /** The `[email]` keyset of the last person on the previous page. */
  cursorKeys?: CursorKey[]
  /** Matches a person's or invitee's name or email. */
  search?: string
}

type OrganizationRosterResult = OrganizationRoster & {
  nextCursorKeys: CursorKey[] | null
}

/** Byte-order email, so the SQL order and the cursor agree with {@link compareStrings}. */
const emailOrder = sql<string>`${user.email} COLLATE "C"`

function liveOrganizationWorkspace(organizationId: string) {
  return and(
    eq(workspace.id, permissions.entityId),
    eq(workspace.organizationId, organizationId),
    isNull(workspace.archivedAt)
  )
}

/** A team workspace: neither a member's own nor retired when its member left. */
const isTeamWorkspace = sql<boolean>`(${workspace.memberUserId} is null and ${workspace.retiredAt} is null)`

function readAfterEmail(cursorKeys: CursorKey[] | undefined): string | undefined {
  if (!cursorKeys) return undefined
  const [email] = cursorKeys
  if (cursorKeys.length !== 1 || typeof email !== 'string')
    throw new OrchestrationError('validation', 'cursor does not match the roster order')
  return email
}

interface PageWindow {
  limit?: number
  afterEmail?: string
  search?: string
}

function windowFilter(window: PageWindow): SQL | undefined {
  return and(
    memberSearch(window.search),
    window.afterEmail === undefined ? undefined : gt(emailOrder, window.afterEmail)
  )
}

function readMemberRows(organizationId: string, window: PageWindow) {
  const query = db
    .select({
      memberId: member.id,
      userId: member.userId,
      role: member.role,
      createdAt: member.createdAt,
      name: user.name,
      email: user.email,
      image: user.image,
      suspendedAt: user.suspendedAt,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(and(eq(member.organizationId, organizationId), windowFilter(window)))
    .orderBy(asc(emailOrder))
  return window.limit === undefined ? query : query.limit(window.limit + 1)
}

/**
 * Selects `fields` over the grants of outside collaborators, people holding a grant on a live
 * workspace of the organization without being its members, one row per grant.
 */
function selectOutsideCollaboratorGrants<TSelection extends SelectedFields>(
  organizationId: string,
  fields: TSelection,
  filter: SQL | undefined
) {
  return db
    .select(fields)
    .from(permissions)
    .innerJoin(workspace, liveOrganizationWorkspace(organizationId))
    .innerJoin(user, eq(permissions.userId, user.id))
    .leftJoin(member, and(eq(member.userId, user.id), eq(member.organizationId, organizationId)))
    .where(and(eq(permissions.entityType, 'workspace'), isNull(member.id), filter))
}

function readExternalRows(organizationId: string, window: PageWindow) {
  const query = selectOutsideCollaboratorGrants(
    organizationId,
    {
      userId: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      suspendedAt: user.suspendedAt,
      createdAt: sql<Date>`min(${permissions.createdAt})`.mapWith(permissions.createdAt),
    },
    windowFilter(window)
  )
    .groupBy(user.id)
    .orderBy(asc(emailOrder))
  return window.limit === undefined ? query : query.limit(window.limit + 1)
}

/** Everyone the roster lists for `search`, across pages: members, and outside collaborators. */
async function countRosterPeople(
  organizationId: string,
  includeExternal: boolean,
  search: string | undefined
) {
  const [members, externals] = await Promise.all([
    db
      .select({ value: count() })
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .where(and(eq(member.organizationId, organizationId), memberSearch(search))),
    includeExternal
      ? selectOutsideCollaboratorGrants(
          organizationId,
          { value: countDistinct(permissions.userId) },
          memberSearch(search)
        )
      : Promise.resolve([{ value: 0 }]),
  ])
  return (members[0]?.value ?? 0) + (externals[0]?.value ?? 0)
}

/**
 * Sections beyond the team workspaces: member workspaces shared with someone other than their
 * member, or offered by a pending invitation, so an admin can see and manage those grants.
 */
async function readSharedWorkspaces(organizationId: string, now: Date) {
  const [granted, offered] = await Promise.all([
    db
      .selectDistinct({ id: workspace.id, name: workspace.name })
      .from(permissions)
      .innerJoin(workspace, liveOrganizationWorkspace(organizationId))
      .where(
        and(
          eq(permissions.entityType, 'workspace'),
          sql`not ${isTeamWorkspace}`,
          sql`${permissions.userId} is distinct from ${workspace.memberUserId}`
        )
      ),
    db
      .selectDistinct({ id: workspace.id, name: workspace.name })
      .from(invitationWorkspaceGrant)
      .innerJoin(invitation, eq(invitation.id, invitationWorkspaceGrant.invitationId))
      .innerJoin(
        workspace,
        and(
          eq(workspace.id, invitationWorkspaceGrant.workspaceId),
          eq(workspace.organizationId, organizationId),
          isNull(workspace.archivedAt)
        )
      )
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, 'pending'),
          gt(invitation.expiresAt, now),
          sql`not ${isTeamWorkspace}`
        )
      ),
  ])
  const byId = new Map<string, string>()
  for (const row of [...granted, ...offered]) byId.set(row.id, row.name)
  return byId
}

/**
 * Pending, unexpired invitations matching `search`. Expiry is filtered here rather than written,
 * so a read never flips `status`: a lapsed row stays `pending` until a new invitation to the same
 * person replaces it, and readers that decide whether one blocks or holds a seat check `expiresAt`.
 */
async function readPendingInvitations(
  organizationId: string,
  search: string | undefined,
  now: Date
) {
  /** Two accounts can fold to one address; each invitation names one of them, the oldest. */
  const rows = await db
    .selectDistinctOn([invitation.id], {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      kind: invitation.kind,
      membershipIntent: invitation.membershipIntent,
      createdAt: invitation.createdAt,
      expiresAt: invitation.expiresAt,
      inviteeName: user.name,
      inviteeImage: user.image,
    })
    .from(invitation)
    .leftJoin(user, eq(foldedEmail(user.email), foldedEmail(invitation.email)))
    .where(
      and(
        eq(invitation.organizationId, organizationId),
        eq(invitation.status, 'pending'),
        gt(invitation.expiresAt, now),
        search === undefined
          ? undefined
          : or(searchFilter(invitation.email, search), searchFilter(user.name, search))
      )
    )
    .orderBy(asc(invitation.id), asc(user.createdAt), asc(user.id))
  rows.sort(
    (left, right) =>
      left.createdAt.getTime() - right.createdAt.getTime() || compareStrings(left.id, right.id)
  )

  const ids = rows.map((row) => row.id)
  const grants =
    ids.length > 0
      ? await db
          .select({
            invitationId: invitationWorkspaceGrant.invitationId,
            workspaceId: invitationWorkspaceGrant.workspaceId,
            permission: invitationWorkspaceGrant.permission,
            workspaceName: workspace.name,
          })
          .from(invitationWorkspaceGrant)
          .leftJoin(
            workspace,
            and(
              eq(workspace.id, invitationWorkspaceGrant.workspaceId),
              eq(workspace.organizationId, organizationId),
              isNull(workspace.archivedAt)
            )
          )
          .where(inArray(invitationWorkspaceGrant.invitationId, ids))
      : []

  const grantsByInvitation = new Map<string, RosterWorkspaceAccess[]>()
  for (const row of grants) {
    const list = grantsByInvitation.get(row.invitationId) ?? []
    list.push({
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName ?? 'Workspace',
      permission: row.permission,
      /** A pending invitee holds no row yet, so nothing is inherited. */
      roleSource: 'explicit',
      isBilledAccount: false,
    })
    grantsByInvitation.set(row.invitationId, list)
  }

  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    role: row.membershipIntent === 'external' ? 'external' : row.role,
    kind: row.kind,
    membershipIntent: row.membershipIntent,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    inviteeName: row.inviteeName,
    inviteeImage: row.inviteeImage,
    workspaces: grantsByInvitation.get(row.id) ?? [],
  }))
}

interface WorkspaceAccessEntry {
  access: RosterWorkspaceAccess
  isTeam: boolean
}

/** Explicit grants on the organization's live workspaces, for `userIds` or everyone. */
async function readWorkspaceAccess(organizationId: string, userIds: string[] | undefined) {
  const byUser = new Map<string, WorkspaceAccessEntry[]>()
  if (userIds?.length === 0) return byUser
  const rows = await db
    .select({
      userId: permissions.userId,
      workspaceId: permissions.entityId,
      permission: permissions.permissionType,
      workspaceName: workspace.name,
      ownerId: workspace.ownerId,
      billedAccountUserId: workspace.billedAccountUserId,
      isTeam: isTeamWorkspace,
    })
    .from(permissions)
    .innerJoin(workspace, liveOrganizationWorkspace(organizationId))
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        userIds === undefined ? undefined : inArray(permissions.userId, userIds)
      )
    )
  for (const row of rows) {
    const list = byUser.get(row.userId) ?? []
    list.push({
      isTeam: row.isTeam,
      access: {
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        permission: row.permission,
        roleSource: row.ownerId === row.userId ? 'owner' : 'explicit',
        isBilledAccount: row.billedAccountUserId === row.userId,
      },
    })
    byUser.set(row.userId, list)
  }
  return byUser
}

/**
 * The organization's people for its member settings: members, and for owners and admins also
 * outside collaborators, pending invitations, and the workspaces the sections are built from.
 *
 * With `limit` it reads one email-ordered page of people and only their grants; invitations,
 * workspaces and `memberTotal` come on the first page only. Without it, the whole roster. Either
 * way a read never writes.
 */
export const readOrganizationRoster: OperationUseCase<
  typeof readOrganizationRosterOperation,
  ReadOrganizationRosterInput,
  OrganizationRosterResult
> = {
  operation: readOrganizationRosterOperation,
  async execute({ principal, input }) {
    const callerMembership = await authorizeOrganizationOperation(
      principal,
      readOrganizationRosterOperation,
      input
    )
    const { organizationId } = callerMembership
    const isAdmin = isOrgAdminRole(callerMembership.role)
    if (
      !isAdmin &&
      (await isOrganizationCapabilityWithheld(
        organizationId,
        callerMembership.userId,
        'organization.member_directory'
      ))
    )
      throw new OrchestrationError('forbidden', capabilityRefusal('organization.member_directory'))

    const window: PageWindow = {
      limit: input.limit,
      afterEmail: readAfterEmail(input.cursorKeys),
      search: input.search,
    }
    const isPaged = window.limit !== undefined
    const isFirstPage = window.afterEmail === undefined
    const now = new Date()

    const [memberRows, externalRows] = await Promise.all([
      readMemberRows(organizationId, window),
      isAdmin ? readExternalRows(organizationId, window) : Promise.resolve([]),
    ])
    /** Each source is cut to `limit + 1`, so their merge holds every person of the page. */
    const people = [
      ...memberRows.map((row) => ({ ...row, kind: 'member' as const })),
      ...externalRows.map((row) => ({ ...row, kind: 'external' as const })),
    ].sort((left, right) => compareStrings(left.email, right.email))
    const hasMore = window.limit !== undefined && people.length > window.limit
    const page = hasMore ? people.slice(0, window.limit) : people
    const lastPerson = page.at(-1)
    const nextCursorKeys = hasMore && lastPerson ? [lastPerson.email] : null

    const pageUserIds = isPaged ? page.map((person) => person.userId) : undefined
    const [
      memberTotal,
      orgWorkspaces,
      sharedWorkspaces,
      accessByUser,
      directoryManagedIds,
      pendingInvitations,
    ] = await Promise.all([
      isPaged && isFirstPage
        ? countRosterPeople(organizationId, isAdmin, window.search)
        : undefined,
      isAdmin && isFirstPage
        ? db
            .select({
              id: workspace.id,
              name: workspace.name,
              ownerId: workspace.ownerId,
              billedAccountUserId: workspace.billedAccountUserId,
            })
            .from(workspace)
            .where(
              and(
                eq(workspace.organizationId, organizationId),
                isNull(workspace.archivedAt),
                isNull(workspace.memberUserId),
                isNull(workspace.retiredAt)
              )
            )
        : [],
      isAdmin && isFirstPage
        ? readSharedWorkspaces(organizationId, now)
        : new Map<string, string>(),
      isAdmin ? readWorkspaceAccess(organizationId, pageUserIds) : new Map(),
      isAdmin
        ? listDirectoryManagedMemberIds(
            organizationId,
            pageUserIds && [...pageUserIds, callerMembership.userId]
          )
        : new Set<string>(),
      isAdmin && isFirstPage ? readPendingInvitations(organizationId, window.search, now) : [],
    ])

    /**
     * An admin's team-workspace access is carried once, on `workspaces[].team`, rather than copied
     * into every admin entry; their own list keeps only what the role does not give them.
     */
    const members = page.map((person): RosterMember => {
      const access: WorkspaceAccessEntry[] = accessByUser.get(person.userId) ?? []
      if (person.kind === 'external') {
        return {
          memberId: `external-${person.userId}`,
          userId: person.userId,
          role: 'external',
          createdAt: person.createdAt.toISOString(),
          name: person.name,
          email: person.email,
          image: person.image,
          suspendedAt: person.suspendedAt?.toISOString() ?? null,
          workspaces: access.map((entry) => entry.access),
        }
      }
      const isTeamWorkspaceAdmin = isOrgAdminRole(person.role)
      return {
        memberId: person.memberId,
        userId: person.userId,
        role: person.role === 'owner' ? 'owner' : person.role === 'admin' ? 'admin' : 'member',
        createdAt: person.createdAt.toISOString(),
        name: person.name,
        email: person.email,
        image: person.image,
        suspendedAt: person.suspendedAt?.toISOString() ?? null,
        ...(isAdmin ? { isRoleDirectoryManaged: directoryManagedIds.has(person.userId) } : {}),
        isTeamWorkspaceAdmin,
        workspaces: access
          .filter((entry) => !isTeamWorkspaceAdmin || !entry.isTeam)
          .map((entry) => entry.access),
      }
    })

    return {
      members,
      pendingInvitations,
      workspaces: [
        ...orgWorkspaces.map((ws) => ({
          id: ws.id,
          name: ws.name,
          team: { ownerId: ws.ownerId, billedAccountUserId: ws.billedAccountUserId },
        })),
        ...[...sharedWorkspaces].map(([id, name]) => ({ id, name })),
      ],
      viewer: {
        role: callerMembership.role,
        ...(isAdmin
          ? { isRoleDirectoryManaged: directoryManagedIds.has(callerMembership.userId) }
          : {}),
      },
      memberTotal,
      nextCursorKeys,
    }
  },
}
