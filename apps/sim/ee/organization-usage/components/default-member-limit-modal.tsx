'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  Info,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import {
  useOrganizationDefaultMemberUsageLimit,
  useUpdateOrganizationDefaultMemberUsageLimit,
} from '@/hooks/queries/organization'

interface DefaultMemberLimitModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: string
}

/**
 * Sets the organization's default member credit limit: the cap for everyone without their
 * own limit, owners and admins included. Blank removes the default.
 */
export function DefaultMemberLimitModal({
  open,
  onOpenChange,
  organizationId,
}: DefaultMemberLimitModalProps) {
  const { data, error } = useOrganizationDefaultMemberUsageLimit(organizationId, open)

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Default member limit'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Default member limit</ChipModalHeader>
      {/* Remounts per open and once loaded, so the draft starts from the saved value. */}
      <DefaultMemberLimitForm
        key={`${open}-${data ? 'ready' : 'loading'}`}
        organizationId={organizationId}
        savedLimit={data?.creditLimit}
        loadError={error ? getErrorMessage(error, 'Failed to load the default limit') : null}
        onClose={() => onOpenChange(false)}
      />
    </ChipModal>
  )
}

interface DefaultMemberLimitFormProps {
  organizationId: string
  /** Undefined while loading; null when no default is set. */
  savedLimit: number | null | undefined
  loadError: string | null
  onClose: () => void
}

function DefaultMemberLimitForm({
  organizationId,
  savedLimit,
  loadError,
  onClose,
}: DefaultMemberLimitFormProps) {
  const updateLimit = useUpdateOrganizationDefaultMemberUsageLimit()
  const [draft, setDraft] = useState(
    savedLimit === null || savedLimit === undefined ? '' : String(savedLimit)
  )
  const [error, setError] = useState<string | null>(null)

  const isLoading = savedLimit === undefined
  const trimmed = draft.trim()
  const parsedLimit = trimmed === '' ? null : Number(trimmed)
  const isValid =
    trimmed === '' || (parsedLimit !== null && Number.isInteger(parsedLimit) && parsedLimit >= 0)
  const isDirty = parsedLimit !== (savedLimit ?? null)
  const isSaving = updateLimit.isPending

  const handleSave = () => {
    if (!isValid) {
      setError('Enter a whole number of credits, or leave blank for no default.')
      return
    }
    setError(null)
    updateLimit.mutate(
      { orgId: organizationId, creditLimit: parsedLimit },
      {
        onSuccess: onClose,
        onError: (err) => setError(getErrorMessage(err, 'Failed to update default limit')),
      }
    )
  }

  return (
    <>
      <ChipModalBody>
        {/* Text with a numeric input mode, as in the member credit limit field. */}
        <ChipModalField
          type='input'
          inputMode='numeric'
          title={
            <span className='inline-flex items-center gap-1.5'>
              Credit limit
              <Info side='top'>
                {
                  'Maximum credits per billing period for each member without their own limit. 1,000 credits = $5.'
                }
              </Info>
            </span>
          }
          value={draft}
          onChange={setDraft}
          placeholder='No limit'
          hint='Leave blank for no default.'
          disabled={isLoading || isSaving}
        />
        <ChipModalError>{error ?? loadError}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={isSaving}
        primaryAction={{
          label: isSaving ? 'Saving…' : 'Save',
          onClick: handleSave,
          disabled: !isValid || !isDirty || isSaving || isLoading,
        }}
      />
    </>
  )
}
