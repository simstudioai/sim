import { defineAdminOperation } from '@/lib/admin/operation'

/** The operations behind the Admin API's routes under `/api/v1/admin/organizations`. */
export const adminOrganizationOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.organizations.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  create: defineAdminOperation({
    id: 'admin.organizations.create',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  get: defineAdminOperation({
    id: 'admin.organizations.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  update: defineAdminOperation({
    id: 'admin.organizations.update',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  delete: defineAdminOperation({
    id: 'admin.organizations.delete',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  transferOwnership: defineAdminOperation({
    id: 'admin.organizations.transfer_ownership',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  listMembers: defineAdminOperation({
    id: 'admin.organizations.members.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  addMember: defineAdminOperation({
    id: 'admin.organizations.members.add',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getMember: defineAdminOperation({
    id: 'admin.organizations.members.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateMember: defineAdminOperation({
    id: 'admin.organizations.members.update',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  removeMember: defineAdminOperation({
    id: 'admin.organizations.members.remove',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getBilling: defineAdminOperation({
    id: 'admin.organizations.billing.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateBilling: defineAdminOperation({
    id: 'admin.organizations.billing.update',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getSeats: defineAdminOperation({
    id: 'admin.organizations.seats.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateDataRetention: defineAdminOperation({
    id: 'admin.organizations.data_retention.update',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateMemberWorkspaces: defineAdminOperation({
    id: 'admin.organizations.member_workspaces.update',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateSessionPolicy: defineAdminOperation({
    id: 'admin.organizations.session_policy.update',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
