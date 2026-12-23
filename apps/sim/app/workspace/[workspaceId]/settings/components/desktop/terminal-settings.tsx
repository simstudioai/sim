'use client'

import type { DesktopPreferences } from '@sim/desktop-bridge'
import { Switch } from '@sim/emcn'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'

interface TerminalSettingsProps {
  preferences: DesktopPreferences
  onPreferencesChange: (next: DesktopPreferences) => void
}

/** Desktop's Terminal section: whether Chat may run commands on this computer. */
export function TerminalSettings({ preferences, onPreferencesChange }: TerminalSettingsProps) {
  const { pending: togglePending, mutate: setEnabled } = useDesktopPreferenceMutation(
    (bridge, enabled: boolean) => bridge.settings.setPreference('terminalEnabled', enabled),
    "Couldn't update terminal settings",
    onPreferencesChange
  )

  return (
    <SettingsSection label='Terminal'>
      <SettingsRow
        label='Run commands'
        htmlFor='terminal-enabled'
        description='Let Chat run commands in a terminal on this computer'
      >
        <Switch
          id='terminal-enabled'
          checked={preferences.terminalEnabled}
          disabled={togglePending}
          onCheckedChange={(checked) => void setEnabled(checked)}
        />
      </SettingsRow>
    </SettingsSection>
  )
}
