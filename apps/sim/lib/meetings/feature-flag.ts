import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'

export async function requireMeetingsEnabled(organizationId: string): Promise<void> {
  if (!(await isFeatureEnabled('meetings', { orgId: organizationId })))
    throw new OrchestrationError('forbidden', 'Meeting notes are turned off for your organization')
}
