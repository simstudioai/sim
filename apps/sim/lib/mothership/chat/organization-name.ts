import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { readOrganizationSettings } from '@/lib/organizations/application/settings'

const logger = createLogger('ChatOrganizationName')

/**
 * The organization's name for a chat turn to state, or undefined when the person is not a member:
 * access to one of its workspaces does not show them the organization. A failed read is logged and
 * leaves the name out rather than failing the turn.
 */
export async function readOrganizationName(
  principal: Principal,
  organizationId: string
): Promise<string | undefined> {
  try {
    const { name } = await readOrganizationSettings.execute({
      principal,
      input: { organizationId },
    })
    return name
  } catch (error) {
    if (asOrchestrationError(error)?.code !== 'not_found')
      logger.warn('Organization name unavailable for a chat turn', {
        organizationId,
        error: getErrorMessage(error),
      })
    return undefined
  }
}
