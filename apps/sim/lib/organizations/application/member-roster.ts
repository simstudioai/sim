import type { Principal } from '@sim/auth/principal'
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
import { omit } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import {
  and,
  asc,
  count,
  countDistinct,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { type CursorKey, searchFilter } from '@/lib/api/list-query'
import { authorizeOrganizationAttempt } from '@/lib/core/application/attempt-authorization'
import type { OperationUseCase } from '@/lib/core/application/operation'
import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import {
  defineOrganizationOperation,
  type OrganizationOperation,
} from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type OrganizationRoster,
  type RosterMember,
  type RosterMemberDetail,
  rosterMemberWorkspaceAccess,
  type RosterWorkspaceAccess,
} from '@/lib/organizations/application/member-roster-schema'
import { memberSearch } from '@/lib/organizations/queries'
import {
  capabilityRefusal,
  isOrganizationCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { listDirectoryManagedMemberIds } from '@/lib/scim/managed-membership'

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

/** permission-group-exempt: one person of the roster, under the roster's own policy. */
export const readOrganizationRosterMemberOperation = defineOrganizationOperation({
  id: 'organization.members.read',
  minimumRole: 'member',
  capability: 'none',
  principalKinds: ['session'],
})

interface ReadOrganizationRosterInput {
  organizationId: string
  /**
   * Reads one page of people (members and, for admins, outside collaborators) in name order.
   * Absent reads the whole roster, as the Assistant settings tools do.
   */
  limit?: number
  /** The `[name, email]` keyset of the last person on the previous page. */
  cursorKeys?: CursorKey[]
  /** Matches a person's or invitee's name or email. */
  search?: string
  /**
   * Only the people who can open this workspace, and the invitations offering it. Organization
   * owners and admins only.
   */
  workspaceId?: string
}

type OrganizationRosterResult = OrganizationRoster & {
  nextCursorKeys: CursorKey[] | null
}

/**
 * Byte-order name as the roster shows it (the email for someone with none), then email, so the SQL
 * order and the cursor agree with {@link comparePeople}.
 */
const nameOrder = sql<string>`coalesce(nullif(${user.name}, ''), ${user.email}) COLLATE "C"`
const emailOrder = sql<string>`${user.email} COLLATE "C"`

interface RosterCursor {
  name: string
  email: string
}

/**
 * `COLLATE "C"` compares UTF-8 bytes. JavaScript's `<` compares UTF-16 units, which disagrees once a
 * name has a character beyond the basic plane (an emoji) and the page slice would drop someone.
 */
function compareBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right))
}

/** The roster's order, matching {@link nameOrder} then {@link emailOrder}. */
function comparePeople(left: { name: string; email: string }, right: typeof left): number {
  return (
    compareBytes(left.name || left.email, right.name || right.email) ||
    compareBytes(left.email, right.email)
  )
}

function liveOrganizationWorkspace(organizationId: string) {
  return and(
    eq(workspace.id, permissions.entityId),
    eq(workspace.organizationId, organizationId),
    isNull(workspace.archivedAt)
  )
}

/** A team workspace: neither a member's own nor retired when its member left. */
const isTeamWorkspace = sql<boolean>`(${workspace.memberUserId} is null and ${workspace.retiredAt} is null)`

async function readAfter(
  organizationId: string,
  cursorKeys: CursorKey[] | undefined
): Promise<RosterCursor | undefined> {
  if (!cursorKeys) return undefined
  const [legacyEmail] = cursorKeys
  /**
   * A cursor from a tab opened when the roster was ordered by email alone: it resumes after that
   * person's place in the name-then-email order instead of failing. The cursor is unsigned, so the
   * name is read only for someone this roster lists (a member, or a holder of a grant on one of
   * the organization's live workspaces); anyone else resumes at the email. Remove after the next
   * release.
   */
  if (cursorKeys.length === 1 && typeof legacyEmail === 'string') {
    const [person] = await db
      .select({ name: user.name })
      .from(user)
      .where(
        and(
          eq(user.email, legacyEmail),
          or(
            exists(
              db
                .select({ id: member.id })
                .from(member)
                .where(and(eq(member.userId, user.id), eq(member.organizationId, organizationId)))
            ),
            exists(
              db
                .select({ id: permissions.id })
                .from(permissions)
                .innerJoin(workspace, liveOrganizationWorkspace(organizationId))
                .where(
                  and(eq(permissions.userId, user.id), eq(permissions.entityType, 'workspace'))
                )
            )
          )
        )
      )
      .limit(1)
    return { name: person?.name || legacyEmail, email: legacyEmail }
  }
  const [name, email] = cursorKeys
  if (cursorKeys.length !== 2 || typeof name !== 'string' || typeof email !== 'string')
    throw new OrchestrationError('validation', 'cursor does not match the roster order')
  return { name, email }
}

interface ScopedWorkspace {
  id: string
  name: string
  ownerId: string
  billedAccountUserId: string
  isTeam: boolean
}

interface PageWindow {
  limit?: number
  after?: RosterCursor
  search?: string
  /** Only this person. */
  userId?: string
  workspace?: ScopedWorkspace
}

/** Who can open a workspace: its grantees, and on a team workspace every owner and admin. */
function canOpenWorkspace(scoped: ScopedWorkspace): SQL | undefined {
  const granted = exists(
    db
      .select({ userId: permissions.userId })
      .from(permissions)
      .where(
        and(
          eq(permissions.entityType, 'workspace'),
          eq(permissions.entityId, scoped.id),
          eq(permissions.userId, user.id)
        )
      )
  )
  return scoped.isTeam ? or(granted, inArray(member.role, ['owner', 'admin'])) : granted
}

function windowFilter(window: PageWindow): SQL | undefined {
  return and(
    memberSearch(window.search),
    window.after === undefined
      ? undefined
      : sql`(${nameOrder}, ${emailOrder}) > (${window.after.name}, ${window.after.email})`,
    window.userId === undefined ? undefined : eq(user.id, window.userId),
    window.workspace === undefined ? undefined : canOpenWorkspace(window.workspace)
  )
}

/**
 * Whether a pending invitation gives access to a workspace: a grant on it, or, on a team workspace,
 * joining as an admin of either invitation kind, who administers every team workspace.
 */
function offersWorkspace(
  invitation: { role: string; workspaces: RosterWorkspaceAccess[] },
  scoped: ScopedWorkspace
): boolean {
  if (invitation.workspaces.some((grant) => grant.workspaceId === scoped.id)) return true
  return scoped.isTeam && invitation.role === 'admin'
}

/** A live workspace of the organization, retired ones included, or undefined. */
async function readScopedWorkspace(
  organizationId: string,
  workspaceId: string
): Promise<ScopedWorkspace | undefined> {
  const [row] = await db
    .select({
      id: workspace.id,
      name: workspace.name,
      ownerId: workspace.ownerId,
      billedAccountUserId: workspace.billedAccountUserId,
      isTeam: isTeamWorkspace,
    })
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        isNull(workspace.archivedAt)
      )
    )
    .limit(1)
  return row
}

function readMemberRows(organizationId: string, window: PageWindow) {
  const query = db
    .select({
      memberId: member.id,
      userId: member.userId,
      role: member.role,
      seatClass: member.seatClass,
      createdAt: member.createdAt,
      name: user.name,
      email: user.email,
      image: user.image,
      suspendedAt: user.suspendedAt,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(and(eq(member.organizationId, organizationId), windowFilter(window)))
    .orderBy(asc(nameOrder), asc(emailOrder))
  return window.limit === undefined ? query : query.limit(window.limit + 1)
}

/** People holding a grant on a live workspace of the organization without being its members. */
function readExternalRows(organizationId: string, window: PageWindow) {
  const query = db
    .select({
      userId: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      suspendedAt: user.suspendedAt,
      createdAt: sql<Date>`min(${permissions.createdAt})`.mapWith(permissions.createdAt),
    })
    .from(permissions)
    .innerJoin(workspace, liveOrganizationWorkspace(organizationId))
    .innerJoin(user, eq(permissions.userId, user.id))
    .leftJoin(member, and(eq(member.userId, user.id), eq(member.organizationId, organizationId)))
    .where(and(eq(permissions.entityType, 'workspace'), isNull(member.id), windowFilter(window)))
    .groupBy(user.id)
    .orderBy(asc(nameOrder), asc(emailOrder))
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
      ? db
          .select({ value: countDistinct(permissions.userId) })
          .from(permissions)
          .innerJoin(workspace, liveOrganizationWorkspace(organizationId))
          .innerJoin(user, eq(permissions.userId, user.id))
          .leftJoin(
            member,
            and(eq(member.userId, permissions.userId), eq(member.organizationId, organizationId))
          )
          .where(
            and(eq(permissions.entityType, 'workspace'), isNull(member.id), memberSearch(search))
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
      seatClass: invitation.seatClass,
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
    seatClass: row.seatClass,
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
      retiredAt: workspace.retiredAt,
      memberUserId: workspace.memberUserId,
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
        ...(row.retiredAt ? { isRetired: true } : {}),
        ...(row.memberUserId === row.userId ? { isOwnMemberWorkspace: true } : {}),
      },
    })
    byUser.set(row.userId, list)
  }
  return byUser
}

/** Any member may read the roster, unless their permission group withholds the member directory. */
async function authorizeRosterRead(
  principal: Principal,
  operation: OrganizationOperation,
  input: { organizationId: string }
): Promise<OrganizationMembershipContext> {
  const callerMembership = await authorizeOrganizationAttempt(principal, operation, input)
  if (
    !isOrgAdminRole(callerMembership.role) &&
    (await isOrganizationCapabilityWithheld(
      callerMembership.organizationId,
      callerMembership.grants ? callerMembership.userId : null,
      'organization.member_directory'
    ))
  )
    throw new OrchestrationError('forbidden', capabilityRefusal('organization.member_directory'))
  return callerMembership
}

/** The team workspaces every owner and admin administers by role. */
function readTeamWorkspaces(organizationId: string) {
  return db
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
}

interface RosterReadInput extends ReadOrganizationRosterInput {
  /** Only this person; their invitations are not read. */
  userId?: string
}

async function readRoster(
  callerMembership: OrganizationMembershipContext,
  input: RosterReadInput
): Promise<OrganizationRosterResult> {
  const { organizationId } = callerMembership
  const isAdmin = isOrgAdminRole(callerMembership.role)
  let scopedWorkspace: ScopedWorkspace | undefined
  if (input.workspaceId !== undefined) {
    if (!isAdmin)
      throw new OrchestrationError(
        'forbidden',
        'Only organization admins can list who is in a workspace'
      )
    scopedWorkspace = await readScopedWorkspace(organizationId, input.workspaceId)
    if (!scopedWorkspace) throw new OrchestrationError('not_found', 'Workspace not found')
  }

  const window: PageWindow = {
    limit: input.limit,
    after: await readAfter(organizationId, input.cursorKeys),
    search: input.search,
    userId: input.userId,
    workspace: scopedWorkspace,
  }
  const isPaged = window.limit !== undefined
  const isFirstPage = window.after === undefined
  const isScoped = input.userId !== undefined || scopedWorkspace !== undefined
  const now = new Date()

  const [memberRows, externalRows] = await Promise.all([
    readMemberRows(organizationId, window),
    isAdmin ? readExternalRows(organizationId, window) : Promise.resolve([]),
  ])
  /** Each source is cut to `limit + 1`, so their merge holds every person of the page. */
  const people = [
    ...memberRows.map((row) => ({ ...row, kind: 'member' as const })),
    ...externalRows.map((row) => ({ ...row, kind: 'external' as const })),
  ].sort(comparePeople)
  const hasMore = window.limit !== undefined && people.length > window.limit
  const page = hasMore ? people.slice(0, window.limit) : people
  const lastPerson = page.at(-1)
  const nextCursorKeys =
    hasMore && lastPerson ? [lastPerson.name || lastPerson.email, lastPerson.email] : null

  const pageUserIds = isPaged || isScoped ? page.map((person) => person.userId) : undefined
  const [
    memberTotal,
    teamWorkspaces,
    sharedWorkspaces,
    accessByUser,
    directoryManagedIds,
    pendingInvitations,
  ] = await Promise.all([
    isPaged && isFirstPage && !isScoped
      ? countRosterPeople(organizationId, isAdmin, window.search)
      : undefined,
    isAdmin && isFirstPage && !scopedWorkspace ? readTeamWorkspaces(organizationId) : [],
    isAdmin && isFirstPage && !isScoped
      ? readSharedWorkspaces(organizationId, now)
      : new Map<string, string>(),
    isAdmin ? readWorkspaceAccess(organizationId, pageUserIds) : new Map(),
    isAdmin
      ? listDirectoryManagedMemberIds(
          organizationId,
          pageUserIds && [...pageUserIds, callerMembership.userId]
        )
      : new Set<string>(),
    isAdmin && isFirstPage && input.userId === undefined
      ? readPendingInvitations(organizationId, window.search, now).then((invitations) =>
          scopedWorkspace
            ? invitations.filter((invitation) => offersWorkspace(invitation, scopedWorkspace))
            : invitations
        )
      : [],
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
      seatClass: person.seatClass,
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

  const team = (ws: Omit<ScopedWorkspace, 'isTeam'>) => ({
    ownerId: ws.ownerId,
    billedAccountUserId: ws.billedAccountUserId,
  })
  return {
    members,
    pendingInvitations,
    workspaces: scopedWorkspace
      ? [
          {
            id: scopedWorkspace.id,
            name: scopedWorkspace.name,
            ...(scopedWorkspace.isTeam ? { team: team(scopedWorkspace) } : {}),
          },
        ]
      : [
          ...teamWorkspaces.map((ws) => ({ id: ws.id, name: ws.name, team: team(ws) })),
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
}

/**
 * The organization's people for its member settings: members, and for owners and admins also
 * outside collaborators, pending invitations, and the workspaces they can open.
 *
 * With `limit` it reads one name-ordered page of people and only their grants; invitations,
 * workspaces and `memberTotal` come on the first page only. Without it, the whole roster. With
 * `workspaceId`, only that workspace's people and invitations, without `memberTotal`. Either way
 * a read never writes.
 */
export const readOrganizationRoster: OperationUseCase<
  typeof readOrganizationRosterOperation,
  ReadOrganizationRosterInput,
  OrganizationRosterResult
> = {
  operation: readOrganizationRosterOperation,
  async execute({ principal, input }) {
    const callerMembership = await authorizeRosterRead(
      principal,
      readOrganizationRosterOperation,
      input
    )
    return readRoster(callerMembership, input)
  },
}

/**
 * One person of the roster and every workspace they can open, read the way the roster reads
 * them, so a reader who cannot see them on the roster cannot see them here either.
 */
export const readOrganizationRosterMember: OperationUseCase<
  typeof readOrganizationRosterMemberOperation,
  { organizationId: string; userId: string },
  RosterMemberDetail
> = {
  operation: readOrganizationRosterMemberOperation,
  async execute({ principal, input }) {
    const callerMembership = await authorizeRosterRead(
      principal,
      readOrganizationRosterMemberOperation,
      input
    )
    const roster = await readRoster(callerMembership, {
      organizationId: input.organizationId,
      userId: input.userId,
    })
    const [person] = roster.members
    if (!person) throw new OrchestrationError('not_found', 'Member not found')
    return {
      member: omit(person, ['workspaces']),
      workspaces: rosterMemberWorkspaceAccess(person, roster.workspaces).sort((left, right) =>
        compareStrings(left.workspaceName.toLowerCase(), right.workspaceName.toLowerCase())
      ),
      teamWorkspaces: roster.workspaces.flatMap((ws) =>
        ws.team ? [{ id: ws.id, name: ws.name }] : []
      ),
    }
  },
}
