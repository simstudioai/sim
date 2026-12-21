import { organizationComputerUseAvailabilityContract } from '@/lib/api/contracts/computer-use'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { organizationDesktopAvailability } from '@/lib/desktop/application/availability'

export const GET = defineInternalJsonRoute({
  contract: organizationComputerUseAvailabilityContract,
  auth: internalSessionAuth,
  operation: organizationDesktopAvailability.operation,
  rateLimit: internalRateLimits.user({ bucketName: 'desktop-computer-use-availability' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: organizationDesktopAvailability,
  present: ({ computerUse }) => ({ available: computerUse }),
})
