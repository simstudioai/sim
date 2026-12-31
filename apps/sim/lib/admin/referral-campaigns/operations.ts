import { defineAdminOperation } from '@/lib/admin/operation'

export const adminReferralCampaignOperations = {
  // `write`: lists redeemable promotion codes
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.referral_campaigns.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  create: defineAdminOperation({
    id: 'admin.referral_campaigns.create',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
