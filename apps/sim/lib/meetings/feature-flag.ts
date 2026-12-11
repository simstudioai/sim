import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'

export async function requireMeetingsEnabled(organizationId: string): Promise<void> {
  if (!(await isFeatureEnabled('meetings', { orgId: organizationId })))
    throw new OrchestrationError('forbidden', 'Meeting notes are turned off for your organization')
}

/** Whether meeting notes cost the organization nothing. */
export function areMeetingsIncluded(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('meetings-included', { orgId: organizationId })
}
