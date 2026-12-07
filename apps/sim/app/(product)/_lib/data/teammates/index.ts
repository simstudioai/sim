export type { WorkspacePermission, WorkspaceTeammate } from '@/lib/api/contracts/workspaces'
export { useSession } from '@/lib/auth/client'
export { isEnterprise } from '@/lib/billing/plan-helpers'
export { useDeploymentShape } from '@/lib/core/config/deployment-shape'
export { buildInviteFailureMessage } from '@/lib/invitations/error-messages'
export { quickValidateEmail } from '@/lib/messaging/email/validation'
export { workspaceRoleLockReason } from '@/lib/workspaces/permissions/role-lock'
export { useWorkspaceInvitePolicy } from '@/app/(product)/_lib/data/teammates/invite-policy'
export { useTeammateList } from '@/app/(product)/_lib/data/teammates/list'
export {
  useCancelWorkspaceInvitation,
  useRemoveWorkspaceMember,
  useResendWorkspaceInvitation,
  useSendWorkspaceInvitations,
  useUpdateWorkspacePermissions,
} from '@/hooks/queries/invitations'
export { useOrganizationPlanSeats } from '@/hooks/queries/organization-plan-seats'
export { useWorkspacesQuery } from '@/hooks/queries/workspace'
export { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'
