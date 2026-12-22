'use client'

import { ChipLink } from '@sim/emcn'
import { SITE_URL } from '@/lib/core/utils/urls'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

/** Chat keys are issued by the managed service, not by this deployment. */
const CHAT_KEYS_HREF = `${SITE_URL}/selfhost/settings/chat-keys`

export function SelfHost() {
  return (
    <SettingsPanel>
      <SettingsSection label='Chat'>
        <SettingsRow
          label='Chat keys'
          description='Model-provider keys that power Chat on this deployment.'
        >
          <ChipLink href={CHAT_KEYS_HREF} target='_blank' rel='noopener noreferrer'>
            Managed keys
          </ChipLink>
        </SettingsRow>
      </SettingsSection>
    </SettingsPanel>
  )
}
