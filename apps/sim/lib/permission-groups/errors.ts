import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { ORGANIZATION_NOT_FOUND_FOR_ACCOUNT } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { PERMISSION_GROUP_CONSTRAINTS } from '@/lib/permission-groups/constraints'

export class PermissionGroupOrganizationNotFoundError extends OrchestrationError {
  constructor() {
    super('not_found', ORGANIZATION_NOT_FOUND_FOR_ACCOUNT)
  }
}

export class PermissionGroupBusyError extends Error {
  constructor() {
    super('This group is being updated by another request. Please try again.')
  }
}

export function rethrowPermissionGroupWriteError(error: unknown): never {
  if (getPostgresErrorCode(error) === '55P03') throw new PermissionGroupBusyError()
  if (getPostgresErrorCode(error) === '23505') {
    const constraint = getPostgresConstraintName(error)
    if (constraint === PERMISSION_GROUP_CONSTRAINTS.organizationName)
      throw new OrchestrationError('conflict', 'A permission group with this name already exists')
    if (constraint === PERMISSION_GROUP_CONSTRAINTS.organizationDefault)
      throw new OrchestrationError(
        'conflict',
        'Another group was concurrently set as the default. Please refresh and try again.'
      )
    if (constraint === PERMISSION_GROUP_CONSTRAINTS.workspace)
      throw new OrchestrationError(
        'conflict',
        'A workspace was concurrently added to another group. Please refresh and try again.'
      )
  }
  throw error
}
