import type { ApplicationOperation } from '@/lib/core/application/operation'
import { assertOperationCapability, defineOperation } from '@/lib/core/application/operation'

function defineSponsorshipAdminOperation<
  const O extends ApplicationOperation & {
    readonly authority: 'admin'
    readonly principalKinds: readonly ['admin']
  },
>(operation: O): O {
  assertOperationCapability(operation)
  Object.freeze(operation.principalKinds)
  return Object.freeze(operation)
}

export const sponsorshipOperations = {
  // permission-group-exempt: verified recipients read only their own offers.
  listRecipient: defineOperation({
    id: 'sponsorships.recipient_list',
    principalKinds: ['session'],
    capability: 'none',
  }),
  // permission-group-exempt: deployment-scoped operator inspection.
  get: defineSponsorshipAdminOperation({
    id: 'sponsorships.get',
    authority: 'admin',
    access: 'read',
    principalKinds: ['admin'],
    capability: 'none',
  }),
  // permission-group-exempt: platform awards are independent of workspace membership.
  issue: defineSponsorshipAdminOperation({
    id: 'sponsorships.issue',
    access: 'write',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: operator extensions are deployment-scoped.
  extend: defineSponsorshipAdminOperation({
    id: 'sponsorships.extend',
    access: 'write',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: setup verifies recipient email and single-org membership transactionally.
  setup: defineOperation({
    id: 'sponsorships.setup',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const
