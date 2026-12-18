import { listOrganizationSkillsContract } from '@/lib/api/contracts/skills'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { listOrganizationSkillsUseCase } from '@/lib/skills/application/use-cases'

export const GET = defineInternalJsonRoute({
  contract: listOrganizationSkillsContract,
  auth: internalSessionAuth,
  operation: listOrganizationSkillsUseCase.operation,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-skills' }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listOrganizationSkillsUseCase,
  present: (skills) => ({ success: true as const, data: skills }),
})
