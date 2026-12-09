import type { ApplicationOperation } from '@/lib/core/application/operation'
import { assertOperationCapability } from '@/lib/core/application/operation'

interface AdminCredentialOperation extends ApplicationOperation {
  readonly authority: 'admin'
  readonly principalKinds: readonly ['admin']
}

function defineAdminCredentialOperation<const O extends AdminCredentialOperation>(operation: O): O {
  assertOperationCapability(operation)
  Object.freeze(operation.principalKinds)
  return Object.freeze(operation)
}

export const adminCredentialOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  issue: defineAdminCredentialOperation({
    id: 'admin.credentials.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminCredentialOperation({
    id: 'admin.credentials.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  revoke: defineAdminCredentialOperation({
    id: 'admin.credentials.revoke',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  current: defineAdminCredentialOperation({
    id: 'admin.credentials.current',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
  }),
} as const
