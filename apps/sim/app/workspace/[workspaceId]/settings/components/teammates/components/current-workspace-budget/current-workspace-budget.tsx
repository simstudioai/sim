'use client'

import { Badge } from '@sim/emcn'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { CreditLimitRequestAction } from '@/ee/access-requests/components/credit-limit-request-action'
import { WorkspaceBudgetMeter } from '@/ee/organization-usage/components/workspace-budget-meter'
import { useWorkspaceBudget } from '@/hooks/queries/workspace-budgets'

interface CurrentWorkspaceBudgetProps {
  workspaceId: string
}

/** The current workspace's monthly credit budget, shown only when it has one; runs here answer to it instead of member credit limits. */
export function CurrentWorkspaceBudget({ workspaceId }: CurrentWorkspaceBudgetProps) {
  const { hosted } = useDeploymentShape()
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
        <BudgetIncreaseAction workspaceId={workspaceId} pendingRequestId={data.pendingRequestId} />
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

interface BudgetIncreaseActionProps {
  workspaceId: string
  pendingRequestId: string | null
}

/**
 * Admins only: "Request pending" while any admin's budget request is open, otherwise the request
 * action, which shows once the server confirms the admin can file one.
 */
function BudgetIncreaseAction({ workspaceId, pendingRequestId }: BudgetIncreaseActionProps) {
  const { canAdmin } = useUserPermissionsContext()
  if (!canAdmin) return null
  if (pendingRequestId)
    return (
      <Badge variant='gray' size='sm'>
        Request pending
      </Badge>
    )
  return (
    <CreditLimitRequestAction
      scope={{ kind: 'workspace', workspaceId }}
      targetKind='workspace_usage_limit'
    />
  )
}
