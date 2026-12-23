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
 * own limit but the organization's owner. Blank removes the default.
 */
export function DefaultMemberLimitModal({
  open,
  onOpenChange,
  organizationId,
}: DefaultMemberLimitModalProps) {
  /** Owned here so an in-flight save locks every exit, not only Cancel. */
  const updateLimit = useUpdateOrganizationDefaultMemberUsageLimit()
  const close = () => {
    onOpenChange(false)
    updateLimit.reset()
  }

  return (
    <ChipModal
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      dismissDisabled={updateLimit.isPending}
      srTitle='Default member limit'
    >
      <ChipModalHeader onClose={close}>Default member limit</ChipModalHeader>
      {open && (
        <DefaultMemberLimitContent
          organizationId={organizationId}
          updateLimit={updateLimit}
          onClose={close}
        />
      )}
    </ChipModal>
  )
}

type UpdateDefaultMemberLimit = ReturnType<typeof useUpdateOrganizationDefaultMemberUsageLimit>

interface DefaultMemberLimitContentProps {
  organizationId: string
  updateLimit: UpdateDefaultMemberLimit
  onClose: () => void
}

/**
 * Mounted per open, so the draft is seeded only from a value fetched successfully since opening:
 * a cached default may be stale, and saving a stale draft would undo another admin's change.
 * Once seeded the form never remounts, so a later refetch (after a failed save, say) keeps the
 * draft; a failed fetch shows its error with Retry and keeps Save off until one succeeds.
 */
function DefaultMemberLimitContent({
  organizationId,
  updateLimit,
  onClose,
}: DefaultMemberLimitContentProps) {
  const [openedAt] = useState(Date.now)
  const { data, dataUpdatedAt, error, isError, isFetching, refetch } =
    useOrganizationDefaultMemberUsageLimit(organizationId)
  /** Only grows: data fetched since opening stays fetched since opening. */
  const seeded = data !== undefined && dataUpdatedAt >= openedAt

  return (
    <DefaultMemberLimitForm
      key={seeded ? 'ready' : 'loading'}
      organizationId={organizationId}
      updateLimit={updateLimit}
      savedLimit={seeded ? data.creditLimit : undefined}
      loadError={
        isError && !isFetching ? getErrorMessage(error, "Couldn't load the default limit") : null
      }
      onRetry={() => void refetch()}
      onClose={onClose}
    />
  )
}

interface DefaultMemberLimitFormProps {
  organizationId: string
  updateLimit: UpdateDefaultMemberLimit
  /** Undefined while loading; null when no default is set. */
  savedLimit: number | null | undefined
  loadError: string | null
  onRetry: () => void
  onClose: () => void
}

function DefaultMemberLimitForm({
  organizationId,
  updateLimit,
  savedLimit,
  loadError,
  onRetry,
  onClose,
}: DefaultMemberLimitFormProps) {
  /** The default the draft was seeded from: a later refetch never makes an untouched draft dirty. */
  const [seededLimit] = useState(savedLimit ?? null)
  const [draft, setDraft] = useState(seededLimit === null ? '' : String(seededLimit))
  const [error, setError] = useState<string | null>(null)

  const isLoading = savedLimit === undefined
  const trimmed = draft.trim()
  const parsedLimit = trimmed === '' ? null : Number(trimmed)
  const isValid =
    trimmed === '' ||
    (parsedLimit !== null && Number.isSafeInteger(parsedLimit) && parsedLimit >= 0)
  const isDirty = parsedLimit !== seededLimit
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
        onError: (err) =>
          setError(getErrorMessage(err, "Couldn't update default limit. Try again.")),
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
                  'Maximum credits per billing period for each member without their own limit, except the owner. 1,000 credits = $5.'
                }
              </Info>
            </span>
          }
          value={draft}
          onChange={setDraft}
          placeholder='No limit'
          hint='Leave blank for no default'
          disabled={isLoading || isSaving}
        />
        <ChipModalError>{error ?? loadError}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={isSaving}
        secondaryActions={loadError ? [{ label: 'Try again', onClick: onRetry }] : undefined}
        primaryAction={{
          label: isSaving ? 'Saving…' : 'Save',
          onClick: handleSave,
          disabled: !isValid || !isDirty || isSaving || isLoading || loadError !== null,
        }}
      />
    </>
  )
}
