import { defineAdminOperation } from '@/lib/admin/operation'

export const adminCreditOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  issue: defineAdminOperation({
    id: 'admin.credits.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
