'use client'

import { Label, Switch, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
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

  return (
    <div className='flex items-center justify-between gap-3'>
      <Label htmlFor='inactive-workspace-report'>
        Email owners and admins this list every month
      </Label>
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
    </div>
  )
}
