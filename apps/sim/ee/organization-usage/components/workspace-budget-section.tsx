'use client'

import { useState } from 'react'
import { Chip, Skeleton } from '@sim/emcn'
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

  return (
    <SettingsSection
      label='Monthly budget'
      action={
        <Chip onClick={() => setModalOpen(true)} disabled={!data}>
          {data?.creditLimit === null ? 'Set budget' : 'Edit budget'}
        </Chip>
      }
    >
      {data ? (
        data.creditLimit === null ? (
          <span className='text-[var(--text-muted)] text-small'>No budget</span>
        ) : (
          <WorkspaceBudgetMeter
            creditsUsed={data.creditsUsed}
            creditLimit={data.creditLimit}
            periodEnd={data.period.end}
          />
        )
      ) : isError ? (
        <SettingsQueryErrorState
          variant='inline'
          error={error}
          fallback='Failed to load the budget'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : (
        <Skeleton className='h-[38px] w-[200px]' />
      )}
      <WorkspaceBudgetModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        organizationId={organizationId}
        workspaceId={workspaceId}
      />
    </SettingsSection>
  )
}
