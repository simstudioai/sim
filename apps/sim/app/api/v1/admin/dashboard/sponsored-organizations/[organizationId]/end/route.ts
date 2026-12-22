import { adminEndSponsorshipContract } from '@/lib/api/contracts/v1/admin/sponsorship-lifecycle'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { endSponsorshipUseCase } from '@/lib/billing/sponsorships/application'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminEndSponsorshipContract,
  operation: endSponsorshipUseCase.operation,
  useCase: endSponsorshipUseCase,
  errorPolicy: adminErrorPolicy('Could not end the sponsorship'),
  mapInput: ({ params }) => ({ organizationId: params.organizationId }),
  present: (result) => ({ data: result }),
})
