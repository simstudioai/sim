'use client'

import { useState } from 'react'
import { ChipConfirmModal, Switch, toast } from '@sim/emcn'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { OrganizationSsoPolicy } from '@/lib/api/contracts/organization'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useOrganizationSsoPolicy, useUpdateOrganizationSsoPolicy } from '@/ee/sso/hooks/sso-policy'

const REQUIRE_SSO_FIELD_ID = 'require-sso'

function describePolicy(policy: OrganizationSsoPolicy): string {
  if (policy.requireSso && !policy.isEnforced) {
    return 'Not enforced. Check your plan and identity provider, or turn this off.'
  }
  if (!policy.hasVerifiedProvider) {
    return 'Add an identity provider on a verified domain first'
  }
  return 'Owners keep password sign-in'
}

interface RequireSsoSectionProps {
  organizationId: string
}

/**
 * Whether members must sign in through the organization's identity provider.
 *
 * The requirement is read when a session is created, so turning it on ends no
 * session that already exists — signing everyone out stays the separate action
 * under Session policies. Owners keep password sign-in either way, so a broken
 * identity provider never locks the organization out of its own settings.
 */
export function RequireSsoSection({ organizationId }: RequireSsoSectionProps) {
  const policy = useOrganizationSsoPolicy(organizationId)
  const { error, isFetching, refetch } = policy
  const data = isBlockingQueryError(policy) ? undefined : policy.data
  const updatePolicy = useUpdateOrganizationSsoPolicy()
  const [showEnableConfirm, setShowEnableConfirm] = useState(false)

  /** A failed read must say so rather than leaving the requirement looking absent. */
  const errorState = error && (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load the sign-in requirement"
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )

  if (!data) return errorState

  const makeSsoRequired = async () => {
    await updatePolicy.mutateAsync({ organizationId, requireSso: true })
    toast.success('Members must now sign in through SSO')
  }

  const makeSsoOptional = async () => {
    try {
      await updatePolicy.mutateAsync({ organizationId, requireSso: false })
      toast.success('Members can sign in with any method')
    } catch (error) {
      toast.error("Couldn't update the sign-in requirement", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  return (
    <>
      {errorState}
      <SettingsSection label='Sign-in requirement'>
        <SettingsRow
          label='Require SSO'
          htmlFor={REQUIRE_SSO_FIELD_ID}
          description={describePolicy(data)}
        >
          <Switch
            id={REQUIRE_SSO_FIELD_ID}
            checked={data.requireSso}
            onCheckedChange={(checked) => {
              if (checked) {
                setShowEnableConfirm(true)
                return
              }
              void makeSsoOptional()
            }}
            /** Turning it off stays available: losing the provider must not strand the setting. */
            disabled={updatePolicy.isPending || (!data.hasVerifiedProvider && !data.requireSso)}
          />
        </SettingsRow>
      </SettingsSection>

      <ChipConfirmModal
        open={showEnableConfirm}
        onOpenChange={(open) => !open && setShowEnableConfirm(false)}
        title='Require single sign-on'
        text={[
          'Members sign in through your identity provider from their next sign-in. ',
          { text: 'Nobody is signed out', bold: true },
          ', and owners keep password sign-in so you can undo this if the provider breaks',
        ]}
        confirm={{
          label: 'Require SSO',
          variant: 'primary',
          onClick: makeSsoRequired,
          pendingLabel: 'Saving…',
        }}
      />
    </>
  )
}
