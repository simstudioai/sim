'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { QueryLoadError } from '@/components/resource-states'
import {
  getUserFacingErrorMessage,
  isBlockingQueryError,
  readableData,
} from '@/lib/api/client/errors'
import type { MemberCreditLimit } from '@/lib/billing/application/usage-limit-validation'
import { CREDIT_RATE_LABEL } from '@/lib/billing/credits/conversion'
import {
  useOrganizationMemberUsageLimit,
  useUpdateOrganizationMemberUsageLimit,
} from '@/hooks/queries/organization'

export interface ManageCreditsTarget {
  userId: string
  name: string
  /**
   * Optional: only ever read as a fallback when `name` is blank. Callers that
   * already resolved a display name — the usage panel resolves name-or-email
   * server-side — have nothing to add here.
   */
  email?: string
}

interface ManageCreditsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: string
  member: ManageCreditsTarget | null
}

/**
 * Modal for viewing a member's credits used in the organization's workspaces and
 * setting their per-member credit limit. "Credits used" is a read-only chip;
 * "Credit limit" is editable, and blank follows the organization's default member
 * limit (no limit when it sets none, or for the owner, whom it never covers). When
 * a default covers the member, the footer can exempt them from it, or return one
 * with their own setting to it. Hosted-only feature — surfaced only from the
 * Organization tab, which already requires hosted + Team plan.
 */
export function ManageCreditsModal({
  open,
  onOpenChange,
  organizationId,
  member,
}: ManageCreditsModalProps) {
  const userId = member?.userId
  const usageLimit = useOrganizationMemberUsageLimit(organizationId, userId, open)
  const { isLoading } = usageLimit
  const loadFailed = isBlockingQueryError(usageLimit)
  const data = readableData(usageLimit)
  const updateLimit = useUpdateOrganizationMemberUsageLimit()

  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  // Seed the draft from server data only until the admin starts typing, so a
  // background refetch (window focus, post-save invalidation) can't clobber an
  // in-progress edit. Closing forgets both, so the next open seeds again.
  const [hasEdited, setHasEdited] = useState(false)
  const [seededFrom, setSeededFrom] = useState<typeof data>(undefined)
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (!open) {
      setHasEdited(false)
      setSeededFrom(undefined)
    }
  }
  if (open && data && !hasEdited && seededFrom !== data) {
    setSeededFrom(data)
    setDraft(typeof data.memberCreditLimit === 'number' ? String(data.memberCreditLimit) : '')
    setError(null)
  }

  const trimmed = draft.trim()
  const parsedLimit = trimmed === '' ? null : Number(trimmed)
  const isValid =
    trimmed === '' ||
    (parsedLimit !== null && Number.isSafeInteger(parsedLimit) && parsedLimit >= 0)
  const currentSetting = data?.memberCreditLimit ?? null
  const isOwner = data?.isOrganizationOwner ?? false
  /** The default this person follows without their own limit; it never covers the owner. */
  const defaultLimit = isOwner ? null : (data?.defaultCreditLimit ?? null)
  /** A member row with no limit: no cap applies to them, even with a default. */
  const hasNoCapOverride = data?.limitSource === 'member' && currentSetting === null
  /** A blank field shows the no-cap override too; only the footer actions set or clear it. */
  const isDirty = parsedLimit === null ? currentSetting !== null : parsedLimit !== currentSetting
  const isSaving = updateLimit.isPending
  const defaultLabel =
    defaultLimit === null
      ? null
      : `Using organization default (${formatCount(defaultLimit)} credits)`

  const creditsUsed = data ? formatCount(data.creditsUsed) : '—'
  const creditsUsedTitle = data
    ? `Credits used this ${data.billingInterval === 'year' ? 'year' : 'month'}`
    : 'Credits used'

  const saveSetting = (creditLimit: MemberCreditLimit) => {
    if (!userId) return
    setError(null)
    updateLimit.mutate(
      { orgId: organizationId, userId, creditLimit },
      {
        onSuccess: () => onOpenChange(false),
        onError: (err) =>
          setError(getUserFacingErrorMessage(err, "Couldn't update credit limit. Try again")),
      }
    )
  }

  const handleSave = () => {
    if (!isValid) {
      setError(
        defaultLimit === null
          ? 'Enter a whole number of credits, or leave blank for no limit'
          : 'Enter a whole number of credits, or leave blank to use the organization default'
      )
      return
    }
    saveSetting(parsedLimit)
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Manage credits'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>
        {member ? `Manage credits — ${member.name || member.email}` : 'Manage credits'}
      </ChipModalHeader>
      <ChipModalBody>
        {loadFailed && (
          <QueryLoadError query={usageLimit} fallback="Couldn't load this member's credits" />
        )}
        <ChipModalField
          type='copy'
          title={creditsUsedTitle}
          value={isLoading ? '' : creditsUsed}
          copyLabel='Copy credits used'
        />
        {/*
          Text with a numeric input mode, not `inputType='number'` — the same choice
          the retry settings field documents. The native stepper is all the number
          type buys, and it paints browser chrome inside a flat chip surface. It also
          reports `''` for anything the browser considers invalid, so a typo arrived
          here indistinguishable from a cleared field and saved as "no limit"; as text
          it reaches the `Number.isSafeInteger` check below and is refused.
        */}
        <ChipModalField
          type='input'
          inputMode='numeric'
          title='Credit limit'
          value={draft}
          onChange={(value) => {
            setHasEdited(true)
            setDraft(value)
          }}
          placeholder={
            defaultLimit === null || hasNoCapOverride ? 'No limit' : 'Organization default'
          }
          hint={[
            `Most credits per billing period; ${CREDIT_RATE_LABEL}`,
            isOwner
              ? 'A limit on the owner also stops scheduled and automated runs. Leave blank for no limit'
              : hasNoCapOverride
                ? defaultLimit === null
                  ? undefined
                  : 'No limit, even with the organization default'
                : currentSetting === null && defaultLabel
                  ? defaultLabel
                  : defaultLimit === null
                    ? 'Leave blank for no limit'
                    : 'Leave blank to use the organization default',
          ]
            .filter(Boolean)
            .join('. ')}
          disabled={!data || isSaving}
        />
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        cancelDisabled={isSaving}
        secondaryActions={
          defaultLimit === null
            ? undefined
            : [
                ...(data?.limitSource === 'member'
                  ? [
                      {
                        label: 'Reset to default',
                        onClick: () => saveSetting(null),
                        disabled: !data || isSaving,
                      },
                    ]
                  : []),
                ...(hasNoCapOverride
                  ? []
                  : [
                      {
                        label: 'No limit',
                        onClick: () => saveSetting('unlimited'),
                        disabled: !data || isSaving,
                      },
                    ]),
              ]
        }
        primaryAction={{
          label: isSaving ? 'Saving…' : 'Save',
          onClick: handleSave,
          disabled: !isValid || !isDirty || isSaving || !data,
        }}
      />
    </ChipModal>
  )
}
