'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import type { MenuAction } from '@sim/emcn/menu'
import type { SaveConflict } from '@/components/file-viewer/types'
import { toast } from '@/lib/toast/sink'

/**
 * A draft held back because its file changed elsewhere: one notification carries both ways out, and
 * nothing shows in the page. Dismissing it changes neither the draft nor the pause: the file's menu
 * offers the same two actions while the conflict lasts, and saving by hand raises the notice again.
 */
export function useSaveConflict(fileId: string, fileName: string) {
  const [conflict, setConflict] = useState<SaveConflict | null>(null)
  const [confirming, setConfirming] = useState(false)

  const onSaveConflictChange = useCallback((next: SaveConflict | null) => {
    setConflict(next)
    if (!next) setConfirming(false)
  }, [])

  useEffect(() => {
    if (!conflict || confirming) return
    const notice = toast.warning(`Saving paused for "${fileName}"`, {
      noticeId: `save-conflict:${fileId}`,
      description: 'The file changed elsewhere. Your draft is kept.',
      secondaryAction: { label: 'Download draft', onClick: conflict.downloadDraft },
      action: { label: 'Discard draft', onClick: () => setConfirming(true) },
    })
    return () => toast.dismiss(notice)
  }, [conflict, confirming, fileId, fileName])

  const draftActions: MenuAction[] = conflict
    ? [
        {
          id: 'download-draft',
          label: 'Download draft',
          icon: 'I049',
          onSelect: conflict.downloadDraft,
        },
        {
          id: 'discard-draft',
          label: 'Discard draft',
          icon: 'I105',
          destructive: true,
          separatorBefore: true,
          onSelect: () => setConfirming(true),
        },
      ]
    : []

  const discardDialog = (
    <AlertDialog
      target={confirming ? conflict : null}
      onClose={() => setConfirming(false)}
      title='Discard draft'
      description={`The latest version of ${fileName} replaces your draft. This can’t be undone.`}
      confirmLabel='Discard'
      pendingLabel='Discarding…'
      onConfirm={(held) => held.discardDraft()}
    />
  )

  return { onSaveConflictChange, draftActions, discardDialog }
}
