'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipCopyInput, Label, Switch, toast } from '@sim/emcn'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import dynamic from 'next/dynamic'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type { OrganizationTwoFactorPolicy } from '@/lib/api/contracts/organization'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useOrganizationSummary } from '@/hooks/queries/organization'
import { useOrganizationNetwork } from '@/hooks/queries/organization-network'
import {
  useOrganizationTwoFactorPolicy,
  useUpdateOrganizationTwoFactorPolicy,
} from '@/hooks/queries/two-factor'

/** Loaded only where session policies are offered. */
const SessionPolicySettings = dynamic(
  () =>
    import('@/ee/session-policy/components/session-policy-settings').then(
      (m) => m.SessionPolicySettings
    ),
  { loading: () => null }
)

interface OrganizationSecuritySettingsProps {
  organizationId: string
}

export function OrganizationSecuritySettings({
  organizationId,
}: OrganizationSecuritySettingsProps) {
  const { hosted, features } = useDeploymentShape()

  return (
    <div className='flex flex-col gap-7'>
      {hosted || features.sessionPolicies ? (
        <SettingsSection label='Session policies'>
          <SessionPolicySettings key={organizationId} organizationId={organizationId} />
        </SettingsSection>
      ) : (
        <SettingsPanel />
      )}
      <OrganizationTwoFactorSection organizationId={organizationId} />
      <OrganizationNetworkSection organizationId={organizationId} />
    </div>
  )
}

function membersPhrase(count: number): string {
  return count === 1 ? '1 member' : `${count} members`
}

function describeTwoFactorPolicy(policy: OrganizationTwoFactorPolicy, canManage: boolean): string {
  if (!policy.isEntitled) {
    return policy.requireTwoFactor
      ? 'Not enforced. This requires an Enterprise plan.'
      : 'This requires an Enterprise plan.'
  }
  if (canManage && !policy.requireTwoFactor && !policy.viewerHasTwoFactor) {
    return 'Set up two-factor authentication on your own account in General settings before requiring it.'
  }
  const missing = policy.membersWithoutTwoFactor
  if (missing === null) {
    return policy.requireTwoFactor
      ? 'Members must use two-factor authentication.'
      : 'Two-factor authentication is optional for members.'
  }
  if (missing === 0) return 'Every member has set up two-factor authentication.'
  return policy.requireTwoFactor
    ? `${membersPhrase(missing)} will be asked to set it up when they next sign in.`
    : `${membersPhrase(missing)} ${missing === 1 ? 'hasn’t' : 'haven’t'} set it up.`
}

/**
 * Whether members must use two-factor authentication. Turning it on signs out every member who
 * has not set it up, and they are asked to on their next sign-in. Only someone who has set it up
 * themselves can turn it on, so an admin cannot lock themselves out.
 */
function OrganizationTwoFactorSection({ organizationId }: OrganizationSecuritySettingsProps) {
  const { data, error, isFetching, refetch } = useOrganizationTwoFactorPolicy(organizationId)
  const summary = useOrganizationSummary(organizationId)
  const canManage = isOrgAdminRole(summary.data?.userRole)
  const updatePolicy = useUpdateOrganizationTwoFactorPolicy()
  const [showEnableConfirm, setShowEnableConfirm] = useState(false)

  if (!data) {
    return (
      <SettingsSection label='Two-factor authentication'>
        {error ? (
          <SettingsQueryErrorState
            error={error}
            fallback='Failed to load the two-factor requirement'
            isRetrying={isFetching}
            onRetry={() => void refetch()}
            variant='inline'
          />
        ) : (
          <SettingsEmptyState variant='inline'>
            <span role='status'>Loading two-factor requirement…</span>
          </SettingsEmptyState>
        )}
      </SettingsSection>
    )
  }

  const save = async (requireTwoFactor: boolean) => {
    try {
      await updatePolicy.mutateAsync({ organizationId, requireTwoFactor })
      setShowEnableConfirm(false)
      toast.success(
        requireTwoFactor
          ? 'Members must now use two-factor authentication'
          : 'Two-factor authentication is now optional'
      )
    } catch (updateError) {
      toast.error(getErrorMessage(updateError, 'Failed to update the two-factor requirement'))
    }
  }

  const missing = data.membersWithoutTwoFactor

  return (
    <>
      <SettingsSection label='Two-factor authentication'>
        <div className='flex items-center justify-between gap-3'>
          <div className='flex flex-col gap-1'>
            <Label htmlFor='require-two-factor'>Require two-factor authentication</Label>
            <p className='text-caption text-[var(--text-muted)]'>
              {describeTwoFactorPolicy(data, canManage)}
            </p>
          </div>
          <Switch
            id='require-two-factor'
            checked={data.requireTwoFactor}
            onCheckedChange={(checked) => {
              if (checked) {
                setShowEnableConfirm(true)
                return
              }
              void save(false)
            }}
            /** Turning it off stays available even if the viewer's own two-factor lapsed. */
            disabled={
              !canManage ||
              updatePolicy.isPending ||
              (!data.requireTwoFactor && (!data.isEntitled || !data.viewerHasTwoFactor))
            }
          />
        </div>
      </SettingsSection>

      <ChipConfirmModal
        open={showEnableConfirm}
        onOpenChange={(open) => !open && setShowEnableConfirm(false)}
        title='Require two-factor authentication'
        text={
          missing === null
            ? [
                'Members without two-factor authentication will be signed out and asked to set it up when they next sign in.',
              ]
            : missing > 0
              ? [
                  {
                    text: `${membersPhrase(missing)} without two-factor authentication`,
                    bold: true,
                  },
                  ' will be signed out and asked to set it up when they next sign in.',
                ]
              : ['Every member has two-factor authentication set up, so nobody is signed out.']
        }
        confirm={{
          label: 'Require',
          variant: 'primary',
          onClick: () => void save(true),
          pending: updatePolicy.isPending,
          pendingLabel: 'Saving...',
        }}
      />
    </>
  )
}

function OrganizationNetworkSection({ organizationId }: OrganizationSecuritySettingsProps) {
  const { data, error, isPending, isFetching, refetch } = useOrganizationNetwork(organizationId)

  return (
    <SettingsSection label='Outbound IP addresses'>
      {isPending ? (
        <SettingsEmptyState variant='inline'>
          <span role='status'>Loading network settings…</span>
        </SettingsEmptyState>
      ) : error || data?.mode === 'unavailable' ? (
        <SettingsQueryErrorState
          error={error}
          fallback='Could not load network settings'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
          variant='inline'
        />
      ) : data?.mode === 'gateway' && data.publicIps.length > 0 ? (
        <div className='flex flex-col gap-3'>
          <p className='text-caption text-[var(--text-muted)]'>
            Allowlist every address below for supported HTTPS connections.
          </p>
          <div className='flex flex-col gap-2'>
            {data.publicIps.map((ip) => (
              <ChipCopyInput
                key={ip}
                value={`${ip}/32`}
                aria-label={`Outbound IP ${ip}`}
                copyLabel={`Copy ${ip}/32`}
                inputClassName='font-mono'
              />
            ))}
          </div>
        </div>
      ) : data ? (
        <p role='status' className='text-sm text-[var(--text-muted)]'>
          {data.mode === 'blocked'
            ? 'Supported HTTPS connections are paused.'
            : data.mode === 'gateway'
              ? 'Your outbound IP addresses aren’t available yet.'
              : 'Outbound IP addresses are not configured for this organization.'}
        </p>
      ) : null}
    </SettingsSection>
  )
}
