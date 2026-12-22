'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  COMPUTER_USE_PERMISSIONS,
  type ComputerUseAppPermission,
  type ComputerUsePermission,
} from '@sim/desktop-bridge'
import { ActivityRow, Chip, ChipConfirmModal, ChipSwitch, toast } from '@sim/emcn'
import { useParams } from 'next/navigation'
import { ComputerUseActivity } from '@/components/computer-use/activity'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { getDesktopBridge } from '@/lib/desktop'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { type ComputerUseOwner, useComputerUseAvailability } from '@/hooks/queries/computer-use'
import { useComputerUseStatus } from '@/hooks/use-computer-use-status'

const ON_OFF_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
]

/** The activity stays visible so an in-flight action can be stopped; the device controls need the permission group's consent. */
/** Shells without app commands report no app-data permissions, so their rows stay hidden. */
const PERMISSION_LABELS: Record<ComputerUsePermission, string> = {
  accessibility: 'Accessibility',
  screenCapture: 'Screen Recording',
  reminders: 'Reminders',
  calendars: 'Calendar',
  contacts: 'Contacts',
}

export function ComputerUseSettings() {
  const { workspaceId, organizationId } = useParams<{
    workspaceId?: string
    organizationId?: string
  }>()
  const owner: ComputerUseOwner | null = workspaceId
    ? { workspaceId }
    : organizationId
      ? { organizationId }
      : null
  const allowed = useComputerUseAvailability(owner).data === true
  return (
    <>
      <ComputerUseActivity />
      {allowed && <ComputerUseSettingsControls />}
    </>
  )
}

function ComputerUseSettingsControls() {
  const requestVersion = useRef(0)
  const bridge = getDesktopBridge()?.computerUse
  const { status, setStatus, refresh, error } = useComputerUseStatus()
  const [apps, setApps] = useState<ComputerUseAppPermission[]>([])
  const [pending, setPending] = useState(false)
  const [revoking, setRevoking] = useState<ComputerUseAppPermission | null>(null)
  const refreshApps = useCallback(async () => {
    if (!bridge) return
    const version = ++requestVersion.current
    try {
      const approved = await bridge.listAppPermissions()
      if (version === requestVersion.current) setApps(approved)
    } catch {
      if (version === requestVersion.current) toast.error('Could not load approved apps')
    }
  }, [bridge])
  useEffect(() => {
    void refreshApps()
    return () => {
      requestVersion.current += 1
    }
  }, [refreshApps, status?.activeAction])
  if (!bridge || status?.supported === false) return null
  const update = async (action: () => Promise<void>) => {
    setPending(true)
    try {
      await action()
    } catch {
      toast.error('Could not update Computer Use settings')
    } finally {
      setPending(false)
    }
  }
  const askForApps = status?.askForApps
  const setAskForApps = bridge.setAskForApps
  return (
    <SettingsSection label='Computer Use'>
      <div className='flex flex-col gap-3'>
        <SettingsRow
          label='Use apps on this Mac'
          description={
            askForApps === undefined
              ? 'Each app needs your approval before Sim can use it.'
              : askForApps
                ? 'Sim asks before using each new app, and never uses terminals, scripting apps, password managers, System Settings, or Sim itself.'
                : 'Sim can use any app except terminals, scripting apps, password managers, System Settings, and Sim itself.'
          }
        >
          <ChipSwitch
            aria-label='Use apps on this Mac'
            options={ON_OFF_OPTIONS}
            value={status?.enabled ? 'on' : 'off'}
            disabled={pending || !status}
            onChange={(value) =>
              void update(async () => setStatus(await bridge.setEnabled(value === 'on')))
            }
          />
        </SettingsRow>
        {error && (
          <SettingsQueryErrorState
            error={null}
            fallback='Could not reach the Computer Use helper.'
            isRetrying={false}
            onRetry={() => void refresh()}
            variant='inline'
          />
        )}
        {status?.enabled && (
          <>
            {COMPUTER_USE_PERMISSIONS.filter(
              (permission) => status.permissions[permission] !== undefined
            ).map((permission) => {
              const label = PERMISSION_LABELS[permission]
              return (
                <SettingsRow key={permission} label={label}>
                  {status.permissions[permission] ? (
                    <span className='text-caption text-[var(--text-muted)]'>Allowed</span>
                  ) : (
                    <Chip
                      aria-label={`Allow ${label} in System Settings`}
                      disabled={pending}
                      onClick={() =>
                        void update(async () =>
                          setStatus(await bridge.requestPermission(permission))
                        )
                      }
                    >
                      Allow
                    </Chip>
                  )}
                </SettingsRow>
              )
            })}
            {setAskForApps && askForApps !== undefined && (
              <SettingsRow label='Ask before using a new app'>
                <ChipSwitch
                  aria-label='Ask before using a new app'
                  options={ON_OFF_OPTIONS}
                  value={askForApps ? 'on' : 'off'}
                  disabled={pending}
                  onChange={(value) =>
                    void update(async () => setStatus(await setAskForApps(value === 'on')))
                  }
                />
              </SettingsRow>
            )}
          </>
        )}
        {askForApps !== false && apps.length > 0 && (
          <SettingsList title='Approved apps' empty='No approved apps yet'>
            {apps.map((app) => (
              <ActivityRow
                key={app.bundleId}
                readOnly
                density='comfortable'
                title={app.displayName}
                detail={app.bundleId}
                actions={
                  <Chip
                    className={DESTRUCTIVE_HOVER_CLASS}
                    disabled={pending}
                    onClick={() => setRevoking(app)}
                  >
                    Revoke
                  </Chip>
                }
              />
            ))}
          </SettingsList>
        )}
        <ChipConfirmModal
          open={revoking !== null}
          onOpenChange={(open) => {
            if (!open && !pending) setRevoking(null)
          }}
          srTitle='Revoke app'
          title='Revoke app'
          text={[
            'Revoke ',
            { text: revoking?.displayName ?? 'this app', bold: true },
            '? The agent asks again before using it.',
          ]}
          confirm={{
            label: 'Revoke',
            pending,
            pendingLabel: 'Revoking...',
            onClick: () => {
              if (!revoking) return
              const { bundleId } = revoking
              void update(async () => {
                requestVersion.current += 1
                await bridge.revokeApp(bundleId)
                await refreshApps()
              }).then(() => setRevoking(null))
            },
          }}
        />
      </div>
    </SettingsSection>
  )
}
