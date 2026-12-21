import { workspaceComputerUseAvailabilityContract } from '@/lib/api/contracts/computer-use'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { workspaceDesktopAvailability } from '@/lib/desktop/application/availability'

export const GET = defineInternalJsonRoute({
  contract: workspaceComputerUseAvailabilityContract,
  auth: internalSessionAuth,
  operation: workspaceDesktopAvailability.operation,
  rateLimit: internalRateLimits.user({ bucketName: 'desktop-computer-use-availability' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id }),
  useCase: workspaceDesktopAvailability,
  present: ({ computerUse }) => ({ available: computerUse }),
})
