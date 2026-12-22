'use client'

import { lazy, Suspense, useEffect, useState } from 'react'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { MEETING_DOC_MAX_BYTES, MEETING_DOC_MAX_CHARACTERS } from '@/lib/meetings/constants'
import { splitSummaryDoc, summaryMarkdown } from '@/lib/meetings/summary/page'
import { organizationRoutes } from '@/lib/navigation/paths'
import { linkedLine } from '@/app/o/[organizationId]/meetings/[meetingId]/line-link'
import { SummaryMarkdown } from '@/app/o/[organizationId]/meetings/[meetingId]/summary-markdown'
import { useKeepMeetingEdit, useRefreshMeeting } from '@/hooks/queries/meetings'

/** The editor is for the meeting's owner, so nobody who only reads one loads it. */
const LiveMarkdownDocument = lazy(() =>
  import('@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/live-markdown-document').then(
    ({ LiveMarkdownDocument }) => ({ default: LiveMarkdownDocument })
  )
)

const PARTS = {
  notes: {
    label: 'My notes',
    placeholder: 'Write notes. Only you can see them, but the summary may use them.',
  },
  summary: { label: 'Summary', placeholder: 'Write a summary' },
} as const satisfies Record<MeetingDocPart, { label: string; placeholder: string }>

interface MeetingDocumentProps {
  organizationId: string
  /** A meeting of the reader's own. */
  meeting: Meeting
  part: MeetingDocPart
  /** Opens a transcript line beside the document. */
  onLineSelect: (line: number) => void
}

/** A meeting's notes or summary, for its owner to write in. */
export function MeetingDocument({
  organizationId,
  meeting,
  part,
  onLineSelect,
}: MeetingDocumentProps) {
  const keepEdit = useKeepMeetingEdit(organizationId, meeting.id)
  const [summaryEdited, setSummaryEdited] = useState(false)
  const { summary } = meeting
  // Shown as edited from the first keystroke, though a read of the meeting before the edit is saved
  // would say otherwise, so that writing the summary again asks first.
  useEffect(() => {
    if (summaryEdited && summary && !summary.edited)
      keepEdit({ summary: { ...summary, edited: true } })
  }, [summaryEdited, summary, keepEdit])
  const refreshMeeting = useRefreshMeeting(organizationId, meeting.id)
  const meetingPath = organizationRoutes(organizationId).meeting(meeting.id)
  const saved =
    part === 'notes'
      ? (meeting.notes ?? '')
      : meeting.summary
        ? summaryMarkdown(meeting.summary)
        : ''
  const savedView = saved && <SummaryMarkdown meetingPath={meetingPath}>{saved}</SummaryMarkdown>

  return (
    <Suspense fallback={savedView}>
      <LiveMarkdownDocument
        {...PARTS[part]}
        owner={{ entityType: 'meeting', entityId: meeting.id }}
        documentId={part}
        user={meeting.owner}
        savedMarkdown={saved}
        maxSize={MEETING_DOC_MAX_CHARACTERS}
        maxBytes={MEETING_DOC_MAX_BYTES}
        onOpenLink={(href) => {
          const line = linkedLine(href, meetingPath)
          if (line !== null) onLineSelect(line)
          return line !== null
        }}
        onWriteAccessLost={refreshMeeting}
        onEdit={part === 'summary' ? () => setSummaryEdited(true) : undefined}
        onLeave={(doc, toMarkdown) => {
          if (part === 'notes') return keepEdit({ notes: toMarkdown(doc) })
          const { gist, rest } = splitSummaryDoc(doc)
          keepEdit({ summary: { gist, body: toMarkdown(rest), edited: true } })
        }}
        readOnlyView={savedView}
      />
    </Suspense>
  )
}
