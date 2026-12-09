import { defineAdminOperation } from '@/lib/admin/operation'

export const adminCredentialOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  issue: defineAdminOperation({
    id: 'admin.credentials.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.credentials.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  revoke: defineAdminOperation({
    id: 'admin.credentials.revoke',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  current: defineAdminOperation({
    id: 'admin.credentials.current',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
} as const
