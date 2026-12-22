'use client'

import { useState } from 'react'
import { Chip, Skeleton } from '@sim/emcn'
import type { WorkspaceBudgetData } from '@/lib/api/contracts/workspace-budgets'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { WorkspaceBudgetMeter } from '@/ee/organization-usage/components/workspace-budget-meter'
import { WorkspaceBudgetModal } from '@/ee/organization-usage/components/workspace-budget-modal'
import { useOrganizationWorkspaceBudget } from '@/hooks/queries/workspace-budgets'

interface WorkspaceBudgetSectionProps {
  organizationId: string
  workspaceId: string
}

/** The workspace drill-down's monthly credit budget, with the modal that sets it. */
export function WorkspaceBudgetSection({
  organizationId,
  workspaceId,
}: WorkspaceBudgetSectionProps) {
  const [modalOpen, setModalOpen] = useState(false)
  const { data, error, isError, isFetching, refetch } = useOrganizationWorkspaceBudget(
    organizationId,
    workspaceId
  )

  /**
   * A deleted workspace, still listed for its past usage, has no budget to manage, and a member
   * workspace can only have one cleared.
   */
  if (data === null || (data && !data.teamWorkspace && data.creditLimit === null)) return null
  const teamWorkspace = data?.teamWorkspace ?? true
  const actionLabel = !teamWorkspace
    ? 'Remove budget'
    : typeof data?.creditLimit === 'number'
      ? 'Edit budget'
      : 'Set budget'

  return (
    <SettingsSection
      label={teamWorkspace ? 'Monthly budget' : 'Monthly budget (member workspace)'}
      action={
        <Chip onClick={() => setModalOpen(true)} disabled={!data}>
          {actionLabel}
        </Chip>
      }
    >
      <WorkspaceBudgetBody
        budget={data}
        error={isError ? error : null}
        isRetrying={isFetching}
        onRetry={() => void refetch()}
      />
      <WorkspaceBudgetModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        organizationId={organizationId}
        workspaceId={workspaceId}
        teamWorkspace={teamWorkspace}
      />
    </SettingsSection>
  )
}

interface WorkspaceBudgetBodyProps {
  budget: WorkspaceBudgetData | undefined
  error: unknown
  isRetrying: boolean
  onRetry: () => void
}

function WorkspaceBudgetBody({ budget, error, isRetrying, onRetry }: WorkspaceBudgetBodyProps) {
  if (!budget) {
    return error ? (
      <SettingsQueryErrorState
        variant='inline'
        error={error}
        fallback='Failed to load the budget'
        isRetrying={isRetrying}
        onRetry={onRetry}
      />
    ) : (
      <Skeleton className='h-[44px] w-[200px]' />
    )
  }
  return (
    <div className='flex flex-col gap-3'>
      {error ? (
        <SettingsQueryErrorState
          variant='inline'
          error={error}
          fallback='Failed to refresh the budget'
          isRetrying={isRetrying}
          onRetry={onRetry}
        />
      ) : null}
      {budget.creditLimit === null ? (
        <span className='text-caption text-[var(--text-muted)]'>No budget</span>
      ) : (
        <WorkspaceBudgetMeter budget={{ ...budget, creditLimit: budget.creditLimit }} />
      )}
    </div>
  )
}
