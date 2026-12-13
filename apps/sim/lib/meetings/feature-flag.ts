import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { MeetingsOffError } from '@/lib/meetings/errors'

export function isMeetingsEnabled(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('meetings', { orgId: organizationId })
}

/** Where meeting notes are off they do not exist, and a refusal does not say what they are. */
export async function requireMeetingsEnabled(organizationId: string): Promise<void> {
  if (!(await isMeetingsEnabled(organizationId))) throw new MeetingsOffError()
}
