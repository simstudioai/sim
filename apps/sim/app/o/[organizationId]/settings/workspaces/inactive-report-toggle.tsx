'use client'

import { Switch, toast } from '@sim/emcn'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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
  const data = isBlockingQueryError(report) ? undefined : report.data
  const loadError = report.error && (
    <SettingsQueryErrorState
      error={report.error}
      fallback="Couldn't load the report setting"
      isRetrying={report.isFetching}
      onRetry={() => void report.refetch()}
    />
  )
  if (!data) return loadError

  return (
    <>
      {loadError}
      <SettingsSection label='Monthly report'>
        <SettingsRow
          label='Email this list'
          htmlFor='inactive-workspace-report'
          description='Send it to owners and admins every month'
        >
          <Switch
            id='inactive-workspace-report'
            checked={data.enabled}
            disabled={update.isPending}
            onCheckedChange={(enabled) =>
              update.mutate(
                { organizationId, enabled },
                {
                  onError: (error) =>
                    toast.error("Couldn't save the report setting", {
                      description: getUserFacingErrorMessage(error, ''),
                    }),
                }
              )
            }
          />
        </SettingsRow>
      </SettingsSection>
    </>
  )
}
