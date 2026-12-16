'use client'

import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { useRecordMeeting } from '@/app/(product)/_lib/data/meetings'

interface RecordMeetingProps {
  organizationId: string
}

/**
 * The page's main action: Record on this Mac, or Open recording while one is under way. Without Sim
 * Desktop, Record says where meetings are recorded and offers the download.
 */
export function RecordMeeting({ organizationId }: RecordMeetingProps) {
  const record = useRecordMeeting(organizationId)
  return (
    <>
      {record.recording ? (
        <Button variant='primary' iconLeft='I083' onClick={record.openRecording}>
          Open recording
        </Button>
      ) : (
        <Button
          variant='primary'
          iconLeft='I083'
          disabled={record.blockedReason !== undefined}
          disabledReason={record.blockedReason}
          onClick={() => void record.start()}
        >
          Record
        </Button>
      )}
      <AlertDialog
        target={record.elsewhere}
        onClose={record.closeElsewhere}
        title='Record on this Mac'
        description='Recording here ends the recording on your other Mac'
        confirmLabel='Record here'
        pendingLabel='Starting…'
        safe
        onConfirm={() => record.start(true)}
      />
    </>
  )
}
