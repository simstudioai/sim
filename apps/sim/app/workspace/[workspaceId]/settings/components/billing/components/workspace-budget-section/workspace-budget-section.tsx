'use client'

import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { WorkspaceBudgetMeter } from '@/ee/organization-usage/components/workspace-budget-meter'
import { useWorkspaceBudget } from '@/hooks/queries/workspace-budgets'

interface WorkspaceBudgetSectionProps {
  workspaceId: string
}

/** The current workspace's monthly credit budget, shown only when it has one. */
export function WorkspaceBudgetSection({ workspaceId }: WorkspaceBudgetSectionProps) {
  const { hosted } = useDeploymentShape()
  const { data } = useWorkspaceBudget(workspaceId, { enabled: hosted })
  if (!hosted || !data || data.creditLimit === null) return null

  return (
    <SettingsSection label='Workspace budget'>
      <WorkspaceBudgetMeter
        creditsUsed={data.creditsUsed}
        creditLimit={data.creditLimit}
        periodEnd={data.period.end}
      />
    </SettingsSection>
  )
}
