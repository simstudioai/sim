'use client'

import { type KeyboardEvent, useState } from 'react'
import { ChipInput, toast } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import { ON_DEMAND_UNLIMITED } from '@/lib/billing/constants'
import {
  creditsToDollars,
  dollarsToCredits,
  formatCreditCost,
} from '@/lib/billing/credits/conversion'
import { useUpdateOrganizationUsageLimit } from '@/hooks/queries/organization'
import { useUpdateUsageLimit } from '@/hooks/queries/subscription'

interface UsageLimitFieldProps {
  /** Current usage limit for the billing period, in dollars. */
  currentLimit: number
  /** Lowest limit the plan allows, in dollars. */
  minimumLimit: number
  /** Whether the viewer may edit the limit (org admins / solo paid users). */
  canEdit: boolean
  /** Routes the save to the user or organization mutation. */
  context: 'user' | 'organization'
  /** Required when {@link context} is `'organization'`. */
  organizationId?: string
}

/**
 * Editable usage-limit field. Seeds from the resolved limit and saves a
 * validated value to either the user or the organization on blur or Enter
 * (Escape reverts) — matching the Subscription tab's edit logic. When the viewer
 * cannot edit (e.g. a non-admin team member) the resolved value is shown
 * read-only.
 */
export function UsageLimitField({
  currentLimit,
  minimumLimit,
  canEdit,
  context,
  organizationId,
}: UsageLimitFieldProps) {
  const userUpdate = useUpdateUsageLimit()
  const orgUpdate = useUpdateOrganizationUsageLimit()
  const saveUserLimit = userUpdate.mutate
  const saveOrgLimit = orgUpdate.mutate

  const [draft, setDraft] = useState<string | null>(null)
  // A limit the viewer can edit stays a bare number to type over; a read-only one reads like the
  // other credit amounts on the page.
  const savedValue =
    currentLimit >= ON_DEMAND_UNLIMITED
      ? ''
      : canEdit
        ? String(dollarsToCredits(currentLimit))
        : (formatCreditCost(currentLimit) ?? '')
  const value = draft ?? savedValue
  const pending = userUpdate.isPending || orgUpdate.isPending

  useSettingsUnsavedGuard({
    isDirty:
      canEdit &&
      draft !== null &&
      (draft.trim() === ''
        ? currentLimit < ON_DEMAND_UNLIMITED
        : Number.parseFloat(draft) !== dollarsToCredits(currentLimit)),
    navigationBlocked: pending,
    onDiscard: () => setDraft(null),
  })

  const commit = () => {
    if (!canEdit || draft === null || pending) return
    if (draft.trim() === '') {
      if (currentLimit >= ON_DEMAND_UNLIMITED) setDraft(null)
      return
    }
    const parsedCredits = Number.parseFloat(draft)
    if (Number.isNaN(parsedCredits)) {
      toast.error("Couldn't update usage limit", { description: 'Enter a number' })
      return
    }
    if (parsedCredits === dollarsToCredits(currentLimit)) {
      setDraft(null)
      return
    }
    const minimumCredits = dollarsToCredits(minimumLimit)
    if (parsedCredits < minimumCredits) {
      toast.error("Couldn't update usage limit", {
        description: `Enter at least ${formatCount(minimumCredits)} credits`,
      })
      return
    }

    // Store dollars; the input is credits. Convert once at the boundary.
    const limitDollars = creditsToDollars(parsedCredits)
    const committed = draft
    const onError = (error: unknown) => {
      toastError("Couldn't update usage limit", error)
    }
    const onSuccess = () => setDraft((current) => (current === committed ? null : current))

    if (context === 'organization') {
      if (!organizationId) {
        toast.error("Couldn't update usage limit", {
          description: 'Billing is unavailable. Refresh and try again',
        })
        return
      }
      saveOrgLimit({ organizationId, limit: limitDollars }, { onError, onSuccess })
      return
    }

    saveUserLimit({ limit: limitDollars }, { onError, onSuccess })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setDraft(null)
    }
  }

  return (
    <SettingsSection label='Usage limit'>
      <SettingsRow
        label='Credit limit'
        htmlFor='usage-limit'
        description='Most credits per billing period; 1,000 credits is $5'
      >
        {/*
        Text with a numeric input mode rather than `type='number'`: the native stepper
        is all that type buys and it does not fit the chip chrome. The minimum is
        enforced on commit below, where it can explain itself, rather than by a `min`
        attribute the browser enforces silently.
      */}
        <div className='w-45'>
          <ChipInput
            id='usage-limit'
            aria-label='Credit limit'
            inputMode='numeric'
            value={value}
            // Typing back to the saved value drops the draft, so a later save elsewhere shows through.
            onChange={(e) => setDraft(e.target.value === savedValue ? null : e.target.value)}
            onBlur={commit}
            onKeyDown={handleKeyDown}
            placeholder={
              currentLimit == null
                ? undefined
                : currentLimit >= ON_DEMAND_UNLIMITED
                  ? 'No usage limit'
                  : String(dollarsToCredits(currentLimit))
            }
            disabled={!canEdit || pending}
          />
        </div>
      </SettingsRow>
    </SettingsSection>
  )
}
