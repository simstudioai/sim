import { organizationRoutes } from '@/lib/navigation/paths'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'

/** Copies a meeting's address in Sim, and says whether it worked. */
export async function copyMeetingLink(organizationId: string, meetingId: string): Promise<void> {
  await copyWithToast(
    `${window.location.origin}${organizationRoutes(organizationId).meeting(meetingId)}`,
    'link'
  )
}
