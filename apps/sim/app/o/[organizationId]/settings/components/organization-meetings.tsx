'use client'

import { ChipDropdown, Switch } from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import {
  type CallNotice,
  callNoticeSchema,
  type UpdateMeetingSettingsBody,
} from '@/lib/api/contracts/meeting-settings'
import { useMeetingSettings, useUpdateMeetingSettings } from '@/hooks/queries/meeting-settings'

const CALL_NOTICE_LABELS: Record<CallNotice, string> = {
  off: 'Off',
  remind: 'Remind the person recording',
  post: 'Post a notice in the call chat',
}

interface OrganizationMeetingsProps {
  organizationId: string
}

export function OrganizationMeetings({ organizationId }: OrganizationMeetingsProps) {
  const meetingSettings = useMeetingSettings(organizationId)
  const data = readableData(meetingSettings)
  const update = useUpdateMeetingSettings()

  const save = async (patch: UpdateMeetingSettingsBody) => {
    try {
      await update.mutateAsync({ organizationId, patch })
    } catch (updateError) {
      toastError("Couldn't save meeting settings", updateError)
    }
  }

  if (!data) {
    return (
      <SettingsPanel>
        {meetingSettings.error && (
          <QueryLoadError query={meetingSettings} fallback="Couldn't load meeting settings" />
        )}
      </SettingsPanel>
    )
  }

  const { settings, canPostNotice } = data
  const callNotices = callNoticeSchema.options
    .filter((notice) => notice !== 'post' || canPostNotice)
    .map((notice) => ({ label: CALL_NOTICE_LABELS[notice], value: notice }))

  return (
    <SettingsPanel>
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
          label='Recording notice'
          description='Let others in the call know before recording'
        >
          <div className='w-60'>
            <ChipDropdown
              aria-label={`Recording notice: ${CALL_NOTICE_LABELS[settings.callNotice]}`}
              align='start'
              fullWidth
              value={settings.callNotice}
              onChange={(next) => {
                const callNotice = callNoticeSchema.safeParse(next)
                if (callNotice.success) void save({ callNotice: callNotice.data })
              }}
              disabled={update.isPending}
              options={callNotices}
            />
          </div>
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
    </SettingsPanel>
  )
}
