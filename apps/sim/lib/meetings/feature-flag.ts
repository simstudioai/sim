import { isFeatureEnabled, isFeatureKnownEnabled } from '@/lib/core/config/feature-flags'
import { MeetingsOffError } from '@/lib/meetings/errors'

export function isMeetingsEnabled(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('meetings', { orgId: organizationId })
}

/** Where meeting notes are off they do not exist, and a refusal does not say what they are. */
export async function requireMeetingsEnabled(organizationId: string): Promise<void> {
  if (!(await isMeetingsEnabled(organizationId))) throw new MeetingsOffError()
}

/**
 * Whether meeting notes cost the organization nothing, or null when that cannot be read, so that
 * nobody is charged on a guess.
 */
export function areMeetingsIncluded(organizationId: string): Promise<boolean | null> {
  return isFeatureKnownEnabled('meetings-included', { orgId: organizationId })
}
