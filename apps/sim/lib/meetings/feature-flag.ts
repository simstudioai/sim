import { isFeatureEnabled, isFeatureKnownEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { MeetingsOffError } from '@/lib/meetings/errors'

export function isMeetingsEnabled(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('meetings', { orgId: organizationId })
}

/**
 * Where meeting notes are off they do not exist, and a refusal does not say what they are. Not
 * knowing whether they are on is another matter, for the caller to ask about again.
 */
export async function requireMeetingsEnabled(organizationId: string): Promise<void> {
  const enabled = await isFeatureKnownEnabled('meetings', { orgId: organizationId })
  if (enabled === null) throw new OrchestrationError('unavailable', 'Not available right now')
  if (!enabled) throw new MeetingsOffError()
}

/** Whether the organization may have Sim Desktop post the recording notice in the call's chat. */
export function canPostCallNotice(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('meeting-call-notice', { orgId: organizationId })
}
