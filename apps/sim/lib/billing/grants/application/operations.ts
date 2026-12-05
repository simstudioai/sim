import type { AdminPrincipal } from '@sim/auth/principal'
import { assertOperationCapability, defineOperation } from '@/lib/core/application/operation'

type CreditGrantAdminOperation = {
  id: string
  access: AdminPrincipal['access']
  authority: 'admin'
  principalKinds: readonly ['admin']
  capability: 'none'
}

function defineCreditGrantAdminOperation<const O extends CreditGrantAdminOperation>(
  operation: O
): O {
  assertOperationCapability(operation)
  Object.freeze(operation.principalKinds)
  return Object.freeze(operation)
}

export const creditGrantOperations = {
  // permission-group-exempt: grant administration is deployment-scoped, independent of workspace membership.
  issue: defineCreditGrantAdminOperation({
    id: 'credit_grants.issue',
    access: 'write',
    authority: 'admin',
    principalKinds: ['admin'],
    capability: 'none',
  }),
  // permission-group-exempt: grant administration is deployment-scoped, independent of workspace membership.
  bulkIssue: defineCreditGrantAdminOperation({
    id: 'credit_grants.bulk_issue',
    access: 'write',
    authority: 'admin',
    principalKinds: ['admin'],
    capability: 'none',
  }),
  // permission-group-exempt: grant administration is deployment-scoped, independent of workspace membership.
  edit: defineCreditGrantAdminOperation({
    id: 'credit_grants.edit',
    access: 'write',
    authority: 'admin',
    principalKinds: ['admin'],
    capability: 'none',
  }),
  // permission-group-exempt: grant administration is deployment-scoped, independent of workspace membership.
  remove: defineCreditGrantAdminOperation({
    id: 'credit_grants.remove',
    access: 'write',
    authority: 'admin',
    principalKinds: ['admin'],
    capability: 'none',
  }),
  // permission-group-exempt: grant administration is deployment-scoped, independent of workspace membership.
  listAdmin: defineCreditGrantAdminOperation({
    id: 'credit_grants.admin_list',
    access: 'read',
    authority: 'admin',
    principalKinds: ['admin'],
    capability: 'none',
  }),
  // permission-group-exempt: verified recipients can discover awards before joining an org.
  listRecipient: defineOperation({
    id: 'credit_grants.recipient_list',
    principalKinds: ['session'],
    // permission-group-exempt: a verified recipient may discover their own awards before joining an org.
    capability: 'none',
  }),
  // permission-group-exempt: claim checks verified email and current org ownership in its transaction.
  claim: defineOperation({
    id: 'credit_grants.claim',
    principalKinds: ['session'],
    // permission-group-exempt: claim checks verified email and current org ownership inside its transaction.
    capability: 'none',
  }),
} as const
