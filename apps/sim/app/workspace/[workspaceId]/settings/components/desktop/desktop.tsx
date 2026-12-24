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
import { ResourceLoadError } from '@/components/resource-states'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getDesktopBridge, getDesktopPlatform, getDesktopShellVersion } from '@/lib/desktop'
import { ComputerUseSettings } from '@/app/workspace/[workspaceId]/settings/components/desktop/computer-use'
import { LocalFolders } from '@/app/workspace/[workspaceId]/settings/components/desktop/local-folders'
import { ShortcutRow } from '@/app/workspace/[workspaceId]/settings/components/desktop/shortcut-row'
import { TerminalSettings } from '@/app/workspace/[workspaceId]/settings/components/desktop/terminal-settings'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'
import { useDesktopUpdateState } from '@/hooks/use-desktop-update-state'

const MEETING_SHORTCUT_ROWS: {
  action: MeetingShortcutAction
  label: string
  description: string
}[] = [
  {
    action: 'record',
    label: 'Record meeting shortcut',
    description: 'Start or stop a meeting recording from anywhere',
  },
  {
    action: 'hide',
    label: 'Hide meeting shortcut',
    description: 'Hide the meeting window from anywhere',
  },
]

export function Desktop() {
  const pathname = usePathname()
  const router = useRouter()
  const [preferences, setPreferences] = useState<DesktopPreferences | null>(null)
  const [pendingPreference, setPendingPreference] = useState<DesktopPreferenceKey | null>(null)
  /** Whether Sim runs chats on this device in the background; only then can sleep matter. */
  const [runsInBackground, setRunsInBackground] = useState(false)
  /** Bumped by Try again to re-run the read; `loadFailed` holds the page on its error state. */
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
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
      .catch(() => setLoadFailed(true))
    void bridge.desktopExecutor
      ?.getDevice()
      .then((device) => setRunsInBackground(device !== null))
      .catch(() => setRunsInBackground(false))
    return bridge.settings.onFullFileAccessChanged?.(setPreferences)
  }, [router, pathname, loadAttempt])

  const updatePreference = async (key: DesktopPreferenceKey, value: boolean) => {
    const settings = getDesktopBridge()?.settings
    if (!settings) return
    setPendingPreference(key)
    try {
      setPreferences(await settings.setPreference(key, value))
    } catch {
      toast.error("Couldn't update desktop settings")
    } finally {
      setPendingPreference(null)
    }
  }

  const { pending: preventSleepPending, mutate: setPreventSleep } = useDesktopPreferenceMutation(
    async (bridge, enabled: boolean) => bridge.settings.setPreventSleepWhileRunning?.(enabled),
    "Couldn't update desktop settings",
    setPreferences
  )

  const { pending: fullFileAccessPending, mutate: setFullFileAccess } =
    useDesktopPreferenceMutation(
      async (bridge, enabled: boolean) => bridge.settings.setFullFileAccess?.(enabled),
      "Couldn't save file access settings. Your previous setting may return after restarting Sim.",
      setPreferences
    )

  const { pending: quickChatShortcutPending, mutate: setQuickChatShortcut } =
    useDesktopPreferenceMutation(
      async (bridge, shortcut: QuickChatShortcut | null) =>
        bridge.settings.setQuickChatShortcut?.(shortcut),
      "Couldn't update the quick chat shortcut",
      setPreferences
    )

  const { pending: speakerNamesPending, mutate: setSpeakerNames } = useDesktopPreferenceMutation(
    async (bridge, enabled: boolean) => bridge.settings.setMeetingSpeakerNames?.(enabled),
    "Couldn't update desktop settings",
    setPreferences
  )

  const { pending: meetingShortcutPending, mutate: setMeetingShortcut } =
    useDesktopPreferenceMutation(
      async (bridge, action: MeetingShortcutAction, shortcut: MeetingShortcut | null) =>
        bridge.settings.setMeetingShortcut?.(action, shortcut),
      "Couldn't update the meeting shortcut",
      setPreferences
    )

  if (!preferences) {
    return loadFailed ? (
      <SettingsPanel>
        <ResourceLoadError
          message="Couldn't load desktop settings"
          isRetrying={false}
          onRetry={() => {
            setLoadFailed(false)
            setLoadAttempt((attempt) => attempt + 1)
          }}
        />
      </SettingsPanel>
    ) : null
  }

  const bridge = getDesktopBridge()

  const { meetingShortcuts, meetingSpeakerNames } = preferences

  const notificationsDisabled =
    !preferences.notificationsEnabled || pendingPreference === 'notificationsEnabled'
  const tray =
    getDesktopPlatform() === 'win32'
      ? { label: 'Show Sim in the system tray', where: 'the system tray' }
      : { label: 'Show Sim in the menu bar', where: 'the menu bar' }
  const supportsPreventSleep =
    runsInBackground && Boolean(bridge?.settings.setPreventSleepWhileRunning)

  return (
    <SettingsPanel>
      <ComputerUseSettings />
      <SettingsSection label='General'>
        {shellVersion && (
          <SettingsRow label='Version'>
            <span className='text-sm text-[var(--text-primary)]'>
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
            description='Keep this computer awake until a chat finishes'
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
          label={tray.label}
          htmlFor='desktop-tray-enabled'
          description={`Open recent chats from an icon in ${tray.where}`}
        >
          <Switch
            id='desktop-tray-enabled'
            checked={preferences.trayEnabled}
            disabled={pendingPreference !== null}
            onCheckedChange={(checked) => void updatePreference('trayEnabled', checked)}
          />
        </SettingsRow>
        {meetingSpeakerNames && (
          <SettingsRow
            label='Speaker names'
            htmlFor='desktop-meeting-speaker-names'
            description={
              meetingSpeakerNames.enabled && !meetingSpeakerNames.allowed
                ? 'Allow Sim under Privacy & Security, Accessibility in System Settings'
                : 'Name speakers from Zoom, Meet and Teams'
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
      </SettingsSection>

      {(preferences.quickChatShortcut !== undefined || meetingShortcuts) && (
        <SettingsSection label='Shortcuts'>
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
      )}

      {bridge?.terminal && (
        <TerminalSettings preferences={preferences} onPreferencesChange={setPreferences} />
      )}

      {bridge?.settings.setFullFileAccess && (
        <>
          <SettingsSection label='Local files'>
            <SettingsRow
              label='Full file access'
              htmlFor='desktop-full-file-access'
              description='Let Sim read and write files anywhere on this computer'
            >
              <Switch
                id='desktop-full-file-access'
                checked={preferences.fullFileAccess ?? false}
                disabled={fullFileAccessPending}
                onCheckedChange={(checked) => void setFullFileAccess(checked)}
              />
            </SettingsRow>
          </SettingsSection>
          <LocalFolders />
        </>
      )}

      <SettingsSection label='Notifications'>
        <SettingsRow
          label='Enable desktop notifications'
          htmlFor='desktop-notifications'
          description='When a chat or run needs your attention'
        >
          <Switch
            id='desktop-notifications'
            checked={preferences.notificationsEnabled}
            disabled={pendingPreference !== null}
            onCheckedChange={(checked) => void updatePreference('notificationsEnabled', checked)}
          />
        </SettingsRow>
        <SettingsRow
          label='Play notification sounds'
          htmlFor='desktop-notification-sounds'
          description='Play a sound when work finishes'
        >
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
          description='Stay quiet while you are using Sim'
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
      </SettingsSection>
    </SettingsPanel>
  )
}
