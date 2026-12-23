'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  Info,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { formatCreditsLabel } from '@/lib/billing/credits/conversion'
import {
  useOrganizationWorkspaceBudget,
  useUpdateWorkspaceBudget,
} from '@/hooks/queries/workspace-budgets'

interface WorkspaceBudgetModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: string
  workspaceId: string
  /** Names the workspace in the title, for a page that lists several. */
  workspaceName?: string
  /** False for a member or retired workspace, which can only have an old budget removed. */
  teamWorkspace: boolean
}

/**
 * Sets a team workspace's monthly credit budget, which replaces member credit limits for runs
 * there. Blank removes the budget. A member workspace can only have an old budget removed.
 */
export function WorkspaceBudgetModal({
  open,
  onOpenChange,
  organizationId,
  workspaceId,
  workspaceName,
  teamWorkspace,
}: WorkspaceBudgetModalProps) {
  /** Owned here so an in-flight save locks every exit, not only Cancel. */
  const updateBudget = useUpdateWorkspaceBudget()
  const close = () => {
    onOpenChange(false)
    updateBudget.reset()
  }

  const title = workspaceName ? `Monthly budget for ${workspaceName}` : 'Monthly budget'

  return (
    <ChipModal
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      dismissDisabled={updateBudget.isPending}
      srTitle={title}
    >
      <ChipModalHeader onClose={close}>{title}</ChipModalHeader>
      {open && (
        <WorkspaceBudgetContent
          organizationId={organizationId}
          workspaceId={workspaceId}
          teamWorkspace={teamWorkspace}
          updateBudget={updateBudget}
          onClose={close}
        />
      )}
    </ChipModal>
  )
}

type UpdateWorkspaceBudget = ReturnType<typeof useUpdateWorkspaceBudget>

interface WorkspaceBudgetContentProps {
  organizationId: string
  workspaceId: string
  teamWorkspace: boolean
  updateBudget: UpdateWorkspaceBudget
  onClose: () => void
}

/**
 * Mounted per open, so the draft is seeded only from a budget fetched successfully since opening:
 * a cached budget may be stale, and saving a stale draft would undo another admin's change. Once
 * seeded the form never remounts, so a later refetch keeps the draft, and a later failed refetch
 * (the open section keeps polling) leaves Save on; a failed first fetch shows its error with Retry
 * and keeps Save off until one succeeds.
 */
function WorkspaceBudgetContent({
  organizationId,
  workspaceId,
  teamWorkspace,
  updateBudget,
  onClose,
}: WorkspaceBudgetContentProps) {
  const [openedAt] = useState(Date.now)
  const { data, dataUpdatedAt, error, isError, isFetching, refetch } =
    useOrganizationWorkspaceBudget(organizationId, workspaceId, { forEditing: true })
  /** Only grows: data fetched since opening stays fetched since opening. */
  const seeded = data !== undefined && dataUpdatedAt >= openedAt

  return (
    <WorkspaceBudgetForm
      key={seeded ? 'ready' : 'loading'}
      organizationId={organizationId}
      workspaceId={workspaceId}
      teamWorkspace={teamWorkspace}
      updateBudget={updateBudget}
      savedLimit={seeded ? (data?.creditLimit ?? null) : undefined}
      loadError={
        !seeded && isError && !isFetching
          ? getErrorMessage(error, "Couldn't load the budget")
          : null
      }
      onRetry={() => void refetch()}
      onClose={onClose}
    />
  )
}

interface WorkspaceBudgetFormProps {
  organizationId: string
  workspaceId: string
  teamWorkspace: boolean
  updateBudget: UpdateWorkspaceBudget
  /** Undefined while loading; null when the workspace has no budget. */
  savedLimit: number | null | undefined
  loadError: string | null
  onRetry: () => void
  onClose: () => void
}

function WorkspaceBudgetForm({
  organizationId,
  workspaceId,
  teamWorkspace,
  updateBudget,
  savedLimit,
  loadError,
  onRetry,
  onClose,
}: WorkspaceBudgetFormProps) {
  const [seededLimit] = useState(savedLimit ?? null)
  const [draft, setDraft] = useState(seededLimit === null ? '' : String(seededLimit))
  /** Only an edited draft can save: a poll that changes the live budget never turns Save on. */
  const [edited, setEdited] = useState(false)

  const isLoading = savedLimit === undefined
  const trimmed = draft.trim()
  const parsedLimit = trimmed === '' ? null : Number(trimmed)
  const isValid =
    trimmed === '' ||
    (parsedLimit !== null && Number.isSafeInteger(parsedLimit) && parsedLimit >= 0)
  const isDirty = edited && parsedLimit !== (savedLimit ?? null)
  const changedUnderneath = !isLoading && savedLimit !== seededLimit
  const isSaving = updateBudget.isPending

  const validationError = isValid
    ? null
    : 'Enter a whole number of credits, or leave blank for no budget'
  const saveError = updateBudget.error
    ? getErrorMessage(updateBudget.error, "Couldn't update the budget. Try again.")
    : null

  const save = (creditLimit: number | null) =>
    updateBudget.mutate({ organizationId, workspaceId, creditLimit }, { onSuccess: onClose })

  if (!teamWorkspace) {
    return (
      <>
        <ChipModalBody>
          <ChipModalDescription>
            This workspace can't have a budget. Remove it so member credit limits apply here.
          </ChipModalDescription>
          <ChipModalError>{saveError ?? loadError}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={onClose}
          cancelDisabled={isSaving}
          secondaryActions={loadError ? [{ label: 'Try again', onClick: onRetry }] : undefined}
          primaryAction={{
            label: isSaving ? 'Removing…' : 'Remove budget',
            onClick: () => save(null),
            disabled: savedLimit === null || isSaving || isLoading || loadError !== null,
          }}
        />
      </>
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
              Credit budget
              <Info side='top'>
                {
                  'Maximum credits per month for all runs in this workspace. Member credit limits do not apply here. 1,000 credits = $5.'
                }
              </Info>
            </span>
          }
          value={draft}
          onChange={(value) => {
            setEdited(true)
            setDraft(value)
          }}
          placeholder='No budget'
          hint={
            changedUnderneath
              ? `Changed to ${savedLimit === null ? 'no budget' : formatCreditsLabel(savedLimit)} since you opened this`
              : 'Leave blank for no budget'
          }
          disabled={isLoading || isSaving}
        />
        <ChipModalError>{validationError ?? saveError ?? loadError}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={isSaving}
        secondaryActions={loadError ? [{ label: 'Try again', onClick: onRetry }] : undefined}
        primaryAction={{
          label: isSaving ? 'Saving…' : 'Save',
          onClick: () => save(parsedLimit),
          disabled: !isValid || !isDirty || isSaving || isLoading || loadError !== null,
        }}
      />
    </>
  )
}
