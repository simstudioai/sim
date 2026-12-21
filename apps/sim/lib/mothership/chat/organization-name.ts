import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { truncateAtCodePoint } from '@sim/utils/string'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { organizationSettingsOperations } from '@/lib/organizations/application/operations'
import { readOrganizationSettings } from '@/lib/organizations/application/settings'

const logger = createLogger('ChatOrganizationName')

/** Long enough for any real name; the stored one is unbounded. */
const ORGANIZATION_NAME_LIMIT = 200

/**
 * The organization's name for a chat turn to state, shortened if very long, or undefined when the
 * person is not a member: access to one of its workspaces does not show them the organization. A
 * failed read is logged and leaves the name out rather than failing the turn.
 */
export async function readOrganizationName(
  principal: Principal,
  organizationId: string
): Promise<string | undefined> {
  try {
    /** Asks first: the read below audits a refusal, and a guest's chat turn is not an attempt. */
    await authorizeOrganizationOperation(principal, organizationSettingsOperations.read, {
      organizationId,
    })
    const { name } = await readOrganizationSettings.execute({
      principal,
      input: { organizationId },
    })
    return truncateAtCodePoint(name, ORGANIZATION_NAME_LIMIT)
  } catch (error) {
    if (asOrchestrationError(error)?.code !== 'not_found')
      logger.warn('Organization name unavailable for a chat turn', {
        organizationId,
        error: getErrorMessage(error),
      })
    return undefined
  }
}
