'use client'

import { Switch, toast } from '@sim/emcn'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { UpdateMeetingSettingsBody } from '@/lib/api/contracts/meeting-settings'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useMeetingSettings, useUpdateMeetingSettings } from '@/hooks/queries/meeting-settings'

interface OrganizationMeetingsProps {
  organizationId: string
}

export function OrganizationMeetings({ organizationId }: OrganizationMeetingsProps) {
  const meetingSettings = useMeetingSettings(organizationId)
  const { error, isFetching, refetch } = meetingSettings
  const settings = isBlockingQueryError(meetingSettings) ? undefined : meetingSettings.data
  const update = useUpdateMeetingSettings()

  const save = async (patch: UpdateMeetingSettingsBody) => {
    try {
      await update.mutateAsync({ organizationId, patch })
    } catch (updateError) {
      toast.error("Couldn't save meeting settings", {
        description: getUserFacingErrorMessage(updateError, ''),
      })
    }
  }

  return (
    <SettingsPanel>
      {error && (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load meeting settings"
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}
      {settings && (
        <>
          <SettingsSection label='Sharing'>
            <SettingsRow
              label='Share transcripts'
              htmlFor='meeting-transcript-sharing'
              description='Include the transcript when someone shares a meeting'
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
            <SettingsRow
              label='Recording reminder'
              htmlFor='meeting-consent-reminder'
              description='Remind people to tell others before recording'
            >
              <Switch
                id='meeting-consent-reminder'
                checked={settings.consentReminder}
                onCheckedChange={(consentReminder) => void save({ consentReminder })}
                disabled={update.isPending}
              />
            </SettingsRow>
            <SettingsRow
              label='Re-transcribe'
              htmlFor='meeting-transcript-refinement'
              description='Transcribe again after the meeting ends for accuracy'
            >
              <Switch
                id='meeting-transcript-refinement'
                checked={settings.transcriptRefinement}
                onCheckedChange={(transcriptRefinement) => void save({ transcriptRefinement })}
                disabled={update.isPending}
              />
            </SettingsRow>
          </SettingsSection>
        </>
      )}
    </SettingsPanel>
  )
}
