import { defineAdminOperation } from '@/lib/admin/operation'

export const adminWorkflowOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.workflows.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  get: defineAdminOperation({
    id: 'admin.workflows.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  delete: defineAdminOperation({
    id: 'admin.workflows.delete',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  export: defineAdminOperation({
    id: 'admin.workflows.export',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  exportMany: defineAdminOperation({
    id: 'admin.workflows.export_many',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  import: defineAdminOperation({
    id: 'admin.workflows.import',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  deploy: defineAdminOperation({
    id: 'admin.workflows.deploy',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  undeploy: defineAdminOperation({
    id: 'admin.workflows.undeploy',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  listVersions: defineAdminOperation({
    id: 'admin.workflows.list_versions',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  activateVersion: defineAdminOperation({
    id: 'admin.workflows.activate_version',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
