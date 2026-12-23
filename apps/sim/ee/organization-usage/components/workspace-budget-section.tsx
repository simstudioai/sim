'use client'

import { type ReactNode, useState } from 'react'
import { Chip } from '@sim/emcn'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { WorkspaceBudgetData } from '@/lib/api/contracts/workspace-budgets'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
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
  const budgetQuery = useOrganizationWorkspaceBudget(organizationId, workspaceId)
  const { error, isError, isFetching, refetch } = budgetQuery
  const data = isBlockingQueryError(budgetQuery) ? undefined : budgetQuery.data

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
    <>
      <BudgetSection
        label={teamWorkspace ? 'Workspace budget' : 'Member workspace budget'}
        action={
          <Chip onClick={() => setModalOpen(true)} disabled={!data}>
            {actionLabel}
          </Chip>
        }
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
    </>
  )
}

interface BudgetSectionProps {
  label: string
  /** Set, edit or request a higher budget, by who is looking. */
  action?: ReactNode
  budget: WorkspaceBudgetData | undefined
  error: unknown
  isRetrying: boolean
  onRetry: () => void
}

/**
 * The one workspace budget row: credits used of the monthly budget as a figure and a meter, its
 * reset date, and the viewer's action. Teammates, Insights and Workspace people all render it.
 */
export function BudgetSection({
  label,
  action,
  budget,
  error,
  isRetrying,
  onRetry,
}: BudgetSectionProps) {
  return (
    <SettingsSection label={label} action={action}>
      <BudgetBody budget={budget} error={error} isRetrying={isRetrying} onRetry={onRetry} />
    </SettingsSection>
  )
}

function BudgetBody({
  budget,
  error,
  isRetrying,
  onRetry,
}: Omit<BudgetSectionProps, 'label' | 'action'>) {
  if (!budget) {
    return error ? (
      <SettingsQueryErrorState
        error={error}
        fallback="Couldn't load the budget"
        isRetrying={isRetrying}
        onRetry={onRetry}
      />
    ) : null
  }
  return (
    <div className='flex flex-col gap-3'>
      {error ? (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't refresh the budget"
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
