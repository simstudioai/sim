'use client'

import dynamic from 'next/dynamic'
import { CreditLimitRequestAction } from '@/components/access-requests/credit-limit-request-action'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useWorkspaceBudget } from '@/hooks/queries/workspace-budgets'

/** Loaded only for a workspace that has a budget, which only an Enterprise organization sets. */
const WorkspaceBudgetMeter = dynamic(
  () =>
    import('@/ee/organization-usage/components/workspace-budget-meter').then(
      (m) => m.WorkspaceBudgetMeter
    ),
  { loading: () => null }
)

interface CurrentWorkspaceBudgetProps {
  workspaceId: string
}

/** The current workspace's monthly credit budget, shown only when it has one; runs here answer to it instead of member credit limits. */
export function CurrentWorkspaceBudget({ workspaceId }: CurrentWorkspaceBudgetProps) {
  const { hosted } = useDeploymentShape()
  /** Only a workspace's admins can request a higher budget, so only they discover it. */
  const { canAdmin } = useUserPermissionsContext()
  const { data, error, isError, isFetching, refetch } = useWorkspaceBudget(workspaceId, {
    enabled: hosted,
  })
  if (!hosted) return null
  if (!data && isError) {
    return (
      <SettingsSection label='Workspace budget'>
        <SettingsQueryErrorState
          variant='inline'
          error={error}
          fallback='Failed to load the budget'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      </SettingsSection>
    )
  }
  if (!data || data.creditLimit === null) return null

  return (
    <SettingsSection
      label='Workspace budget'
      action={
        canAdmin ? (
          <CreditLimitRequestAction
            scope={{ kind: 'workspace', workspaceId }}
            targetKind='workspace_usage_limit'
          />
        ) : null
      }
    >
      <div className='flex flex-col gap-3'>
        {isError ? (
          <SettingsQueryErrorState
            variant='inline'
            error={error}
            fallback='Failed to refresh the budget'
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        ) : null}
        <WorkspaceBudgetMeter budget={{ ...data, creditLimit: data.creditLimit }} />
      </div>
    </SettingsSection>
  )
}
