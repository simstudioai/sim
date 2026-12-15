'use client'

import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import { useOrganizationMeetingSettings } from '@/app/(product)/_lib/data/meeting-settings'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'

/** Meeting notes: whether shared meetings carry their transcript, and the consent reminder. */
export default function MeetingsSection({ organization }: SettingsSectionProps) {
  const { query, saving, save } = useOrganizationMeetingSettings(organization.organization.id)
  return (
    <SectionStack>
      <SettingsPageHeader />
      <SettingsRead query={query} failureMessage='Failed to load meeting settings'>
        {(settings) => (
          <>
            <SettingsSection title='Sharing'>
              <SwitchRow
                label='Include transcripts in shared meetings'
                description='People a meeting is shared with can read what was said, not just its summary'
                checked={settings.transcriptSharing}
                disabled={saving}
                onCheckedChange={(transcriptSharing) => void save({ transcriptSharing })}
              />
            </SettingsSection>
            <SettingsSection title='Recording'>
              <SwitchRow
                label='Remind people to ask for consent'
                description='Sim Desktop reminds people to tell the others before they record'
                checked={settings.consentReminder}
                disabled={saving}
                onCheckedChange={(consentReminder) => void save({ consentReminder })}
              />
            </SettingsSection>
          </>
        )}
      </SettingsRead>
    </SectionStack>
  )
}
