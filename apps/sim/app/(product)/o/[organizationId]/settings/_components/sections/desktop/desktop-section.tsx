'use client'

import { useEffect } from 'react'
import {
  MEETING_SHORTCUTS,
  type MeetingShortcut,
  type MeetingShortcutAction,
  QUICK_CHAT_SHORTCUTS,
  type QuickChatShortcut,
} from '@sim/desktop-bridge'
import { FailureNotice } from '@sim/emcn/status'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import {
  type DesktopPreferenceKey,
  type DesktopPreferences,
  getDesktopBridge,
  getDesktopPlatform,
  getDesktopShellVersion,
  useComputerUseStatus,
  useDesktopPreferenceMutation,
  useDesktopRead,
  useDesktopUpdateState,
} from '@/app/(product)/_lib/data/desktop'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import {
  ComputerUseActivity,
  ComputerUseSettings,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/desktop/computer-use'
import { ShortcutRow } from '@/app/(product)/o/[organizationId]/settings/_components/sections/desktop/shortcut-row'

const MEETING_SHORTCUT_ROWS: { action: MeetingShortcutAction; label: string; description: string }[] =
  [
    {
      action: 'record',
      label: 'Record meeting shortcut',
      description: 'Start recording a meeting from anywhere',
    },
    {
      action: 'hide',
      label: 'Hide meeting shortcut',
      description: 'Hide the meeting window from anywhere',
    },
  ]

interface DesktopData {
  preferences: DesktopPreferences
  /** Whether Sim runs chats on this device in the background; only then can sleep matter. */
  runsInBackground: boolean
}

/** Device-level settings the desktop shell owns. Outside the desktop app it opens Preferences. */
export default function DesktopSection({ organization }: SettingsSectionProps) {
  const { data, setData, failed, retry } = useDesktopRead(async (bridge): Promise<DesktopData> => {
    const [preferences, device] = await Promise.all([
      bridge.settings.getPreferences(),
      bridge.desktopExecutor?.getDevice().catch(() => null) ?? null,
    ])
    return { preferences, runsInBackground: device !== null }
  })
  const updateState = useDesktopUpdateState()
  const computerUse = useComputerUseStatus()
  const setPreferences = (preferences: DesktopPreferences) =>
    setData((current) => current && { ...current, preferences })

  useEffect(
    () =>
      getDesktopBridge()?.settings.onFullFileAccessChanged?.((preferences) =>
        setData((current) => current && { ...current, preferences })
      ),
    [setData]
  )

  const { pending: preferencePending, mutate: setPreference } = useDesktopPreferenceMutation(
    (bridge, key: DesktopPreferenceKey, value: boolean) =>
      bridge.settings.setPreference(key, value),
    'Could not update desktop settings',
    setPreferences
  )
  const { pending: preventSleepPending, mutate: setPreventSleep } = useDesktopPreferenceMutation(
    async (bridge, enabled: boolean) => bridge.settings.setPreventSleepWhileRunning?.(enabled),
    'Could not update desktop settings',
    setPreferences
  )
  const { pending: fullFileAccessPending, mutate: setFullFileAccess } =
    useDesktopPreferenceMutation(
      async (bridge, enabled: boolean) => bridge.settings.setFullFileAccess?.(enabled),
      'Could not save file access settings. Your previous setting may return after restarting Sim.',
      setPreferences
    )

  const { pending: quickChatShortcutPending, mutate: setQuickChatShortcut } =
    useDesktopPreferenceMutation(
      async (bridge, shortcut: QuickChatShortcut | null) =>
        bridge.settings.setQuickChatShortcut?.(shortcut),
      'Could not update the quick chat shortcut',
      setPreferences
    )
  const { pending: meetingShortcutPending, mutate: setMeetingShortcut } =
    useDesktopPreferenceMutation(
      async (bridge, action: MeetingShortcutAction, shortcut: MeetingShortcut | null) =>
        bridge.settings.setMeetingShortcut?.(action, shortcut),
      'Could not update the meeting shortcut',
      setPreferences
    )

  if (failed)
    return (
      <>
        <SettingsPageHeader />
        <FailureNotice message='Could not load desktop settings' onRetry={retry} />
      </>
    )
  if (!data) return <SettingsPageHeader />

  const { preferences } = data
  const { meetingShortcuts } = preferences
  const tray =
    getDesktopPlatform() === 'win32'
      ? { label: 'Show Sim in the system tray', where: 'the system tray' }
      : { label: 'Show Sim in the menu bar', where: 'the menu bar' }
  const settings = getDesktopBridge()?.settings
  const shellVersion = getDesktopShellVersion()
  const notificationsOff = !preferences.notificationsEnabled
  const supportsPreventSleep =
    data.runsInBackground && Boolean(settings?.setPreventSleepWhileRunning)

  return (
    <>
      <SettingsPageHeader />
      <ComputerUseActivity activeAction={computerUse.activeAction} />
      <SettingsSection title='General'>
        {shellVersion && (
          <SettingsRow label='Version' description='The desktop app version on this computer'>
            <span data-type='T043'>
              {updateState.status === 'ready' && updateState.version
                ? `${shellVersion} → ${updateState.version} on restart`
                : shellVersion}
            </span>
          </SettingsRow>
        )}
        <SwitchRow
          label='Launch Sim at login'
          description='Open Sim when you sign in to this computer'
          checked={preferences.launchAtLogin}
          disabled={preferencePending}
          onCheckedChange={(checked) => void setPreference('launchAtLogin', checked)}
        />
        {supportsPreventSleep && (
          <SwitchRow
            label='Prevent sleep while a chat is running'
            description='Keep this computer awake until a chat finishes'
            checked={preferences.preventSleepWhileRunning ?? true}
            disabled={preventSleepPending}
            onCheckedChange={(checked) => void setPreventSleep(checked)}
          />
        )}
        <SwitchRow
          label={tray.label}
          description={`Open recent chats from an icon in ${tray.where}`}
          checked={preferences.trayEnabled}
          disabled={preferencePending}
          onCheckedChange={(checked) => void setPreference('trayEnabled', checked)}
        />
        <SwitchRow
          label='Automatically download updates'
          description='Download new versions in the background'
          checked={preferences.autoDownloadUpdates}
          disabled={preferencePending}
          onCheckedChange={(checked) => void setPreference('autoDownloadUpdates', checked)}
        />
        {preferences.quickChatShortcut !== undefined && (
          <ShortcutRow
            label='Quick chat shortcut'
            description='Open a quick chat from anywhere'
            value={preferences.quickChatShortcut}
            options={QUICK_CHAT_SHORTCUTS}
            available={preferences.quickChatShortcutAvailable}
            disabled={quickChatShortcutPending}
            onChange={(shortcut) => void setQuickChatShortcut(shortcut)}
          />
        )}
        {meetingShortcuts &&
          MEETING_SHORTCUT_ROWS.map(({ action, label, description }) => (
            <ShortcutRow<MeetingShortcut>
              key={action}
              label={label}
              description={description}
              value={meetingShortcuts[action].shortcut}
              options={MEETING_SHORTCUTS[action]}
              available={meetingShortcuts[action].available}
              disabled={meetingShortcutPending}
              onChange={(shortcut) => void setMeetingShortcut(action, shortcut)}
            />
          ))}
      </SettingsSection>
      {settings?.setFullFileAccess && (
        <SettingsSection title='Local files'>
          <SwitchRow
            label='Full file access'
            description='Sim can read and import files from any folder on this computer'
            checked={preferences.fullFileAccess ?? false}
            disabled={fullFileAccessPending}
            onCheckedChange={(checked) => void setFullFileAccess(checked)}
          />
        </SettingsSection>
      )}
      <SettingsSection title='Notifications'>
        <SwitchRow
          label='Enable desktop notifications'
          description='When a run needs your attention'
          checked={preferences.notificationsEnabled}
          disabled={preferencePending}
          onCheckedChange={(checked) => void setPreference('notificationsEnabled', checked)}
        />
        <SwitchRow
          label='Play notification sounds'
          description='Play a sound when work finishes'
          checked={preferences.notificationSounds}
          disabled={notificationsOff || preferencePending}
          onCheckedChange={(checked) => void setPreference('notificationSounds', checked)}
        />
        <SwitchRow
          label="Notify only when Sim isn't focused"
          description='Stay quiet while you are using Sim'
          checked={preferences.notificationsOnlyWhenUnfocused}
          disabled={notificationsOff || preferencePending}
          onCheckedChange={(checked) =>
            void setPreference('notificationsOnlyWhenUnfocused', checked)
          }
        />
      </SettingsSection>
      <ComputerUseSettings
        allowed={organization.viewer.canUseComputerUse}
        computerUse={computerUse}
      />
    </>
  )
}
