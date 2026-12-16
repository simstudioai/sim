import { toast, writeTextToClipboard } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { organizationRoutes } from '@/lib/navigation/paths'

const logger = createLogger('MeetingLink')

/** Copies a meeting's address in Sim, and says whether it worked. */
export async function copyMeetingLink(organizationId: string, meetingId: string): Promise<void> {
  try {
    await writeTextToClipboard(
      `${window.location.origin}${organizationRoutes(organizationId).meeting(meetingId)}`
    )
    toast.success('Link copied')
  } catch (error) {
    logger.error('Failed to copy meeting link', { error })
    toast.error('Failed to copy link')
  }
}
