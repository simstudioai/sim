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
  rateLimit: internalRateLimits.none({
    reason: 'Read once per chat box when its `/` menu is first used, like the per-workspace list',
  }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listOrganizationSkillsUseCase,
  present: (skills) => ({ success: true as const, data: skills }),
})
