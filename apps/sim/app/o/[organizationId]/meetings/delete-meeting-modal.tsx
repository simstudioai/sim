'use client'

import { ChipConfirmModal } from '@sim/emcn'
import type { MeetingListItem } from '@/lib/api/contracts/meetings'
import { useDeleteMeeting } from '@/hooks/queries/meetings'

interface DeleteMeetingModalProps {
  organizationId: string
  meeting: Pick<MeetingListItem, 'id' | 'title'>
  onClose: () => void
  /** After the meeting is deleted, before the modal closes. */
  onDeleted?: () => void
}

/** Asks before moving a meeting to Recently deleted, from its page or the list. */
export function DeleteMeetingModal({
  organizationId,
  meeting,
  onClose,
  onDeleted,
}: DeleteMeetingModalProps) {
  const remove = useDeleteMeeting(organizationId, meeting.id)
  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => !open && onClose()}
      title='Delete meeting'
      text={[
        { text: meeting.title, bold: true },
        ' moves to Recently deleted, where you can restore it. People you shared it with lose access',
      ]}
      confirm={{
        label: 'Delete',
        pendingLabel: 'Deleting…',
        onClick: async () => {
          await remove.mutateAsync()
          onDeleted?.()
        },
      }}
    />
  )
}
