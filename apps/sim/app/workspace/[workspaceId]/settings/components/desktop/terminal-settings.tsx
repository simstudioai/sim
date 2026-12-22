'use client'

import { useEffect, useState } from 'react'
import type {
  DesktopAppearanceTheme,
  DesktopPreferences,
  DesktopZoomPercent,
  TerminalThemeProfile,
} from '@sim/desktop-bridge'
import { Switch, toast } from '@sim/emcn'
import { loadDesktopTerminalThemeProfiles } from '@/lib/desktop/appearance'
import { DefaultZoomSelect } from '@/app/workspace/[workspaceId]/settings/components/default-zoom-select'
import { TerminalThemePicker } from '@/app/workspace/[workspaceId]/settings/components/desktop/terminal-theme-picker'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'

interface TerminalSettingsProps {
  preferences: DesktopPreferences
  onPreferencesChange: (next: DesktopPreferences) => void
}

/** Desktop's Terminal section: whether Chat may run commands, and how the terminal looks. */
export function TerminalSettings({ preferences, onPreferencesChange }: TerminalSettingsProps) {
  const [profiles, setProfiles] = useState<TerminalThemeProfile[]>([])

  useEffect(() => {
    void loadDesktopTerminalThemeProfiles()
      .then(setProfiles)
      .catch(() => toast.error('Could not load terminal settings'))
  }, [])

  const { pending: togglePending, mutate: setEnabled } = useDesktopPreferenceMutation(
    (bridge, enabled: boolean) => bridge.settings.setPreference('terminalEnabled', enabled),
    'Could not update terminal settings',
    onPreferencesChange
  )

  // A missing profile resolves without preferences; surface that as the same
  // failure a rejected call reports.
  const { pending: profilePending, mutate: selectProfile } = useDesktopPreferenceMutation(
    async (bridge, profile: TerminalThemeProfile) => {
      if (!bridge.terminalThemes) return undefined
      const next = await bridge.terminalThemes.selectProfile(profile.id)
      if (!next) throw new Error('unknown terminal theme profile')
      return next
    },
    'Could not select that terminal theme',
    onPreferencesChange
  )

  const { pending: builtInThemePending, mutate: setTheme } = useDesktopPreferenceMutation(
    (bridge, theme: DesktopAppearanceTheme) => bridge.settings.setTerminalTheme(theme),
    'Could not update terminal appearance',
    onPreferencesChange
  )

  const { pending: zoomPending, mutate: setDefaultZoom } = useDesktopPreferenceMutation(
    (bridge, zoom: DesktopZoomPercent) => bridge.settings.setTerminalDefaultZoom(zoom),
    'Could not update the default terminal zoom',
    onPreferencesChange
  )

  return (
    <SettingsSection label='Terminal'>
      <div className='flex flex-col gap-3'>
        <SettingsRow label='Let Chat run commands' htmlFor='terminal-enabled'>
          <Switch
            id='terminal-enabled'
            checked={preferences.terminalEnabled}
            disabled={togglePending}
            onCheckedChange={(checked) => void setEnabled(checked)}
          />
        </SettingsRow>
        <SettingsRow label='Theme'>
          <TerminalThemePicker
            value={preferences.terminalTheme}
            profiles={profiles}
            disabled={profilePending || builtInThemePending}
            onBuiltInSelect={(theme) => void setTheme(theme)}
            onProfileSelect={(profile) => void selectProfile(profile)}
          />
        </SettingsRow>
        <SettingsRow label='Default zoom'>
          <DefaultZoomSelect
            ariaLabel='Terminal default zoom'
            value={preferences.terminalDefaultZoom}
            onChange={(zoom) => void setDefaultZoom(zoom)}
            disabled={zoomPending}
          />
        </SettingsRow>
      </div>
    </SettingsSection>
  )
}
