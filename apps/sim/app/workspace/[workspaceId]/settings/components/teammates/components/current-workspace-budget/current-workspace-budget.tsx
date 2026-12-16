'use client'

import { Badge } from '@sim/emcn'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { RequestAccessAction } from '@/ee/access-requests/components/request-access-action'
import { WorkspaceBudgetMeter } from '@/ee/organization-usage/components/workspace-budget-meter'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'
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
 * For a workspace admin, the only viewer the server lets request a budget increase: the request,
 * or that one is pending, whichever admin filed it.
 */
function BudgetIncreaseAction({ workspaceId, pendingRequestId }: BudgetIncreaseActionProps) {
  const scope = { kind: 'workspace', workspaceId } as const
  const discovery = useDiscoverAccessRequests({
    ...scope,
    targetKind: 'workspace_usage_limit',
    limit: 1,
    offset: 0,
  })
  const entry = discovery.data?.enabled
    ? discovery.data.entries.find((candidate) => candidate.state === 'requestable')
    : undefined
  if (!entry) return null
  if (pendingRequestId)
    return (
      <Badge variant='gray' size='sm'>
        Request pending
      </Badge>
    )
  return <RequestAccessAction scope={scope} target={entry.target} label={entry.label} />
}
