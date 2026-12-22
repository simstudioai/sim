'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { FailureNotice, InlineNotice, StatusTag } from '@sim/emcn/status'
import { Tooltip } from '@sim/emcn/tooltip'
import { toast } from '@/lib/toast/sink'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import {
  getDesktopBridge,
  useApprovedApps,
  type useComputerUseStatus,
  useRevokeApp,
} from '@/app/(product)/_lib/data/desktop'

type ComputerUseState = ReturnType<typeof useComputerUseStatus>

const ACTION_LABELS: Record<string, string> = {
  status: 'Checking permissions',
  list_apps: 'Finding apps',
  get_app_state: 'Reading',
  activate_app: 'Bringing app forward',
  click: 'Clicking',
  type_text: 'Typing',
  input_sequence: 'Entering text and keys',
  press_key: 'Pressing keys',
  scroll: 'Scrolling',
  drag: 'Dragging',
  set_value: 'Editing',
  perform_action: 'Interacting',
  app_command: 'Working with app data',
  batch: 'Running steps',
}

const PERMISSIONS = [
  {
    key: 'accessibility',
    label: 'Accessibility',
    description: 'Lets Chat click and type in the apps you approve',
  },
  {
    key: 'screenCapture',
    label: 'Screen Recording',
    description: 'Lets Chat see the apps you approve; return here to refresh the status',
  },
  {
    key: 'reminders',
    label: 'Reminders',
    description: 'Lets Chat read your reminder lists and add reminders you confirm',
  },
  {
    key: 'calendars',
    label: 'Calendar',
    description: 'Lets Chat read your calendars and add events you confirm',
  },
  {
    key: 'contacts',
    label: 'Contacts',
    description: 'Lets Chat read your contact groups and add contacts you confirm',
  },
] as const

/**
 * The running Computer Use action, with Stop. It shows even after the permission group or device
 * access revokes Computer Use, so an action can always be stopped.
 */
export function ComputerUseActivity({
  activeAction,
}: {
  activeAction: ComputerUseState['activeAction']
}) {
  if (!activeAction) return null
  return (
    <InlineNotice
      intent='info'
      message={`Computer Use · ${activeAction.appName ?? 'Mac app'} · ${ACTION_LABELS[activeAction.action] ?? 'Working'}`}
      action={
        <Tooltip
          label={
            activeAction.stopShortcutAvailable ? 'Stop computer use (⌘⇧Esc)' : 'Stop computer use'
          }
        >
          <Button
            size='sm'
            iconLeft='I035'
            onClick={() =>
              void getDesktopBridge()
                ?.computerUse?.cancel()
                .catch(() => toast.error('Failed to stop computer use'))
            }
          >
            Stop
          </Button>
        </Tooltip>
      }
    />
  )
}

interface ComputerUseSettingsProps {
  /** Whether the organization's permission group allows Computer Use (`computer_use.use`). */
  allowed: boolean
  computerUse: ComputerUseState
}

/** What the main switch covers, by the shell's per-app approval mode (`undefined` on older shells). */
function computerUseDescription(askForApps: boolean | undefined): string {
  if (askForApps === undefined) return 'Off by default; each app asks for your approval first'
  return askForApps
    ? 'Asks before each new app; never terminals, scripting apps, password managers, System Settings or Sim'
    : 'Any app except terminals, scripting apps, password managers, System Settings and Sim'
}

/**
 * Computer Use on this Mac: the switch, the permissions it needs, optional per-app approval and the
 * apps it may drive. The device controls mount only once the permission group allows them, so
 * their effects never call the native helper for a restricted member.
 */
export function ComputerUseSettings({ allowed, computerUse }: ComputerUseSettingsProps) {
  const { status, activeAction, setStatus, refresh, error } = computerUse
  const bridge = getDesktopBridge()?.computerUse
  const shown = Boolean(bridge && allowed && status?.supported !== false)
  const askForApps = status?.askForApps
  const apps = useApprovedApps(activeAction?.appName ?? null, shown && askForApps !== false)
  const revoke = useRevokeApp()
  const [pending, setPending] = useState(false)

  const update = async (action: () => Promise<void>) => {
    setPending(true)
    try {
      await action()
    } catch {
      toast.error('Failed to update Computer Use settings')
    } finally {
      setPending(false)
    }
  }

  if (!bridge || !shown) return null
  const approved = askForApps === false ? [] : (apps.data ?? [])
  const setAskForApps = bridge.setAskForApps
  // Shells without app commands report no app-data permissions, so their rows stay hidden.
  const permissions = PERMISSIONS.filter(({ key }) => status?.permissions[key] !== undefined)
  return (
    <>
      <SettingsSection title='Computer use'>
        <SwitchRow
          label='Let Chat use Mac apps'
          description={computerUseDescription(askForApps)}
          checked={status?.enabled ?? false}
          disabled={pending || !status}
          onCheckedChange={(checked) =>
            void update(async () => setStatus(await bridge.setEnabled(checked)))
          }
        />
        {error && (
          <FailureNotice
            message='Failed to connect to the computer helper'
            onRetry={() => void refresh()}
          />
        )}
        {status?.enabled &&
          permissions.map((permission) => (
            <SettingsRow
              key={permission.key}
              label={permission.label}
              description={permission.description}
            >
              {status.permissions[permission.key] ? (
                <StatusTag label='Allowed' intent='success' />
              ) : (
                <Button
                  iconLeft='I030'
                  aria-label={`Open System Settings for ${permission.label}`}
                  disabled={pending}
                  onClick={() =>
                    void update(async () =>
                      setStatus(await bridge.requestPermission(permission.key))
                    )
                  }
                >
                  Open System Settings
                </Button>
              )}
            </SettingsRow>
          ))}
        {status?.enabled && setAskForApps && askForApps !== undefined && (
          <SwitchRow
            label='Ask before using a new app'
            description='Approve each app the first time Chat uses it'
            checked={askForApps}
            disabled={pending}
            onCheckedChange={(checked) =>
              void update(async () => setStatus(await setAskForApps(checked)))
            }
          />
        )}
      </SettingsSection>
      {askForApps !== false && apps.isError && (
        <FailureNotice
          message='Failed to load approved apps'
          retrying={apps.isFetching}
          onRetry={() => void apps.refetch()}
        />
      )}
      {approved.length > 0 && (
        <SettingsList title='Approved apps' empty='No approved apps yet'>
          {approved.map((app) => (
            <ActivityRow
              key={app.bundleId}
              density='comfortable'
              readOnly
              title={app.displayName}
              detail={app.bundleId}
              actions={
                <Button
                  iconLeft='I105'
                  variant='destructive'
                  disabled={revoke.isPending}
                  onClick={() =>
                    revoke.mutate(app.bundleId, {
                      onError: () => toast.error('Failed to revoke that app'),
                    })
                  }
                >
                  Revoke
                </Button>
              }
            />
          ))}
        </SettingsList>
      )}
    </>
  )
}
