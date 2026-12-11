import type { OrganizationUseCaseContext } from '@/lib/core/application/authorized-organization-use-case'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'

export interface OrganizationInput {
  organizationId: string
}

export interface MeetingInput extends OrganizationInput {
  meetingId: string
}

/** Where meeting notes are off, every use case answers as if there were no such thing. */
export const requireEnabled = <I extends OrganizationInput>({
  input,
}: OrganizationUseCaseContext<I>) => requireMeetingsEnabled(input.organizationId)
