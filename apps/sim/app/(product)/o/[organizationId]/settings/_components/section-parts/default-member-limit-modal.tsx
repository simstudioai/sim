'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { FailureNotice } from '@sim/emcn/status'
import { useDefaultMemberCredits } from '@/app/(product)/_lib/data/members'

interface DefaultMemberLimitModalProps {
  onClose: () => void
}

/**
 * The organization's default member credit limit: the cap for everyone without their own, owners
 * and admins included. Blank removes the default. Mount per open, so the draft seeds only from a
 * value read since opening; once seeded, a later refetch keeps the admin's edit.
 */
export function DefaultMemberLimitModal({ onClose }: DefaultMemberLimitModalProps) {
  const credits = useDefaultMemberCredits()
  const [edit, setEdit] = useState<string | null>(null)
  const { savedLimit } = credits
  const loaded = savedLimit !== undefined
  const draft = edit ?? (savedLimit == null ? '' : String(savedLimit))
  const trimmed = draft.trim()
  const limit = trimmed === '' ? null : Number(trimmed)
  const valid = limit === null || (Number.isInteger(limit) && limit >= 0)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title='Default member limit'
      description='The most credits each member without their own limit can use per billing period, owners and admins included. 1,000 credits = $5'
      confirmLabel='Save'
      confirmDisabled={!loaded || !valid || limit === savedLimit}
      onConfirm={() => credits.save(limit)}
    >
      {credits.error && !loaded ? (
        <FailureNotice
          title='Could not load the default limit'
          message={credits.error.message}
          onRetry={credits.retry}
        />
      ) : (
        <TextField
          label='Credit limit'
          inputMode='numeric'
          placeholder='No default'
          value={draft}
          onChange={setEdit}
          disabled={!loaded}
          error={
            valid ? undefined : 'Enter a whole number of credits, or leave blank for no default.'
          }
        />
      )}
    </Dialog>
  )
}
