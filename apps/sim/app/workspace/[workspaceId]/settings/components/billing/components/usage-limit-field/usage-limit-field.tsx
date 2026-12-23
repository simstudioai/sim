'use client'

import { useEffect, useRef, useState } from 'react'
import { ChipInput, toast } from '@sim/emcn'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { ON_DEMAND_UNLIMITED } from '@/lib/billing/constants'
import {
  creditsToDollars,
  dollarsToCredits,
  formatCreditCost,
} from '@/lib/billing/credits/conversion'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUpdateOrganizationUsageLimit } from '@/hooks/queries/organization'
import { useUpdateUsageLimit } from '@/hooks/queries/subscription'
import { useDebounce } from '@/hooks/use-debounce'

/** Delay before a usage-limit edit is auto-saved once the user stops typing. */
const AUTOSAVE_DELAY_MS = 1000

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
 * Editable usage-limit field. Seeds from the resolved limit and
 * auto-saves a debounced, validated value to either the user or the
 * organization — matching the Subscription tab's edit logic. When the viewer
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
  const debouncedDraft = useDebounce(draft, AUTOSAVE_DELAY_MS)
  // A limit the viewer can edit stays a bare number to type over; a read-only one reads like the
  // other credit amounts on the page.
  const value =
    draft ??
    (currentLimit >= ON_DEMAND_UNLIMITED
      ? ''
      : canEdit
        ? String(dollarsToCredits(currentLimit))
        : (formatCreditCost(currentLimit) ?? ''))
  const currentLimitRef = useRef(currentLimit)
  const draftRef = useRef(draft)
  const pendingRef = useRef(false)
  const pending = userUpdate.isPending || orgUpdate.isPending
  useEffect(() => {
    currentLimitRef.current = currentLimit
    draftRef.current = draft
    pendingRef.current = pending
  }, [currentLimit, draft, pending])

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

  useEffect(() => {
    if (
      !canEdit ||
      debouncedDraft === null ||
      draftRef.current !== debouncedDraft ||
      pendingRef.current
    )
      return
    const currentLimit = currentLimitRef.current
    if (currentLimit == null) return
    if (debouncedDraft.trim() === '') {
      if (currentLimit >= ON_DEMAND_UNLIMITED)
        setDraft((current) => (current === debouncedDraft ? null : current))
      return
    }
    const parsedCredits = Number.parseFloat(debouncedDraft)
    if (Number.isNaN(parsedCredits)) {
      toast.error("Couldn't update usage limit", { description: 'Enter a number' })
      return
    }
    if (parsedCredits === dollarsToCredits(currentLimit)) {
      setDraft((current) => (current === debouncedDraft ? null : current))
      return
    }
    const minimumCredits = dollarsToCredits(minimumLimit)
    if (parsedCredits < minimumCredits) {
      toast.error("Couldn't update usage limit", {
        description: `Enter at least ${minimumCredits.toLocaleString()} credits`,
      })
      return
    }

    // Store dollars; the input is credits. Convert once at the boundary.
    const limitDollars = creditsToDollars(parsedCredits)
    const onError = (error: unknown) => {
      toast.error("Couldn't update usage limit", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }

    const onSuccess = () => setDraft((current) => (current === debouncedDraft ? null : current))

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
  }, [debouncedDraft, minimumLimit, canEdit, context, organizationId, saveOrgLimit, saveUserLimit])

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
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              currentLimit == null
                ? 'Enter monthly usage limit'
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
