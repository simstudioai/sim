'use client'

import { ChipConfirmModal, ChipModalError } from '@sim/emcn'
import type { MeetingListItem } from '@/lib/api/contracts/meetings'
import { useDeleteMeeting } from '@/hooks/queries/meetings'

interface DeleteMeetingModalProps {
  organizationId: string
  meeting: Pick<MeetingListItem, 'id' | 'title'>
  onClose: () => void
  /** After the meeting is deleted, in place of closing. */
  onDeleted?: () => void
}

/** Asks before moving a meeting to Recently deleted, from its page or the list. */
export function DeleteMeetingModal({
  organizationId,
  meeting,
  onClose,
  onDeleted = onClose,
}: DeleteMeetingModalProps) {
  const remove = useDeleteMeeting(organizationId, meeting.id)
  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => !open && !remove.isPending && onClose()}
      title='Delete meeting'
      text={[
        { text: meeting.title, bold: true },
        ' will stay in Recently deleted, where you can restore it. People you shared it with will lose access.',
      ]}
      confirm={{
        label: 'Delete',
        pendingLabel: 'Deleting...',
        pending: remove.isPending,
        onClick: () => remove.mutate(undefined, { onSuccess: onDeleted }),
      }}
    >
      <ChipModalError>{remove.error?.message}</ChipModalError>
    </ChipConfirmModal>
  )
}
