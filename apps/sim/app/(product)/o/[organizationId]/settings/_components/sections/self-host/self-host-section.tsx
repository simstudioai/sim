import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import {
  SettingsRow,
  SettingsSurface,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { CHAT_KEYS_HREF } from '@/app/(product)/_lib/data/self-host'
import { ExternalLink } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/external-link'

export default function SelfHostSection() {
  return (
    <>
      <SettingsPageHeader />
      <SettingsSurface>
        <SettingsRow
          label='Chat keys'
          description='Model-provider keys that power Chat on this deployment'
        >
          <ExternalLink href={CHAT_KEYS_HREF} label='Managed keys' />
        </SettingsRow>
      </SettingsSurface>
    </>
  )
}
