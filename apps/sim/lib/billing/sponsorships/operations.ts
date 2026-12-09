import type { ApplicationOperation } from '@/lib/core/application/operation'
import { assertOperationCapability } from '@/lib/core/application/operation'

interface SponsorshipOperation extends ApplicationOperation {
  readonly authority: 'admin'
  readonly principalKinds: readonly ['admin']
}

function defineSponsorshipOperation<const O extends SponsorshipOperation>(operation: O): O {
  assertOperationCapability(operation)
  Object.freeze(operation.principalKinds)
  return Object.freeze(operation)
}

export const sponsorshipOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  issue: defineSponsorshipOperation({
    id: 'admin.sponsorships.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
} as const
