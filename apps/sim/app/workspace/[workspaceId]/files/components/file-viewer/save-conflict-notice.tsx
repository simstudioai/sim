'use client'

import { useEffect, useState } from 'react'
import { ChipConfirmModal, toast } from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'

interface SaveConflictNoticeProps {
  fileId: string
  fileName: string
  isReloading: boolean
  reloadLatestContent: () => Promise<void>
  downloadDraft: () => void
}

/**
 * A draft held back because its file changed elsewhere, as one persistent notification per file
 * with both ways out: Download draft, and Discard draft, which confirms first. It has no close
 * button, since closing it would hide both. Nothing shows in the page. Mount it while the conflict
 * lasts; the notification leaves when it settles or the file closes.
 */
export function SaveConflictNotice({
  fileId,
  fileName,
  isReloading,
  reloadLatestContent,
  downloadDraft,
}: SaveConflictNoticeProps) {
  const [confirming, setConfirming] = useState(false)
  const noticeId = `save-conflict:${fileId}`

  useEffect(() => {
    if (confirming) return
    toast.warning(`Saving paused: "${fileName}" changed elsewhere`, {
      id: noticeId,
      dismissible: false,
      secondaryAction: { label: 'Download draft', onClick: downloadDraft },
      action: { label: 'Discard draft', onClick: () => setConfirming(true) },
    })
  }, [confirming, noticeId, fileName, downloadDraft])

  useEffect(() => () => toast.dismiss(noticeId), [noticeId])

  const discard = () => {
    reloadLatestContent().catch((error) => {
      setConfirming(false)
      toast.error("Couldn't reload file", {
        description: getUserFacingErrorMessage(error, 'Your draft is unchanged'),
      })
    })
  }

  return (
    <ChipConfirmModal
      open={confirming}
      onOpenChange={setConfirming}
      title='Discard draft'
      text={['The latest version of ', { text: fileName, bold: true }, ' replaces your draft']}
      confirm={{
        label: 'Discard',
        onClick: discard,
        pending: isReloading,
        pendingLabel: 'Discarding…',
      }}
    />
  )
}
