import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { MeetingActor } from '@/lib/meetings/access'
import { checkMeetingUsage } from '@/lib/meetings/billing'
import { isBatchRefinementAvailable } from '@/lib/meetings/refine/availability'
import { loadMeetingSettings } from '@/lib/meetings/settings'

const logger = createLogger('MeetingRefineGate')

/**
 * Whether a meeting recorded now may be transcribed again from its audio: the deployment can, the
 * organization wants it, and it has usage left to pay for it. The recorder asks before it keeps
 * any audio and Sim asks again at Stop, the same way, so a Mac never keeps audio Sim would refuse.
 * Any doubt is no, so a Stop, which is open even with meetings turned off, never fails for it.
 */
export async function mayRefine(actor: MeetingActor): Promise<boolean> {
  try {
    if (!isBatchRefinementAvailable()) return false
    const settings = await loadMeetingSettings(actor.organizationId)
    if (!settings.transcriptRefinement) return false
    return (await checkMeetingUsage(actor)).status === 'ok'
  } catch (error) {
    logger.warn('Could not tell whether a meeting may be transcribed again', {
      error: getErrorMessage(error),
    })
    return false
  }
}
