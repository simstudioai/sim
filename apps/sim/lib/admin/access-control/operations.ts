import { defineAdminOperation } from '@/lib/admin/operation'

export const adminAccessControlOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.access_control.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  deleteForOrganization: defineAdminOperation({
    id: 'admin.access_control.delete_for_organization',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
