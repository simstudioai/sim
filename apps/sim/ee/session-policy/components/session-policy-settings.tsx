'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipInput, Label, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import {
  MAX_SESSION_POLICY_HOURS,
  MIN_IDLE_TIMEOUT_HOURS,
  MIN_SESSION_LIFETIME_HOURS,
} from '@/lib/api/contracts/organization'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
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
}

function HourField({ id, title, hint, value, onChange }: HourFieldProps) {
  return (
    <div className='flex flex-col gap-2'>
      <Label htmlFor={id} className='font-normal text-[var(--text-muted)]'>
        {title}
      </Label>
      <ChipInput
        id={id}
        inputMode='numeric'
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder='No limit'
      />
      <p className='text-caption text-[var(--text-muted)]'>{hint}</p>
    </div>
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
      toast.error(
        `Max session lifetime must be a whole number between ${MIN_SESSION_LIFETIME_HOURS} and ${MAX_SESSION_POLICY_HOURS}`
      )
      return
    }
    if (
      Number.isNaN(idle) ||
      (idle !== null && (idle < MIN_IDLE_TIMEOUT_HOURS || idle > MAX_SESSION_POLICY_HOURS))
    ) {
      toast.error(
        `Idle timeout must be a whole number between ${MIN_IDLE_TIMEOUT_HOURS} and ${MAX_SESSION_POLICY_HOURS}`
      )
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
      toast.error(getErrorMessage(error, 'Failed to update session policy'))
    }
  }

  function handleDiscard() {
    setMaxSessionHours(savedMaxSessionHours)
    setIdleTimeoutHours(savedIdleTimeoutHours)
  }

  async function handleConfirmRevoke() {
    try {
      const result = await revokeSessions.mutateAsync({ orgId: organizationId })
      setShowRevokeConfirm(false)
      toast.success(
        `Signed out ${result.data.revokedSessions} session${result.data.revokedSessions === 1 ? '' : 's'}`
      )
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to revoke sessions'))
    }
  }

  const actions = [
    {
      id: 'revoke-sessions',
      text: 'Sign out all members',
      variant: 'destructive' as const,
      onSelect: () => setShowRevokeConfirm(true),
      disabled: false,
    },
    ...saveDiscardActions({
      dirty: hasChanges,
      saving: updatePolicy.isPending,
      onSave: handleSave,
      onDiscard: handleDiscard,
    }),
  ]

  if (billingEnabled && !initialData.isEnterprise) {
    return (
      <SettingsPanel>
        <SettingsSection label='Session policies'>
          <SettingsEmptyState variant='inline'>
            Session policies require an Enterprise plan.
          </SettingsEmptyState>
        </SettingsSection>
      </SettingsPanel>
    )
  }

  return (
    <>
      <SettingsPanel actions={actions}>
        <SettingsSection label='Session policies'>
          <div className='flex flex-col gap-8'>
            <HourField
              id='max-session-hours'
              title='Max session lifetime (hours)'
              hint='Leave empty to sign members out after 30 days without activity.'
              value={maxSessionHours}
              onChange={setMaxSessionHours}
            />
            <HourField
              id='idle-timeout-hours'
              title='Idle timeout (hours)'
              hint={`Minimum ${MIN_IDLE_TIMEOUT_HOURS} hours.`}
              value={idleTimeoutHours}
              onChange={setIdleTimeoutHours}
            />
          </div>
        </SettingsSection>
      </SettingsPanel>
      <ChipConfirmModal
        open={showRevokeConfirm}
        onOpenChange={setShowRevokeConfirm}
        title='Sign out all members'
        text={[
          'Every member is signed out on their next request, except for your current session.',
        ]}
        confirm={{
          label: 'Sign out all',
          onClick: handleConfirmRevoke,
          pending: revokeSessions.isPending,
          pendingLabel: 'Signing out…',
        }}
      />
    </>
  )
}

export function SessionPolicySettings({ organizationId }: SessionPolicySettingsProps) {
  const { data, error, isLoading, isFetching, refetch } =
    useOrganizationSessionPolicy(organizationId)

  if (isLoading) {
    return (
      <SettingsPanel
        actions={[
          {
            id: 'revoke-sessions',
            text: 'Sign out all members',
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
      >
        {null}
      </SettingsPanel>
    )
  }

  if (!data) {
    return (
      <SettingsPanel>
        <SettingsSection label='Session policies'>
          <SettingsQueryErrorState
            error={error}
            fallback='Failed to load session policy'
            isRetrying={isFetching}
            onRetry={() => void refetch()}
            variant='inline'
          />
        </SettingsSection>
      </SettingsPanel>
    )
  }

  return (
    <SessionPolicyForm key={organizationId} organizationId={organizationId} initialData={data} />
  )
}
