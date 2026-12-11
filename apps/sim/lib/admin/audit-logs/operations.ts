import { defineAdminOperation } from '@/lib/admin/operation'

export const adminAuditLogOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.audit_logs.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  get: defineAdminOperation({
    id: 'admin.audit_logs.get',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
} as const
