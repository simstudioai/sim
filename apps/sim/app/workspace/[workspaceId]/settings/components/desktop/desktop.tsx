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
import { Label, Switch, toast } from '@sim/emcn'
import { usePathname, useRouter } from 'next/navigation'
import { getDesktopBridge, getDesktopPlatform, getDesktopShellVersion } from '@/lib/desktop'
import { ComputerUseSettings } from '@/app/workspace/[workspaceId]/settings/components/desktop/computer-use'
import { ShortcutRow } from '@/app/workspace/[workspaceId]/settings/components/desktop/shortcut-row'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'
import { useDesktopUpdateState } from '@/hooks/use-desktop-update-state'

const MEETING_SHORTCUT_ROWS: { action: MeetingShortcutAction; label: string }[] = [
  { action: 'record', label: 'Record meeting shortcut' },
  { action: 'hide', label: 'Hide meeting shortcut' },
]

interface PreferenceRowProps {
  id: string
  label: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
}

function PreferenceRow({ id, label, checked, disabled, onCheckedChange }: PreferenceRowProps) {
  return (
    <div className='flex items-center justify-between'>
      <Label htmlFor={id}>{label}</Label>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
    </div>
  )
}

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
      // Workspace and organization settings both end in /desktop beside /general.
      router.replace(pathname.replace(/\/desktop$/, '/general'))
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

  const { meetingShortcuts, meetingSpeakerNames } = preferences

  const notificationsDisabled =
    !preferences.notificationsEnabled || pendingPreference === 'notificationsEnabled'
  const supportsPreventSleep =
    runsInBackground && Boolean(getDesktopBridge()?.settings.setPreventSleepWhileRunning)

  return (
    <SettingsPanel>
      <ComputerUseSettings />
      <SettingsSection label='General'>
        <div className='flex flex-col gap-3'>
          {shellVersion && (
            <div className='flex items-center justify-between'>
              <Label asChild>
                <span>Version</span>
              </Label>
              <span className='text-sm text-[var(--text-muted)]'>
                {updateState.status === 'ready' && updateState.version
                  ? `${shellVersion} → ${updateState.version} on restart`
                  : shellVersion}
              </span>
            </div>
          )}
          <PreferenceRow
            id='desktop-launch-at-login'
            label='Launch Sim at login'
            checked={preferences.launchAtLogin}
            disabled={pendingPreference !== null}
            onCheckedChange={(checked) => void updatePreference('launchAtLogin', checked)}
          />
          {supportsPreventSleep && (
            <PreferenceRow
              id='desktop-prevent-sleep'
              label='Prevent sleep while a chat is running'
              checked={preferences.preventSleepWhileRunning ?? true}
              disabled={preventSleepPending}
              onCheckedChange={(checked) => void setPreventSleep(checked)}
            />
          )}
          <PreferenceRow
            id='desktop-tray-enabled'
            label={
              getDesktopPlatform() === 'win32'
                ? 'Show Sim in the system tray'
                : 'Show Sim in Control Center'
            }
            checked={preferences.trayEnabled}
            disabled={pendingPreference !== null}
            onCheckedChange={(checked) => void updatePreference('trayEnabled', checked)}
          />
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
            <div className='flex flex-col gap-1'>
              <PreferenceRow
                id='desktop-meeting-speaker-names'
                label='Name speakers from Zoom, Meet and Teams'
                checked={meetingSpeakerNames.enabled}
                disabled={speakerNamesPending}
                onCheckedChange={(checked) => void setSpeakerNames(checked)}
              />
              <p className='text-sm text-[var(--text-muted)]'>
                {meetingSpeakerNames.enabled && !meetingSpeakerNames.allowed
                  ? 'Allow Sim under Privacy & Security, Accessibility in System Settings.'
                  : 'Reads who is talking in the call to name them in the transcript.'}
              </p>
            </div>
          )}
          {!updateState.disabledByPolicy && (
            <PreferenceRow
              id='desktop-auto-download-updates'
              label='Automatically download updates'
              checked={preferences.autoDownloadUpdates}
              disabled={pendingPreference !== null}
              onCheckedChange={(checked) => void updatePreference('autoDownloadUpdates', checked)}
            />
          )}
        </div>
      </SettingsSection>

      {getDesktopBridge()?.settings.setFullFileAccess && (
        <SettingsSection label='Local files'>
          <PreferenceRow
            id='desktop-full-file-access'
            label='Full file access'
            checked={preferences.fullFileAccess ?? false}
            disabled={fullFileAccessPending}
            onCheckedChange={(checked) => void setFullFileAccess(checked)}
          />
        </SettingsSection>
      )}

      <SettingsSection label='Notifications'>
        <div className='flex flex-col gap-3'>
          <PreferenceRow
            id='desktop-notifications'
            label='Enable desktop notifications'
            checked={preferences.notificationsEnabled}
            disabled={pendingPreference !== null}
            onCheckedChange={(checked) => void updatePreference('notificationsEnabled', checked)}
          />
          <PreferenceRow
            id='desktop-notification-sounds'
            label='Play notification sounds'
            checked={preferences.notificationSounds}
            disabled={notificationsDisabled || pendingPreference !== null}
            onCheckedChange={(checked) => void updatePreference('notificationSounds', checked)}
          />
          <PreferenceRow
            id='desktop-notifications-unfocused'
            label="Notify only when Sim isn't focused"
            checked={preferences.notificationsOnlyWhenUnfocused}
            disabled={notificationsDisabled || pendingPreference !== null}
            onCheckedChange={(checked) =>
              void updatePreference('notificationsOnlyWhenUnfocused', checked)
            }
          />
        </div>
      </SettingsSection>
    </SettingsPanel>
  )
}
