import { adminExtendSponsorshipContract } from '@/lib/api/contracts/v1/admin/sponsorship-lifecycle'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { extendSponsorshipUseCase } from '@/lib/billing/sponsorships/application'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminExtendSponsorshipContract,
  operation: extendSponsorshipUseCase.operation,
  useCase: extendSponsorshipUseCase,
  errorPolicy: adminErrorPolicy('Could not extend the sponsorship'),
  mapInput: ({ params, body }) => ({ organizationId: params.organizationId, endsAt: body.endsAt }),
  present: (result) => ({ data: result }),
})
