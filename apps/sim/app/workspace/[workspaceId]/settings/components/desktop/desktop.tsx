'use client'

import { useEffect, useState } from 'react'
import {
  type DesktopPreferenceKey,
  type DesktopPreferences,
  MEETING_SHORTCUTS,
  type MeetingShortcut,
  type MeetingShortcutAction,
  QUICK_CHAT_SHORTCUTS,
  type QuickChatShortcut,
} from '@sim/desktop-bridge'
import { Switch, toast } from '@sim/emcn'
import { usePathname, useRouter } from 'next/navigation'
import { getDesktopBridge, getDesktopPlatform, getDesktopShellVersion } from '@/lib/desktop'
import { ComputerUseSettings } from '@/app/workspace/[workspaceId]/settings/components/desktop/computer-use'
import { ShortcutRow } from '@/app/workspace/[workspaceId]/settings/components/desktop/shortcut-row'
import { TerminalSettings } from '@/app/workspace/[workspaceId]/settings/components/desktop/terminal-settings'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'
import { useDesktopUpdateState } from '@/hooks/use-desktop-update-state'

const MEETING_SHORTCUT_ROWS: { action: MeetingShortcutAction; label: string }[] = [
  { action: 'record', label: 'Record meeting shortcut' },
  { action: 'hide', label: 'Hide meeting shortcut' },
]

export function Desktop() {
  const pathname = usePathname()
  const router = useRouter()
  const [preferences, setPreferences] = useState<DesktopPreferences | null>(null)
  const [pendingPreference, setPendingPreference] = useState<DesktopPreferenceKey | null>(null)
  /** Whether Sim runs chats on this device in the background; only then can sleep matter. */
  const [runsInBackground, setRunsInBackground] = useState(false)
  const updateState = useDesktopUpdateState()
  const shellVersion = getDesktopShellVersion()

  useEffect(() => {
    const bridge = getDesktopBridge()
    if (!bridge) {
      // Every settings surface keeps General beside this section (reached as /desktop or /terminal).
      router.replace(pathname.replace(/\/[^/]+$/, '/general'))
      return
    }
    void bridge.settings
      .getPreferences()
      .then(setPreferences)
      .catch(() => toast.error('Could not load desktop settings'))
    void bridge.desktopExecutor
      ?.getDevice()
      .then((device) => setRunsInBackground(device !== null))
      .catch(() => setRunsInBackground(false))
    return bridge.settings.onFullFileAccessChanged?.(setPreferences)
  }, [router, pathname])

  const updatePreference = async (key: DesktopPreferenceKey, value: boolean) => {
    const settings = getDesktopBridge()?.settings
    if (!settings) return
    setPendingPreference(key)
    try {
      setPreferences(await settings.setPreference(key, value))
    } catch {
      toast.error('Could not update desktop settings')
    } finally {
      setPendingPreference(null)
    }
  }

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

  const { pending: speakerNamesPending, mutate: setSpeakerNames } = useDesktopPreferenceMutation(
    async (bridge, enabled: boolean) => bridge.settings.setMeetingSpeakerNames?.(enabled),
    'Could not update desktop settings',
    setPreferences
  )

  const { pending: meetingShortcutPending, mutate: setMeetingShortcut } =
    useDesktopPreferenceMutation(
      async (bridge, action: MeetingShortcutAction, shortcut: MeetingShortcut | null) =>
        bridge.settings.setMeetingShortcut?.(action, shortcut),
      'Could not update the meeting shortcut',
      setPreferences
    )

  if (!preferences) {
    return null
  }

  const bridge = getDesktopBridge()

  const { meetingShortcuts, meetingSpeakerNames } = preferences

  const notificationsDisabled =
    !preferences.notificationsEnabled || pendingPreference === 'notificationsEnabled'
  const supportsPreventSleep =
    runsInBackground && Boolean(bridge?.settings.setPreventSleepWhileRunning)

  return (
    <SettingsPanel>
      <ComputerUseSettings />
      <SettingsSection label='General'>
        <div className='flex flex-col gap-3'>
          {shellVersion && (
            <SettingsRow label='Version'>
              <span className='text-sm text-[var(--text-muted)]'>
                {updateState.status === 'ready' && updateState.version
                  ? `${shellVersion} → ${updateState.version} on restart`
                  : shellVersion}
              </span>
            </SettingsRow>
          )}
          <SettingsRow label='Launch Sim at login' htmlFor='desktop-launch-at-login'>
            <Switch
              id='desktop-launch-at-login'
              checked={preferences.launchAtLogin}
              disabled={pendingPreference !== null}
              onCheckedChange={(checked) => void updatePreference('launchAtLogin', checked)}
            />
          </SettingsRow>
          {supportsPreventSleep && (
            <SettingsRow
              label='Prevent sleep while a chat is running'
              htmlFor='desktop-prevent-sleep'
            >
              <Switch
                id='desktop-prevent-sleep'
                checked={preferences.preventSleepWhileRunning ?? true}
                disabled={preventSleepPending}
                onCheckedChange={(checked) => void setPreventSleep(checked)}
              />
            </SettingsRow>
          )}
          <SettingsRow
            label={
              getDesktopPlatform() === 'win32'
                ? 'Show Sim in the system tray'
                : 'Show Sim in Control Center'
            }
            htmlFor='desktop-tray-enabled'
          >
            <Switch
              id='desktop-tray-enabled'
              checked={preferences.trayEnabled}
              disabled={pendingPreference !== null}
              onCheckedChange={(checked) => void updatePreference('trayEnabled', checked)}
            />
          </SettingsRow>
          {preferences.quickChatShortcut !== undefined && (
            <ShortcutRow
              label='Quick chat shortcut'
              value={preferences.quickChatShortcut}
              options={QUICK_CHAT_SHORTCUTS}
              available={preferences.quickChatShortcutAvailable}
              disabled={quickChatShortcutPending}
              onChange={(shortcut) => void setQuickChatShortcut(shortcut)}
            />
          )}
          {meetingShortcuts &&
            MEETING_SHORTCUT_ROWS.map(({ action, label }) => (
              <ShortcutRow<MeetingShortcut>
                key={action}
                label={label}
                value={meetingShortcuts[action].shortcut}
                options={MEETING_SHORTCUTS[action]}
                available={meetingShortcuts[action].available}
                disabled={meetingShortcutPending}
                onChange={(shortcut) => void setMeetingShortcut(action, shortcut)}
              />
            ))}
          {meetingSpeakerNames && (
            <SettingsRow
              label='Name speakers from Zoom, Meet and Teams'
              htmlFor='desktop-meeting-speaker-names'
              description={
                meetingSpeakerNames.enabled && !meetingSpeakerNames.allowed
                  ? 'Allow Sim under Privacy & Security, Accessibility in System Settings.'
                  : 'Reads who is talking in the call to name them in the transcript.'
              }
            >
              <Switch
                id='desktop-meeting-speaker-names'
                checked={meetingSpeakerNames.enabled}
                disabled={speakerNamesPending}
                onCheckedChange={(checked) => void setSpeakerNames(checked)}
              />
            </SettingsRow>
          )}
          {!updateState.disabledByPolicy && (
            <SettingsRow
              label='Automatically download updates'
              htmlFor='desktop-auto-download-updates'
            >
              <Switch
                id='desktop-auto-download-updates'
                checked={preferences.autoDownloadUpdates}
                disabled={pendingPreference !== null}
                onCheckedChange={(checked) => void updatePreference('autoDownloadUpdates', checked)}
              />
            </SettingsRow>
          )}
        </div>
      </SettingsSection>

      {bridge?.terminal && (
        <TerminalSettings preferences={preferences} onPreferencesChange={setPreferences} />
      )}

      {bridge?.settings.setFullFileAccess && (
        <SettingsSection label='Local files'>
          <SettingsRow label='Full file access' htmlFor='desktop-full-file-access'>
            <Switch
              id='desktop-full-file-access'
              checked={preferences.fullFileAccess ?? false}
              disabled={fullFileAccessPending}
              onCheckedChange={(checked) => void setFullFileAccess(checked)}
            />
          </SettingsRow>
        </SettingsSection>
      )}

      <SettingsSection label='Notifications'>
        <div className='flex flex-col gap-3'>
          <SettingsRow label='Enable desktop notifications' htmlFor='desktop-notifications'>
            <Switch
              id='desktop-notifications'
              checked={preferences.notificationsEnabled}
              disabled={pendingPreference !== null}
              onCheckedChange={(checked) => void updatePreference('notificationsEnabled', checked)}
            />
          </SettingsRow>
          <SettingsRow label='Play notification sounds' htmlFor='desktop-notification-sounds'>
            <Switch
              id='desktop-notification-sounds'
              checked={preferences.notificationSounds}
              disabled={notificationsDisabled || pendingPreference !== null}
              onCheckedChange={(checked) => void updatePreference('notificationSounds', checked)}
            />
          </SettingsRow>
          <SettingsRow
            label="Notify only when Sim isn't focused"
            htmlFor='desktop-notifications-unfocused'
          >
            <Switch
              id='desktop-notifications-unfocused'
              checked={preferences.notificationsOnlyWhenUnfocused}
              disabled={notificationsDisabled || pendingPreference !== null}
              onCheckedChange={(checked) =>
                void updatePreference('notificationsOnlyWhenUnfocused', checked)
              }
            />
          </SettingsRow>
        </div>
      </SettingsSection>
    </SettingsPanel>
  )
}
