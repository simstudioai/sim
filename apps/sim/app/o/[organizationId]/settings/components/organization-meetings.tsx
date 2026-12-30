'use client'

import { ChipSelect, Label, Switch, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsPanel } from '@/components/settings/settings-panel'
import {
  type CallNotice,
  callNoticeSchema,
  type UpdateMeetingSettingsBody,
} from '@/lib/api/contracts/meeting-settings'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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
  const { data, error, isFetching, refetch } = useMeetingSettings(organizationId)
  const update = useUpdateMeetingSettings()

  const save = async (patch: UpdateMeetingSettingsBody) => {
    try {
      await update.mutateAsync({ organizationId, patch })
    } catch (updateError) {
      toast.error(getErrorMessage(updateError, "Couldn't save meeting settings"))
    }
  }

  if (!data) {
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
        ) : (
          <SettingsEmptyState variant='inline'>Loading meeting settings</SettingsEmptyState>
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
        <div className='flex items-center justify-between gap-3'>
          <Label htmlFor='meeting-transcript-sharing'>Include transcripts in shared meetings</Label>
          <Switch
            id='meeting-transcript-sharing'
            checked={settings.transcriptSharing}
            onCheckedChange={(transcriptSharing) => void save({ transcriptSharing })}
            disabled={update.isPending}
          />
        </div>
      </SettingsSection>
      <SettingsSection label='Recording'>
        <div className='flex flex-col gap-4'>
          <div className='flex items-center justify-between gap-3'>
            <Label>Let others in the call know before recording</Label>
            <div className='w-[240px] max-w-[55%] shrink-0 md:max-w-none'>
              <ChipSelect
                aria-label='Let others in the call know before recording'
                align='start'
                fullWidth
                dropdownWidth='trigger'
                value={settings.callNotice}
                onChange={(next) => {
                  const callNotice = callNoticeSchema.safeParse(next)
                  if (callNotice.success) void save({ callNotice: callNotice.data })
                }}
                disabled={update.isPending}
                options={callNotices}
              />
            </div>
          </div>
          <div className='flex items-center justify-between gap-3'>
            <Label htmlFor='meeting-transcript-refinement'>
              Transcribe meetings again after they end, for a more accurate transcript
            </Label>
            <Switch
              id='meeting-transcript-refinement'
              checked={settings.transcriptRefinement}
              onCheckedChange={(transcriptRefinement) => void save({ transcriptRefinement })}
              disabled={update.isPending}
            />
          </div>
        </div>
      </SettingsSection>
    </SettingsPanel>
  )
}
