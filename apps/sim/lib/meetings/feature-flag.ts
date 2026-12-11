import { isFeatureEnabled, isFeatureKnownEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'

export function isMeetingsEnabled(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('meetings', { orgId: organizationId })
}

export async function requireMeetingsEnabled(organizationId: string): Promise<void> {
  if (!(await isMeetingsEnabled(organizationId)))
    throw new OrchestrationError('forbidden', 'Meeting notes are turned off for your organization')
}

/**
 * Whether meeting notes cost the organization nothing. Throws when that cannot be read, so that
 * nobody is charged on a guess and the caller tries again.
 */
export async function areMeetingsIncluded(organizationId: string): Promise<boolean> {
  const included = await isFeatureKnownEnabled('meetings-included', { orgId: organizationId })
  if (included === null)
    throw new OrchestrationError('unavailable', 'Meeting billing is unavailable right now')
  return included
}
