'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { FailureNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { useMemberCredits } from '@/app/(product)/_lib/data/members'
import { LOCALE } from '@/app/(product)/_lib/shared/time'

export interface CreditsTarget {
  userId: string
  name: string
}

interface ManageCreditsModalProps {
  member: CreditsTarget
  onClose: () => void
}

/**
 * A member's credits used and their own cap. Blank follows the organization's default member limit
 * (no limit when it sets none); with a default, Reset to default returns a member who has their own
 * cap to it. The draft seeds from the loaded cap until the admin types, so a refetch can't clobber
 * an edit. Mount per member.
 */
export function ManageCreditsModal({ member, onClose }: ManageCreditsModalProps) {
  const credits = useMemberCredits(member.userId)
  const [edit, setEdit] = useState<string | null>(null)
  const [resetError, setResetError] = useState<string | null>(null)
  const { usage, ownLimit, defaultLimit, noCapOverride } = credits
  const draft = edit ?? (ownLimit === null ? '' : String(ownLimit))
  const trimmed = draft.trim()
  const limit = trimmed === '' ? null : Number(trimmed)
  const valid = limit === null || (Number.isInteger(limit) && limit >= 0)
  /** A blank field also shows the no-cap override; only Reset to default clears it. */
  const dirty = limit === null ? ownLimit !== null : limit !== ownLimit
  const description = noCapOverride
    ? defaultLimit === null
      ? 'No limit applies to this member'
      : 'No limit applies to this member, even with the organization default'
    : ownLimit === null && defaultLimit !== null
      ? `Using the organization default of ${defaultLimit.toLocaleString(LOCALE)} credits`
      : defaultLimit === null
        ? 'Leave the limit blank for no limit'
        : 'Leave the limit blank to use the organization default'
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`Manage credits: ${member.name}`}
      description={usage ? description : undefined}
      confirmLabel='Save'
      confirmDisabled={!usage || !valid || !dirty}
      pending={credits.saving}
      onConfirm={() => credits.save(limit)}
      footerStartAction={
        credits.canResetToDefault
          ? {
              label: 'Reset to default',
              disabled: credits.saving,
              onClick: () => {
                setResetError(null)
                credits
                  .save(null)
                  .then(onClose, (error: unknown) =>
                    setResetError(getErrorMessage(error, 'Failed to update credit limit'))
                  )
              },
            }
          : undefined
      }
    >
      {credits.error && !usage ? (
        <FailureNotice
          title='Could not load credit usage'
          message={credits.error.message}
          onRetry={credits.retry}
        />
      ) : (
        <>
          <TextField
            placeholder='Credits used'
            label={
              usage
                ? `Credits used this ${usage.billingInterval === 'year' ? 'year' : 'month'}`
                : 'Credits used'
            }
            value={usage?.creditsUsed.toLocaleString(LOCALE) ?? ''}
            readOnly
          />
          <TextField
            label='Credit limit'
            inputMode='numeric'
            placeholder={
              defaultLimit === null || noCapOverride ? 'No limit' : 'Organization default'
            }
            value={draft}
            onChange={setEdit}
            disabled={!usage || credits.saving}
            error={
              valid
                ? (resetError ?? undefined)
                : defaultLimit === null
                  ? 'Enter a whole number of credits, or leave blank for no limit.'
                  : 'Enter a whole number of credits, or leave blank to use the organization default.'
            }
          />
        </>
      )}
    </Dialog>
  )
}
