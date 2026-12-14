import { adminConvertSponsorshipContract } from '@/lib/api/contracts/v1/admin/sponsorship-lifecycle'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { convertSponsorshipUseCase } from '@/lib/billing/sponsorships/application'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminConvertSponsorshipContract,
  operation: convertSponsorshipUseCase.operation,
  useCase: convertSponsorshipUseCase,
  errorPolicy: adminErrorPolicy('Could not convert the sponsorship'),
  mapInput: ({ params, body }) => ({
    organizationId: params.organizationId,
    enterprise: body.enterprise,
  }),
  present: (result) => ({ data: result }),
})
