import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { mapSettledWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import type {
  OrganizationPlanSeatsResponse,
  OrganizationRoster,
  RosterMember,
  RosterPendingInvitation,
  RosterWorkspaceAccess,
} from '@/lib/api/contracts/organization'
import { workspaceRoleLockReason } from '@/lib/workspaces/permissions/role-lock'
import { plural } from '@/app/(product)/_lib/shared/plural'

type OrganizationRole = RosterMember['role']
type PlanSeats = OrganizationPlanSeatsResponse['data']
export type WorkspacePermission = RosterWorkspaceAccess['permission']

/** Assignable roles, the default first. */
export const ORGANIZATION_ROLE_OPTIONS = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
] as const

export const ORGANIZATION_ROLE_LABELS = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  external: 'External',
}

/** Narrows a picked organization role, so an unknown value changes nothing. */
export function isAssignableOrganizationRole(value: string): value is 'member' | 'admin' {
  return value === 'member' || value === 'admin'
}

/** A workspace's access levels, the default for an invite in the middle. */
export const WORKSPACE_ROLE_OPTIONS = [
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
  { value: 'admin', label: 'Admin' },
] as const

export const WORKSPACE_ROLE_LABELS: Record<WorkspacePermission, string> = {
  read: 'Read',
  write: 'Write',
  admin: 'Admin',
}

/** Narrows a picked workspace access level, so an unknown value changes nothing. */
export function isWorkspacePermission(value: string): value is WorkspacePermission {
  return value === 'read' || value === 'write' || value === 'admin'
}

export interface MemberRowModel {
  key: string
  /** The path parameter of `DELETE members/[memberId]`, whatever that parameter's name suggests. */
  userId: string
  name: string
  email: string
  image?: string
  role: OrganizationRole
  /** Their directory deactivated them; they keep their row until they are removed. */
  deactivated: boolean
  isSelf: boolean
  canEditRole: boolean
  /** Why the role cannot change here, such as the directory owning it; null when it can. */
  roleLockReason: string | null
  canRemove: boolean
  canManageCredits: boolean
  canTransfer: boolean
}

export interface InvitationRowModel {
  key: string
  id: string
  name: string
  email: string
  image?: string
  role: 'admin' | 'member'
  isExternal: boolean
}

export interface WorkspaceMemberRowModel extends MemberRowModel {
  permission: WorkspacePermission
  /** Why the server would refuse a permission edit; shown beside the disabled control. */
  lockReason: string | null
  canEditPermission: boolean
  canRemoveFromWorkspace: boolean
}

export interface WorkspaceInvitationRowModel extends InvitationRowModel {
  permission: WorkspacePermission
}

interface WorkspaceGroupModel {
  id: string
  name: string
  total: number
  members: WorkspaceMemberRowModel[]
  invitations: WorkspaceInvitationRowModel[]
}

export interface RosterModel {
  /** Everyone in the organization section before any filter. */
  total: number
  members: MemberRowModel[]
  invitations: InvitationRowModel[]
  workspaces: WorkspaceGroupModel[]
}

interface RosterViewer {
  userId: string | undefined
  canManage: boolean
  hosted: boolean
}

/**
 * Every predicate mirrors a server guard, so a control offered here is one the route accepts. The
 * organization-role edit, removal and workspace edits are refused for the same rows on the server.
 */
function toMemberRow(member: RosterMember, viewer: RosterViewer): MemberRowModel {
  const isSelf = member.userId === viewer.userId
  const isOwner = member.role === 'owner'
  const isExternal = member.role === 'external'
  return {
    key: member.memberId,
    userId: member.userId,
    name: member.name,
    email: member.email,
    image: member.image ?? undefined,
    role: member.role,
    deactivated: Boolean(member.suspendedAt),
    isSelf,
    canEditRole: viewer.canManage && !isSelf && !isOwner && !isExternal,
    roleLockReason: member.isRoleDirectoryManaged ? 'Managed by your directory' : null,
    canRemove: viewer.canManage && !isSelf && !isOwner,
    // The usage-limit API answers 404 outside hosted deployments.
    canManageCredits: viewer.canManage && !isOwner && viewer.hosted,
    canTransfer: isSelf && isOwner,
  }
}

function toInvitationRow(invitation: RosterPendingInvitation): InvitationRowModel {
  return {
    key: invitation.id,
    id: invitation.id,
    name: invitation.inviteeName ?? invitation.email,
    email: invitation.email,
    image: invitation.inviteeImage ?? undefined,
    role: invitation.role === 'admin' ? 'admin' : 'member',
    isExternal: invitation.membershipIntent === 'external',
  }
}

function toWorkspaceMemberRow(
  member: RosterMember,
  access: RosterWorkspaceAccess,
  viewer: RosterViewer
): WorkspaceMemberRowModel {
  const row = toMemberRow(member, viewer)
  const lockReason = workspaceRoleLockReason(access.roleSource, {
    isBilledAccount: access.isBilledAccount,
  })
  const wouldDemoteSelf = row.isSelf && access.permission === 'admin'
  return {
    ...row,
    key: `${access.workspaceId}/${member.memberId}`,
    permission: access.permission,
    lockReason,
    canEditPermission: viewer.canManage && lockReason === null && !wouldDemoteSelf,
    canRemoveFromWorkspace:
      viewer.canManage && !isOrgAdminRole(member.role) && !row.isSelf && !access.isBilledAccount,
  }
}

function firstAccessPerWorkspace<Row>(
  rows: readonly { row: Row; workspaces: RosterWorkspaceAccess[] }[]
) {
  const byWorkspace = new Map<string, { row: Row; access: RosterWorkspaceAccess }[]>()
  for (const { row, workspaces } of rows) {
    const seen = new Set<string>()
    for (const access of workspaces) {
      if (seen.has(access.workspaceId)) continue
      seen.add(access.workspaceId)
      const entries = byWorkspace.get(access.workspaceId)
      if (entries) entries.push({ row, access })
      else byWorkspace.set(access.workspaceId, [{ row, access }])
    }
  }
  return byWorkspace
}

export function toRosterModel(roster: OrganizationRoster, viewer: RosterViewer): RosterModel {
  const membersByWorkspace = firstAccessPerWorkspace(
    roster.members.map((member) => ({ row: member, workspaces: member.workspaces }))
  )
  const invitationsByWorkspace = firstAccessPerWorkspace(
    roster.pendingInvitations.map((invitation) => ({
      row: invitation,
      workspaces: invitation.workspaces,
    }))
  )
  const organizationInvitations = roster.pendingInvitations.filter(
    (invitation) => invitation.kind === 'organization'
  )
  return {
    total: roster.members.length + organizationInvitations.length,
    members: roster.members.map((member) => toMemberRow(member, viewer)),
    invitations: organizationInvitations.map(toInvitationRow),
    workspaces: roster.workspaces.map((workspace) => {
      const members = (membersByWorkspace.get(workspace.id) ?? []).map(({ row, access }) =>
        toWorkspaceMemberRow(row, access, viewer)
      )
      const invitations = (invitationsByWorkspace.get(workspace.id) ?? []).map(
        ({ row, access }) => ({
          ...toInvitationRow(row),
          key: `${workspace.id}/${row.id}`,
          permission: access.permission,
        })
      )
      return {
        id: workspace.id,
        name: workspace.name,
        total: members.length + invitations.length,
        members,
        invitations,
      }
    }),
  }
}

interface SeatsModel {
  /**
   * How the plan's seats bound membership: `on-demand` seats follow members, a `fixed` cap refuses
   * members past it, and a `baseline` contract bills members past it at the next true-up.
   */
  kind: 'none' | 'on-demand' | 'fixed' | 'baseline'
  used: number
  total: number
  pending: number
  overLimit: boolean
}

export function toSeatsModel(data: PlanSeats): SeatsModel | null {
  const used = data.membersTotal
  const total = data.totalSeats
  const pending = Math.max(0, data.usedSeats - used)
  if (!data.subscriptionPlan || data.seatCapKind === null)
    return { kind: 'none', used, total, pending, overLimit: false }
  const kind = data.seatCapKind
  // On-demand seats with no count yet have nothing true to say.
  if (kind === 'on-demand' && total === 0) return null
  return { kind, used, total, pending, overLimit: kind === 'fixed' && used > total }
}

/**
 * The invite field's seat hint, from how the plan's seats bound membership. Advisory: the server
 * decides per address, and an existing member or an invitee forced external takes no seat. A fixed
 * cap warns when the invites outnumber its open seats; otherwise the hint says what accepting
 * costs, since the seat is charged then rather than now.
 */
export function inviteSeatHint(
  seatCapKind: PlanSeats['seatCapKind'] | undefined,
  seats: Pick<PlanSeats, 'totalSeats' | 'usedSeats'> | undefined,
  invites: number
): string | undefined {
  if (seatCapKind === 'baseline')
    return 'New members past your contracted seats are billed at the next seat true-up.'
  if (seatCapKind === 'on-demand')
    return "Each new member who accepts adds a paid seat, prorated for this period. Existing members don't add one."
  if (seatCapKind !== 'fixed' || !seats || seats.totalSeats === 0) return undefined
  const available = Math.max(0, seats.totalSeats - seats.usedSeats)
  return invites > available
    ? `Only ${plural(available, 'seat')} available — invites beyond that may fail.`
    : undefined
}

function matches(row: { name: string; email: string }, query: string): boolean {
  return row.name.toLowerCase().includes(query) || row.email.toLowerCase().includes(query)
}

/** Requests a bulk member change sends at once, so a large selection never floods the server. */
const BULK_CONCURRENCY = 4

/**
 * Runs a bulk member change, `BULK_CONCURRENCY` items at a time, attempting every item even after
 * one fails. Resolves with the items that failed and the first failure's reason, null when none did.
 */
export async function settleEach<T>(
  items: readonly T[],
  run: (item: T) => Promise<unknown>
): Promise<{ failed: T[]; reason: string | null }> {
  const results = await mapSettledWithConcurrency(items, BULK_CONCURRENCY, run)
  const rejection = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  return {
    failed: items.filter((_, index) => results[index].status === 'rejected'),
    reason: rejection ? getErrorMessage(rejection.reason, 'Try again.') : null,
  }
}

/** Narrows every section to `query`; a section with no match leaves the result while searching. */
export function filterRoster(model: RosterModel, search: string): RosterModel {
  const query = search.trim().toLowerCase()
  if (!query) return model
  return {
    ...model,
    members: model.members.filter((row) => matches(row, query)),
    invitations: model.invitations.filter((row) => matches(row, query)),
    workspaces: model.workspaces
      .map((workspace) => ({
        ...workspace,
        members: workspace.members.filter((row) => matches(row, query)),
        invitations: workspace.invitations.filter((row) => matches(row, query)),
      }))
      .filter((workspace) => workspace.members.length + workspace.invitations.length > 0),
  }
}
