'use client'

import dynamic from 'next/dynamic'
import { CreditLimitRequestAction } from '@/components/access-requests/credit-limit-request-action'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { useWorkspaceBudget } from '@/hooks/queries/workspace-budgets'

/** Loaded only for a workspace that has a budget, which only an Enterprise organization sets. */
const BudgetSection = dynamic(
  () =>
    import('@/ee/organization-usage/components/workspace-budget-section').then(
      (m) => m.BudgetSection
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
  const { hasAdminRole: canAdmin } = useUserPermissionsContext()
  const { data, error, isError, isFetching, refetch } = useWorkspaceBudget(workspaceId, {
    enabled: hosted,
  })
  if (!hosted) return null
  if (data ? data.creditLimit === null : !isError) return null

  return (
    <BudgetSection
      label='Workspace budget'
      action={
        data && canAdmin ? (
          <CreditLimitRequestAction
            scope={{ kind: 'workspace', workspaceId }}
            targetKind='workspace_usage_limit'
          />
        ) : null
      }
      budget={data}
      error={isError ? error : null}
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )
}
