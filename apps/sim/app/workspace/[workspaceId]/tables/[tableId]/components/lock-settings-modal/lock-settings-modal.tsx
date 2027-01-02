'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  Info,
} from '@sim/emcn'
import { Lock } from '@sim/emcn/icons'
import type { TableLocks } from '@/lib/table/types'
import { LOCK_FIELDS } from '@/app/workspace/[workspaceId]/tables/[tableId]/lock-copy'
import { useUpdateTableLocks } from '@/hooks/queries/tables'

/**
 * The rows the admin actually moved, relative to the locks the server holds
 * right now. Everything absent from this patch is left alone by the save.
 */
function changedLocks(overrides: Partial<TableLocks>, locks: TableLocks): Partial<TableLocks> {
  const changed: Partial<TableLocks> = {}
  for (const field of LOCK_FIELDS) {
    const next = overrides[field.key]
    if (next !== undefined && next !== locks[field.key]) changed[field.key] = next
  }
  return changed
}

interface LockSettingsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  tableId: string
  locks: TableLocks
}

/**
 * Admin-only panel that sets a table's four mutation locks, one Allow/Deny row
 * each. The rows mirror the server flags exactly — `Deny` is a set lock — so a
 * table nobody has configured opens on four `Allow`s and every viewer sees the
 * same state.
 *
 * Only the rows this admin moved are staged; every other row keeps rendering
 * the authoritative value, so a lock another admin changes while this modal is
 * open shows up here instead of going stale behind it. Save sends just that
 * patch (the route takes a partial), so it can't carry a stale flag over
 * someone else's newer change — a row both admins moved is the only real
 * conflict, and there this admin's explicit choice wins. The server re-checks
 * admin and rejects a `write`-only caller with a 403 surfaced as a toast.
 * Gated at the call site on `hasAdminRole`.
 */
export function LockSettingsModal({
  open,
  onOpenChange,
  workspaceId,
  tableId,
  locks,
}: LockSettingsModalProps) {
  const updateLocks = useUpdateTableLocks(workspaceId)

  // Stage only the rows this admin moved; clear them each time the modal opens.
  const [overrides, setOverrides] = useState<Partial<TableLocks>>({})
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) setOverrides({})
  }

  const changed = changedLocks(overrides, locks)
  const dirty = Object.keys(changed).length > 0

  const close = () => onOpenChange(false)

  const handleSave = async () => {
    if (!dirty) {
      close()
      return
    }
    try {
      await updateLocks.mutateAsync({ tableId, locks: changed })
    } catch {
      return
    }
    close()
  }

  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      srTitle='Table security'
      dismissDisabled={updateLocks.isPending}
    >
      <ChipModalHeader icon={Lock} onClose={close}>
        Table security
      </ChipModalHeader>
      <ChipModalBody>
        {LOCK_FIELDS.map((field) => (
          <ChipModalField
            key={field.key}
            type='custom'
            className='flex-row items-center justify-between'
            title={
              <span className='inline-flex items-center gap-1.5'>
                {field.label}
                <Info label={`About ${field.label.toLowerCase()}`}>{field.hint}</Info>
              </span>
            }
          >
            <ChipSwitch
              aria-label={field.label}
              className='shrink-0'
              value={(overrides[field.key] ?? locks[field.key]) ? 'deny' : 'allow'}
              disabled={updateLocks.isPending}
              onChange={(value) =>
                setOverrides((prev) => ({ ...prev, [field.key]: value === 'deny' }))
              }
              options={[
                { value: 'deny', label: 'Deny' },
                { value: 'allow', label: 'Allow' },
              ]}
            />
          </ChipModalField>
        ))}
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        cancelDisabled={updateLocks.isPending}
        primaryAction={{
          label: updateLocks.isPending ? 'Saving…' : 'Save',
          onClick: () => void handleSave(),
          disabled: !dirty || updateLocks.isPending,
        }}
      />
    </ChipModal>
  )
}
