import { defineAdminOperation } from '@/lib/admin/operation'

/** The operations behind the Admin dashboard's routes under `/api/v1/admin/dashboard`. */
export const adminDashboardOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  listUsers: defineAdminOperation({
    id: 'admin.dashboard.users.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  grantUserBalance: defineAdminOperation({
    id: 'admin.dashboard.users.grant_balance',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  listOrganizations: defineAdminOperation({
    id: 'admin.dashboard.organizations.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getOrganization: defineAdminOperation({
    id: 'admin.dashboard.organizations.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  renameOrganization: defineAdminOperation({
    id: 'admin.dashboard.organizations.rename',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateSeats: defineAdminOperation({
    id: 'admin.dashboard.organizations.update_seats',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateLimits: defineAdminOperation({
    id: 'admin.dashboard.organizations.update_limits',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateSelfServe: defineAdminOperation({
    id: 'admin.dashboard.organizations.update_self_serve',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  revertToInvoicing: defineAdminOperation({
    id: 'admin.dashboard.organizations.revert_to_invoicing',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  previewReportingPeriod: defineAdminOperation({
    id: 'admin.dashboard.organizations.preview_reporting_period',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateReportingPeriod: defineAdminOperation({
    id: 'admin.dashboard.organizations.update_reporting_period',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryConfigurationUpdate: defineAdminOperation({
    id: 'admin.dashboard.organizations.retry_configuration_update',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  grantOrganizationBalance: defineAdminOperation({
    id: 'admin.dashboard.organizations.grant_balance',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateExternalCollaboratorLimit: defineAdminOperation({
    id: 'admin.dashboard.organizations.update_external_collaborator_limit',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  transferOwnership: defineAdminOperation({
    id: 'admin.dashboard.organizations.transfer_ownership',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getBillingActions: defineAdminOperation({
    id: 'admin.dashboard.organizations.get_billing_actions',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  cancelSubscription: defineAdminOperation({
    id: 'admin.dashboard.organizations.cancel_subscription',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  refundPayment: defineAdminOperation({
    id: 'admin.dashboard.organizations.refund_payment',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getMemberPreflight: defineAdminOperation({
    id: 'admin.dashboard.organizations.member_preflight',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  addMember: defineAdminOperation({
    id: 'admin.dashboard.organizations.add_member',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateOrganizationMember: defineAdminOperation({
    id: 'admin.dashboard.organizations.update_member',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  removeOrganizationMember: defineAdminOperation({
    id: 'admin.dashboard.organizations.remove_member',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getMemberOperation: defineAdminOperation({
    id: 'admin.dashboard.organizations.get_member_operation',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryMemberFollowUpJob: defineAdminOperation({
    id: 'admin.dashboard.organizations.retry_member_follow_up_job',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  invitePeople: defineAdminOperation({
    id: 'admin.dashboard.organizations.invite_people',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getInvitationOperation: defineAdminOperation({
    id: 'admin.dashboard.organizations.get_invitation_operation',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryInvitationOperationJob: defineAdminOperation({
    id: 'admin.dashboard.organizations.retry_invitation_operation_job',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getEnterprisePreflight: defineAdminOperation({
    id: 'admin.dashboard.enterprise.preflight',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  reviewEnterprise: defineAdminOperation({
    id: 'admin.dashboard.enterprise.review',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  issueEnterprise: defineAdminOperation({
    id: 'admin.dashboard.enterprise.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryEnterprise: defineAdminOperation({
    id: 'admin.dashboard.enterprise.retry',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryEnterpriseWorkspaceMove: defineAdminOperation({
    id: 'admin.dashboard.enterprise.retry_workspace_move',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryEnterpriseInvitation: defineAdminOperation({
    id: 'admin.dashboard.enterprise.retry_invitation',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryEnterpriseFollowUpJob: defineAdminOperation({
    id: 'admin.dashboard.enterprise.retry_follow_up_job',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  listAwsMarketplaceLicenses: defineAdminOperation({
    id: 'admin.dashboard.aws_marketplace.list_licenses',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  linkAwsMarketplaceLicense: defineAdminOperation({
    id: 'admin.dashboard.aws_marketplace.link_license',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getGlobalWork: defineAdminOperation({
    id: 'admin.dashboard.global_work.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  searchWorkspaces: defineAdminOperation({
    id: 'admin.dashboard.workspaces.search',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getWorkspaceMovePreflight: defineAdminOperation({
    id: 'admin.dashboard.workspaces.move_preflight',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  moveWorkspace: defineAdminOperation({
    id: 'admin.dashboard.workspaces.move',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getWorkspaceMoveOperation: defineAdminOperation({
    id: 'admin.dashboard.workspaces.get_move_operation',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  retryWorkspaceMoveFollowUpJob: defineAdminOperation({
    id: 'admin.dashboard.workspaces.retry_move_follow_up_job',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
