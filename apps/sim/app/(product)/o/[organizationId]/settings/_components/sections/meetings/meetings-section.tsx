'use client'

import { FailureNotice } from '@sim/emcn/status'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import { useOrganizationMeetingSettings } from '@/app/(product)/_lib/data/meeting-settings'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'

export default function MeetingsSection({ organization }: SettingsSectionProps) {
  const { settings, error, retry, saving, save } = useOrganizationMeetingSettings(
    organization.organization.id
  )
  return (
    <>
      <SettingsPageHeader />
      {settings ? (
        <>
          <SettingsSection title='Sharing'>
            <SwitchRow
              label='Include transcripts in shared meetings'
              description='People you share a meeting with can read what was said'
              checked={settings.transcriptSharing}
              disabled={saving}
              onCheckedChange={(transcriptSharing) => void save({ transcriptSharing })}
            />
          </SettingsSection>
          <SettingsSection title='Recording'>
            <SwitchRow
              label='Remind people to ask for consent'
              description='Remind whoever records to tell the others first'
              checked={settings.consentReminder}
              disabled={saving}
              onCheckedChange={(consentReminder) => void save({ consentReminder })}
            />
          </SettingsSection>
        </>
      ) : (
        error && <FailureNotice message='Failed to load meeting settings' onRetry={retry} />
      )}
    </>
  )
}
