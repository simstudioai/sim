import { defineAdminOperation } from '@/lib/admin/operation'

export const sponsorshipOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  issue: defineAdminOperation({
    id: 'admin.sponsorships.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
} as const
