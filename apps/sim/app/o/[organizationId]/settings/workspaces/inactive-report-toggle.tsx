'use client'

import { Switch, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import {
  useInactiveWorkspaceReport,
  useSetInactiveWorkspaceReport,
} from '@/hooks/queries/organization-workspaces'

interface InactiveReportToggleProps {
  organizationId: string
}

/** Turns the monthly email of these inactive workspaces to owners and admins on or off. */
export function InactiveReportToggle({ organizationId }: InactiveReportToggleProps) {
  const report = useInactiveWorkspaceReport(organizationId)
  const update = useSetInactiveWorkspaceReport()

  if (report.error && !report.data) {
    return (
      <SettingsQueryErrorState
        variant='inline'
        error={report.error}
        fallback='Failed to load the report setting'
        isRetrying={report.isFetching}
        onRetry={() => void report.refetch()}
      />
    )
  }

  return (
    <SettingsRow
      label='Email this list to owners and admins monthly'
      htmlFor='inactive-workspace-report'
    >
      <Switch
        id='inactive-workspace-report'
        checked={report.data?.enabled ?? false}
        disabled={!report.data || update.isPending}
        onCheckedChange={(enabled) =>
          update.mutate(
            { organizationId, enabled },
            { onError: (error) => toast.error(getErrorMessage(error, 'Failed to save setting')) }
          )
        }
      />
    </SettingsRow>
  )
}
