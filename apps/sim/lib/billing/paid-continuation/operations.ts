import { defineOperation } from '@/lib/core/application/operation'

function ownerOperation<const Id extends string>(id: Id) {
  return defineOperation({
    id,
    principalKinds: ['session'],
    // permission-group-exempt: current org OWNER authorization is checked transactionally.
    capability: 'none',
  })
}
export const paidContinuationOperations = {
  // permission-group-exempt: organization-owner billing recovery, checked transactionally.
  retry: ownerOperation('sponsorship-paid.retry'),
  // permission-group-exempt: organization-owner billing quote, checked transactionally.
  quote: ownerOperation('sponsorship-paid.quote'),
  // permission-group-exempt: organization-owner payment setup, checked transactionally.
  setup: ownerOperation('sponsorship-paid.setup'),
  // permission-group-exempt: organization-owner payment consent, checked transactionally.
  consent: ownerOperation('sponsorship-paid.consent'),
  // permission-group-exempt: organization-owner billing status, checked transactionally.
  status: ownerOperation('sponsorship-paid.status'),
  // permission-group-exempt: organization-owner paid-intent cancellation, checked transactionally.
  cancel: ownerOperation('sponsorship-paid.cancel'),
  // permission-group-exempt: organization-owner payment recovery, checked transactionally.
  recover: ownerOperation('sponsorship-paid.recover'),
} as const
