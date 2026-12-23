'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipCopyInput, EmptyLine, Switch, toast } from '@sim/emcn'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import dynamic from 'next/dynamic'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { OrganizationTwoFactorPolicy } from '@/lib/api/contracts/organization'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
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
  const sections = (
    <div className='flex flex-col gap-6'>
      {hosted || features.sessionPolicies ? (
        <SessionPolicySettings key={organizationId} organizationId={organizationId} />
      ) : null}
      <OrganizationTwoFactorSection organizationId={organizationId} />
      <OrganizationNetworkSection organizationId={organizationId} />
    </div>
  )

  /** Session policies own the page header (their Save and Sign-out actions live in it). */
  return hosted || features.sessionPolicies ? sections : <SettingsPanel>{sections}</SettingsPanel>
}

function membersPhrase(count: number): string {
  return count === 1 ? '1 member' : `${count} members`
}

function describeTwoFactorPolicy(policy: OrganizationTwoFactorPolicy, canManage: boolean): string {
  if (!policy.isEntitled) {
    return policy.requireTwoFactor
      ? 'Not enforced. Requires an Enterprise plan'
      : 'Requires an Enterprise plan'
  }
  if (canManage && !policy.requireTwoFactor && !policy.viewerHasTwoFactor) {
    return 'Set up two-factor authentication on your own account in Preferences first'
  }
  const missing = policy.membersWithoutTwoFactor
  if (missing === null) {
    return policy.requireTwoFactor
      ? 'Members must use two-factor authentication'
      : 'Two-factor authentication is optional for members'
  }
  if (missing === 0) return 'Every member has set up two-factor authentication'
  return policy.requireTwoFactor
    ? `${membersPhrase(missing)} will be asked to set it up when they next sign in`
    : `${membersPhrase(missing)} ${missing === 1 ? "hasn't" : "haven't"} set it up`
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
    return error ? (
      <SettingsQueryErrorState
        error={error}
        fallback="Couldn't load the two-factor requirement"
        isRetrying={isFetching}
        onRetry={() => void refetch()}
      />
    ) : null
  }

  const makeTwoFactorRequired = async () => {
    await updatePolicy.mutateAsync({ organizationId, requireTwoFactor: true })
    toast.success('Members must now use two-factor authentication')
  }

  const makeTwoFactorOptional = async () => {
    try {
      await updatePolicy.mutateAsync({ organizationId, requireTwoFactor: false })
      toast.success('Two-factor authentication is now optional')
    } catch (updateError) {
      toast.error("Couldn't update the two-factor requirement", {
        description: getUserFacingErrorMessage(updateError, ''),
      })
    }
  }

  const missing = data.membersWithoutTwoFactor

  return (
    <>
      <SettingsSection label='Two-factor authentication'>
        <SettingsRow
          htmlFor='require-two-factor'
          label='Require two-factor'
          description={describeTwoFactorPolicy(data, canManage)}
        >
          <Switch
            id='require-two-factor'
            checked={data.requireTwoFactor}
            onCheckedChange={(checked) => {
              if (checked) {
                setShowEnableConfirm(true)
                return
              }
              void makeTwoFactorOptional()
            }}
            /** Turning it off stays available even if the viewer's own two-factor lapsed. */
            disabled={
              !canManage ||
              updatePolicy.isPending ||
              (!data.requireTwoFactor && (!data.isEntitled || !data.viewerHasTwoFactor))
            }
          />
        </SettingsRow>
      </SettingsSection>

      <ChipConfirmModal
        open={showEnableConfirm}
        onOpenChange={(open) => !open && setShowEnableConfirm(false)}
        title='Require two-factor authentication'
        text={
          missing === null
            ? [
                'Members without two-factor authentication are signed out and asked to set it up when they next sign in',
              ]
            : missing > 0
              ? [
                  {
                    text: `${membersPhrase(missing)} without two-factor authentication`,
                    bold: true,
                  },
                  ' are signed out and asked to set it up when they next sign in',
                ]
              : ['Every member has two-factor authentication set up, so nobody is signed out']
        }
        confirm={{
          label: 'Require',
          variant: 'primary',
          onClick: makeTwoFactorRequired,
          pendingLabel: 'Saving…',
        }}
      />
    </>
  )
}

function OrganizationNetworkSection({ organizationId }: OrganizationSecuritySettingsProps) {
  const network = useOrganizationNetwork(organizationId)
  const { error, isPending, isFetching, refetch } = network
  if (isPending) return null
  const loadError = (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load network settings"
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )
  const data = isBlockingQueryError(network) ? undefined : network.data
  if (!data || data.mode === 'unavailable') return loadError

  return (
    <SettingsSection label='Outbound IP addresses'>
      {error && loadError}
      {data?.mode === 'gateway' && data.publicIps.length > 0 ? (
        <div className='flex flex-col gap-2'>
          <p className='text-caption text-[var(--text-muted)]'>
            Allowlist every address below for supported HTTPS connections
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
        <div role='status'>
          <EmptyLine>
            {data.mode === 'blocked'
              ? 'Supported HTTPS connections are paused'
              : data.mode === 'gateway'
                ? "Your outbound IP addresses aren't available yet"
                : 'Outbound IP addresses are not configured for this organization'}
          </EmptyLine>
        </div>
      ) : null}
    </SettingsSection>
  )
}
