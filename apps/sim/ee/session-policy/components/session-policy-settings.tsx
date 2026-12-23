'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipInput, toast } from '@sim/emcn'
import { LogOut } from '@sim/emcn/icons'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import {
  MAX_SESSION_POLICY_HOURS,
  MIN_IDLE_TIMEOUT_HOURS,
  MIN_SESSION_LIFETIME_HOURS,
} from '@/lib/api/contracts/organization'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  type SessionPolicyResponse,
  useOrganizationSessionPolicy,
  useRevokeOrganizationSessions,
  useUpdateOrganizationSessionPolicy,
} from '@/ee/session-policy/hooks/session-policy'

interface SessionPolicySettingsProps {
  organizationId: string
}

interface HourFieldProps {
  id: string
  title: string
  hint: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}

function HourField({ id, title, hint, value, onChange, disabled }: HourFieldProps) {
  return (
    <SettingsRow label={title} htmlFor={id} description={hint}>
      <ChipInput
        id={id}
        inputMode='numeric'
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder='No limit'
        className='w-45'
        disabled={disabled}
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
      toast.error("Couldn't update session policy", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  function handleDiscard() {
    setMaxSessionHours(savedMaxSessionHours)
    setIdleTimeoutHours(savedIdleTimeoutHours)
  }

  async function handleConfirmRevoke() {
    const result = await revokeSessions.mutateAsync({ orgId: organizationId })
    toast.success(
      `Signed out ${result.data.revokedSessions} session${result.data.revokedSessions === 1 ? '' : 's'}`
    )
  }

  const actions = [
    {
      id: 'revoke-sessions',
      label: 'Sign out all members',
      icon: LogOut,
      variant: 'destructive' as const,
      onSelect: () => setShowRevokeConfirm(true),
    },
    ...saveDiscardActions({
      dirty: hasChanges,
      saving: updatePolicy.isPending,
      onSave: handleSave,
      onDiscard: handleDiscard,
    }),
  ]

  /** Like the two-factor requirement beside it, an unentitled plan sees the setting, locked. */
  const entitled = !billingEnabled || initialData.isEnterprise

  return (
    <>
      <SettingsPanel actions={entitled ? actions : undefined}>
        <SettingsSection label='Session policies'>
          <HourField
            id='max-session-hours'
            title='Max session lifetime (hours)'
            hint={
              entitled
                ? 'Leave blank to sign members out after 30 days without activity'
                : 'Requires an Enterprise plan'
            }
            value={maxSessionHours}
            onChange={setMaxSessionHours}
            disabled={!entitled}
          />
          <HourField
            id='idle-timeout-hours'
            title='Idle timeout (hours)'
            hint={
              entitled ? `Minimum ${MIN_IDLE_TIMEOUT_HOURS} hours` : 'Requires an Enterprise plan'
            }
            value={idleTimeoutHours}
            onChange={setIdleTimeoutHours}
            disabled={!entitled}
          />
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
  const { error, isLoading, isFetching, refetch } = policy
  const data = isBlockingQueryError(policy) ? undefined : policy.data

  if (isLoading) {
    return (
      <SettingsPanel
        actions={[
          {
            id: 'revoke-sessions',
            label: 'Sign out all members',
            icon: LogOut,
            variant: 'destructive',
            disabled: true,
            onSelect: () => undefined,
          },
          ...saveDiscardActions({
            dirty: false,
            saving: false,
            saveDisabled: true,
            onSave: () => undefined,
            onDiscard: () => undefined,
          }),
        ]}
      />
    )
  }

  const errorState = error && (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load session policy"
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )

  if (!data) {
    return <SettingsPanel>{errorState}</SettingsPanel>
  }

  return (
    <>
      {errorState}
      <SessionPolicyForm key={organizationId} organizationId={organizationId} initialData={data} />
    </>
  )
}
