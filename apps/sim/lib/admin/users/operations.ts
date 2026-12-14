import { defineAdminOperation } from '@/lib/admin/operation'

export const adminUserOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.users.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  get: defineAdminOperation({
    id: 'admin.users.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  getBilling: defineAdminOperation({
    id: 'admin.users.get_billing',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  updateBilling: defineAdminOperation({
    id: 'admin.users.update_billing',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
