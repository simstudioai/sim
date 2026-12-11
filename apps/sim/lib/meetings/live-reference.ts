import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { loadMeetingReader, type MeetingActor } from '@/lib/meetings/access'
import { formatMeetingDetails, formatTranscript, readMeetingContent } from '@/lib/meetings/content'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'

/**
 * A meeting as a chat about it reads it, or null when the person may no longer open it. The
 * transcript comes first and whole, because everything before its newest lines stays the same
 * between reads.
 */
export async function readMeetingReference(
  actor: MeetingActor,
  meetingId: string
): Promise<string[] | null> {
  try {
    const [reader] = await Promise.all([
      loadMeetingReader(actor),
      requireMeetingsEnabled(actor.organizationId),
    ])
    const content = await readMeetingContent(reader, meetingId)
    const transcript = formatTranscript(content)
    const newest = transcript.pop()
    return [
      ...transcript.map((part, index) => (index === 0 ? `# Transcript\n${part}` : part)),
      [
        ...(newest ? [transcript.length ? newest : `# Transcript\n${newest}`] : []),
        formatMeetingDetails(content),
      ].join('\n\n'),
    ]
  } catch (error) {
    const code = asOrchestrationError(error)?.code
    if (code === 'not_found' || code === 'forbidden') return null
    throw error
  }
}
