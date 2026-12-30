'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipInput, toast } from '@sim/emcn'
import { LogOut } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import {
  saveDiscardActions,
  type SaveDiscardActionsConfig,
} from '@/components/settings/save-discard-actions'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import {
  MAX_SESSION_POLICY_HOURS,
  MIN_IDLE_TIMEOUT_HOURS,
  MIN_SESSION_LIFETIME_HOURS,
} from '@/lib/api/contracts/organization'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { countLabel } from '@/lib/core/utils/count-label'
import { SettingsUpgradeNotice } from '@/app/workspace/[workspaceId]/settings/components/settings-upgrade-notice'
import {
  type SessionPolicyResponse,
  useOrganizationSessionPolicy,
  useRevokeOrganizationSessions,
  useUpdateOrganizationSessionPolicy,
} from '@/ee/session-policy/hooks/session-policy'

interface SessionPolicySettingsProps {
  organizationId: string
}

const POLICY_NOT_LOADED = "Session policy hasn't loaded"

/** The page's header actions; with no `onRevoke` (the policy has not loaded) revoking is disabled. */
function sessionPolicyActions(
  save: SaveDiscardActionsConfig,
  onRevoke?: () => void
): SettingsAction[] {
  return [
    {
      id: 'revoke-sessions',
      label: 'Sign out all members',
      icon: LogOut,
      destructive: true,
      disabled: !onRevoke,
      disabledReason: onRevoke ? undefined : POLICY_NOT_LOADED,
      onSelect: onRevoke ?? (() => undefined),
    },
    ...saveDiscardActions(save),
  ]
}

interface HourFieldProps {
  id: string
  title: string
  hint: string
  value: string
  onChange: (value: string) => void
}

function HourField({ id, title, hint, value, onChange }: HourFieldProps) {
  return (
    <SettingsRow label={title} htmlFor={id} description={hint}>
      <ChipInput
        id={id}
        inputMode='numeric'
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className='w-45'
      />
    </SettingsRow>
  )
}

function parseHours(value: string): number | null {
  if (value.trim() === '') return null
  const parsed = Number(value)
  return Number.isInteger(parsed) ? parsed : Number.NaN
}

interface SessionPolicyFormProps extends SessionPolicySettingsProps {
  initialData: SessionPolicyResponse
}

function SessionPolicyForm({ organizationId, initialData }: SessionPolicyFormProps) {
  const updatePolicy = useUpdateOrganizationSessionPolicy()
  const { billingEnabled } = useDeploymentShape()
  const revokeSessions = useRevokeOrganizationSessions()

  const initialMaxSessionHours = initialData.configured.maxSessionHours?.toString() ?? ''
  const initialIdleTimeoutHours = initialData.configured.idleTimeoutHours?.toString() ?? ''
  const [maxSessionHours, setMaxSessionHours] = useState(initialMaxSessionHours)
  const [idleTimeoutHours, setIdleTimeoutHours] = useState(initialIdleTimeoutHours)
  const [savedMaxSessionHours, setSavedMaxSessionHours] = useState(initialMaxSessionHours)
  const [savedIdleTimeoutHours, setSavedIdleTimeoutHours] = useState(initialIdleTimeoutHours)
  const [showRevokeConfirm, setShowRevokeConfirm] = useState(false)

  const hasChanges =
    maxSessionHours !== savedMaxSessionHours || idleTimeoutHours !== savedIdleTimeoutHours

  useSettingsUnsavedGuard({
    isDirty: hasChanges,
    navigationBlocked: updatePolicy.isPending,
    onDiscard: handleDiscard,
  })

  async function handleSave() {
    if (updatePolicy.isPending) return
    const max = parseHours(maxSessionHours)
    const idle = parseHours(idleTimeoutHours)

    if (
      Number.isNaN(max) ||
      (max !== null && (max < MIN_SESSION_LIFETIME_HOURS || max > MAX_SESSION_POLICY_HOURS))
    ) {
      toast.error("Couldn't save session policy", {
        description: `Max session lifetime must be a whole number between ${MIN_SESSION_LIFETIME_HOURS} and ${MAX_SESSION_POLICY_HOURS}`,
      })
      return
    }
    if (
      Number.isNaN(idle) ||
      (idle !== null && (idle < MIN_IDLE_TIMEOUT_HOURS || idle > MAX_SESSION_POLICY_HOURS))
    ) {
      toast.error("Couldn't save session policy", {
        description: `Idle timeout must be a whole number between ${MIN_IDLE_TIMEOUT_HOURS} and ${MAX_SESSION_POLICY_HOURS}`,
      })
      return
    }

    try {
      const result = await updatePolicy.mutateAsync({
        orgId: organizationId,
        settings: { maxSessionHours: max, idleTimeoutHours: idle },
      })
      const savedMax = result.data.configured.maxSessionHours?.toString() ?? ''
      const savedIdle = result.data.configured.idleTimeoutHours?.toString() ?? ''
      setMaxSessionHours((current) => (current === maxSessionHours ? savedMax : current))
      setIdleTimeoutHours((current) => (current === idleTimeoutHours ? savedIdle : current))
      setSavedMaxSessionHours(savedMax)
      setSavedIdleTimeoutHours(savedIdle)
      toast.success('Session policy updated')
    } catch (error) {
      toastError("Couldn't save session policy", error)
    }
  }

  function handleDiscard() {
    setMaxSessionHours(savedMaxSessionHours)
    setIdleTimeoutHours(savedIdleTimeoutHours)
  }

  async function handleConfirmRevoke() {
    const result = await revokeSessions.mutateAsync({ orgId: organizationId })
    toast.success(`${countLabel(result.data.revokedSessions, 'session')} signed out`)
  }

  const actions = sessionPolicyActions(
    {
      dirty: hasChanges,
      saving: updatePolicy.isPending,
      onSave: handleSave,
      onDiscard: handleDiscard,
    },
    () => setShowRevokeConfirm(true)
  )

  const entitled = !billingEnabled || initialData.isEnterprise

  return (
    <>
      <SettingsPanel actions={entitled ? actions : undefined}>
        <SettingsSection label='Session policies'>
          {entitled ? (
            <>
              <HourField
                id='max-session-hours'
                title='Max session lifetime (hours)'
                hint='Leave blank to sign members out after 30 days without activity'
                value={maxSessionHours}
                onChange={setMaxSessionHours}
              />
              <HourField
                id='idle-timeout-hours'
                title='Idle timeout (hours)'
                hint={`Minimum ${MIN_IDLE_TIMEOUT_HOURS} hours; leave blank for no idle timeout`}
                value={idleTimeoutHours}
                onChange={setIdleTimeoutHours}
              />
            </>
          ) : (
            <SettingsUpgradeNotice title='Session policies require an Enterprise plan' />
          )}
        </SettingsSection>
      </SettingsPanel>
      <ChipConfirmModal
        open={showRevokeConfirm}
        onOpenChange={setShowRevokeConfirm}
        title='Sign out all members'
        text={['Every member is signed out on their next request, except for your current session']}
        confirm={{
          label: 'Sign out all',
          onClick: handleConfirmRevoke,
          pendingLabel: 'Signing out…',
        }}
      />
    </>
  )
}

export function SessionPolicySettings({ organizationId }: SessionPolicySettingsProps) {
  const policy = useOrganizationSessionPolicy(organizationId)
  const { error } = policy
  const data = readableData(policy)
  const errorState = error && (
    <QueryLoadError query={policy} fallback="Couldn't load session policy" />
  )

  if (!data) {
    return (
      <SettingsPanel
        actions={sessionPolicyActions({
          dirty: false,
          saving: false,
          saveDisabled: true,
          saveDisabledReason: POLICY_NOT_LOADED,
          onSave: () => undefined,
          onDiscard: () => undefined,
        })}
      >
        {errorState}
      </SettingsPanel>
    )
  }

  return (
    <>
      {errorState}
      <SessionPolicyForm key={organizationId} organizationId={organizationId} initialData={data} />
    </>
  )
}
