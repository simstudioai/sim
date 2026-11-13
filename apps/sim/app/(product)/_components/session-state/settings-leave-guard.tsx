'use client'

import { AlertDialog } from '@sim/emcn/alert-dialog'
import { useSettingsLeaveGuard } from '@/app/(product)/_lib/data/settings-guard'

/** One discard dialog for every Settings editor that registers an unsaved draft. */
export function SettingsLeaveGuard() {
  const { pending, confirm, cancel } = useSettingsLeaveGuard()
  return (
    <AlertDialog
      target={pending}
      onClose={cancel}
      title='Unsaved changes'
      description='You have unsaved changes. Are you sure you want to discard them?'
      confirmLabel='Discard'
      pendingLabel='Discarding…'
      onConfirm={confirm}
    />
  )
}
