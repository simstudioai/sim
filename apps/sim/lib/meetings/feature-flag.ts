import { isFeatureEnabled, isFeatureKnownEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { MeetingsOffError } from '@/lib/meetings/errors'

export function isMeetingsEnabled(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('meetings', { orgId: organizationId })
}

/** Where meeting notes are off they do not exist, and a refusal does not say what they are. */
export async function requireMeetingsEnabled(organizationId: string): Promise<void> {
  if (!(await isMeetingsEnabled(organizationId))) throw new MeetingsOffError()
}

/**
 * For an answer Sim Desktop keeps for an hour: not knowing whether meeting notes are on is not the
 * same as their being off.
 */
export async function requireMeetingsKnownEnabled(organizationId: string): Promise<void> {
  const enabled = await isFeatureKnownEnabled('meetings', { orgId: organizationId })
  if (enabled === null) throw new OrchestrationError('unavailable', 'Not available right now')
  if (!enabled) throw new MeetingsOffError()
}
