import { ForbiddenOperationError } from '@/lib/core/application/forbidden'

/**
 * The caller is not an owner or admin of the organization. Lives in this leaf so code the
 * organization funnel imports can throw it without importing the funnel back.
 */
export class OrganizationAdminRequiredError extends ForbiddenOperationError {
  constructor() {
    super('ORGANIZATION_ADMIN_REQUIRED', 'Organization administrator access is required')
  }
}
