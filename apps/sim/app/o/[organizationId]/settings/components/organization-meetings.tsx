'use client'

import { Switch, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type { UpdateMeetingSettingsBody } from '@/lib/api/contracts/meeting-settings'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useMeetingSettings, useUpdateMeetingSettings } from '@/hooks/queries/meeting-settings'

interface OrganizationMeetingsProps {
  organizationId: string
}

export function OrganizationMeetings({ organizationId }: OrganizationMeetingsProps) {
  const { data: settings, error, isFetching, refetch } = useMeetingSettings(organizationId)
  const update = useUpdateMeetingSettings()

  const save = async (patch: UpdateMeetingSettingsBody) => {
    try {
      await update.mutateAsync({ organizationId, patch })
    } catch (updateError) {
      toast.error(getErrorMessage(updateError, "Couldn't save meeting settings"))
    }
  }

  if (!settings) {
    return (
      <SettingsPanel>
        {error ? (
          <SettingsQueryErrorState
            variant='inline'
            error={error}
            fallback='Failed to load meeting settings'
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        ) : null}
      </SettingsPanel>
    )
  }

  return (
    <SettingsPanel>
      <SettingsSection label='Sharing'>
        <SettingsRow
          label='Include transcripts in shared meetings'
          htmlFor='meeting-transcript-sharing'
        >
          <Switch
            id='meeting-transcript-sharing'
            checked={settings.transcriptSharing}
            onCheckedChange={(transcriptSharing) => void save({ transcriptSharing })}
            disabled={update.isPending}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection label='Recording'>
        <div className='flex flex-col gap-4'>
          <SettingsRow
            label='Remind people to let others know before recording'
            htmlFor='meeting-consent-reminder'
          >
            <Switch
              id='meeting-consent-reminder'
              checked={settings.consentReminder}
              onCheckedChange={(consentReminder) => void save({ consentReminder })}
              disabled={update.isPending}
            />
          </SettingsRow>
          <SettingsRow
            label='Transcribe meetings again after they end, for a more accurate transcript'
            htmlFor='meeting-transcript-refinement'
          >
            <Switch
              id='meeting-transcript-refinement'
              checked={settings.transcriptRefinement}
              onCheckedChange={(transcriptRefinement) => void save({ transcriptRefinement })}
              disabled={update.isPending}
            />
          </SettingsRow>
        </div>
      </SettingsSection>
    </SettingsPanel>
  )
}
