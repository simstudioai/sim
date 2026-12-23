'use client'

import { Switch } from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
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
  const data = readableData(report)
  const loadError = report.error && (
    <QueryLoadError query={report} fallback="Couldn't load the report setting" />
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
                  onError: (error) => toastError("Couldn't save the report setting", error),
                }
              )
            }
          />
        </SettingsRow>
      </SettingsSection>
    </>
  )
}
