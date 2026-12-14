import {
  createAdminReferralCampaign,
  listAdminReferralCampaigns,
} from '@/lib/admin/referral-campaigns/application'
import {
  adminV1CreateReferralCampaignContract,
  adminV1ListReferralCampaignsContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListReferralCampaignsContract,
  operation: listAdminReferralCampaigns.operation,
  useCase: listAdminReferralCampaigns,
  headSafe: false,
  errorPolicy: adminErrorPolicy('Failed to list promotion codes'),
  mapInput: ({ query }) => query,
})

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1CreateReferralCampaignContract,
  operation: createAdminReferralCampaign.operation,
  useCase: createAdminReferralCampaign,
  errorPolicy: adminErrorPolicy('Failed to create promotion code'),
  mapInput: ({ body }) => body,
})
