'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  COMPUTER_USE_PERMISSIONS,
  type ComputerUseAppPermission,
  type ComputerUsePermission,
} from '@sim/desktop-bridge'
import { ActivityRow, Chip, ChipConfirmModal, Switch, toast } from '@sim/emcn'
import { useParams } from 'next/navigation'
import { ComputerUseActivity } from '@/components/computer-use/activity'
import { getDesktopBridge } from '@/lib/desktop'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { type ComputerUseOwner, useComputerUseAvailability } from '@/hooks/queries/computer-use'
import { useComputerUseStatus } from '@/hooks/use-computer-use-status'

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
  const [isRetrying, setIsRetrying] = useState(false)
  const [apps, setApps] = useState<ComputerUseAppPermission[] | null>(null)
  const [pending, setPending] = useState(false)
  const [revoking, setRevoking] = useState<ComputerUseAppPermission | null>(null)
  const refreshApps = useCallback(async () => {
    if (!bridge) return
    const version = ++requestVersion.current
    try {
      const approved = await bridge.listAppPermissions()
      if (version === requestVersion.current) setApps(approved)
    } catch {
      if (version === requestVersion.current) toast.error("Couldn't load approved apps")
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
      toast.error("Couldn't update computer use settings")
    } finally {
      setPending(false)
    }
  }
  const askForApps = status?.askForApps
  const setAskForApps = bridge.setAskForApps
  return (
    <>
      <SettingsSection label='Computer use'>
        <div className='flex flex-col gap-2'>
          <SettingsRow
            label='Use apps on this Mac'
            htmlFor='computer-use-enabled'
            description={
              askForApps === undefined
                ? 'Each app needs your approval before Sim can use it'
                : askForApps
                  ? 'Sim asks before using each new app'
                  : 'Sim can use any app without asking'
            }
          >
            <Switch
              id='computer-use-enabled'
              checked={Boolean(status?.enabled)}
              disabled={pending || !status}
              onCheckedChange={(enabled) =>
                void update(async () => setStatus(await bridge.setEnabled(enabled)))
              }
            />
          </SettingsRow>
          {askForApps !== undefined && (
            <p className='text-caption text-[var(--text-muted)]'>
              Sim never uses terminals, scripting apps, password managers, System Settings, or Sim
              itself
            </p>
          )}
        </div>
        {error && (
          <SettingsQueryErrorState
            error={null}
            fallback="Couldn't reach the computer use helper"
            isRetrying={isRetrying}
            onRetry={() => {
              setIsRetrying(true)
              void refresh().finally(() => setIsRetrying(false))
            }}
          />
        )}
        {status?.enabled && (
          <>
            {COMPUTER_USE_PERMISSIONS.filter(
              (permission) => status.permissions[permission] !== undefined
            ).map((permission) => {
              const label = PERMISSION_LABELS[permission]
              return (
                <SettingsRow
                  key={permission}
                  label={label}
                  description={
                    status.permissions[permission] ? undefined : `Allow ${label} in System Settings`
                  }
                >
                  {status.permissions[permission] ? (
                    <span className='text-sm text-[var(--text-primary)]'>Allowed</span>
                  ) : (
                    <Chip
                      variant='border-shadow'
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
              <SettingsRow label='Ask before using a new app' htmlFor='computer-use-ask-first'>
                <Switch
                  id='computer-use-ask-first'
                  checked={askForApps}
                  disabled={pending}
                  onCheckedChange={(ask) =>
                    void update(async () => setStatus(await setAskForApps(ask)))
                  }
                />
              </SettingsRow>
            )}
          </>
        )}
      </SettingsSection>
      {askForApps !== false && apps && (
        <SettingsList title='Approved apps' empty='No approved apps yet'>
          {apps.map((app) => (
            <ActivityRow
              key={app.bundleId}
              readOnly
              title={app.displayName}
              detail={app.bundleId}
              actions={
                <SettingsRowActions
                  subject={app.displayName}
                  actions={[
                    deleteAction(() => setRevoking(app), { label: 'Revoke', disabled: pending }),
                  ]}
                />
              }
            />
          ))}
        </SettingsList>
      )}
      <ChipConfirmModal
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null)
        }}
        title='Revoke app'
        text={[
          'Sim asks again before using ',
          { text: revoking?.displayName ?? 'this app', bold: true },
        ]}
        confirm={{
          label: 'Revoke',
          pendingLabel: 'Revoking…',
          onClick: () => {
            if (!revoking) return
            requestVersion.current += 1
            return bridge.revokeApp(revoking.bundleId).then(refreshApps)
          },
        }}
      />
    </>
  )
}
