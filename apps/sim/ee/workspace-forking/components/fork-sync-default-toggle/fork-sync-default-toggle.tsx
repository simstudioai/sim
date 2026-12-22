'use client'

import { Switch, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { useUpdateForkSyncDefault } from '@/ee/workspace-forking/hooks/workspace-fork'

interface ForkSyncDefaultToggleProps {
  workspaceId: string
  /** The lineage's stored policy: true means new workflows start outside fork sync. */
  excludeNewWorkflows: boolean
}

/**
 * Whether a newly created workflow in this lineage joins fork sync automatically.
 *
 * Positive polarity, matching the checkbox list below it; this component owns the inversion
 * from the stored `forkSyncNewWorkflowsExcluded`. The write reaches every workspace in the
 * lineage and is forward-only: no existing workflow moves.
 */
export function ForkSyncDefaultToggle({
  workspaceId,
  excludeNewWorkflows,
}: ForkSyncDefaultToggleProps) {
  const updateDefault = useUpdateForkSyncDefault()

  return (
    <SettingsRow
      label='Sync new workflows by default'
      htmlFor='fork-sync-new-workflows'
      description='Applies to this workspace and every workspace connected to it by forking.'
    >
      <Switch
        id='fork-sync-new-workflows'
        checked={!excludeNewWorkflows}
        disabled={updateDefault.isPending}
        onCheckedChange={(sync) =>
          updateDefault.mutate(
            { workspaceId, body: { excludeNewWorkflows: !sync } },
            {
              onError: (error) =>
                toast.error(getErrorMessage(error, 'Failed to update the fork sync default')),
            }
          )
        }
      />
    </SettingsRow>
  )
}
