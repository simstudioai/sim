'use client'

import { AuthButton, AuthLinkButton } from '@sim/auth-ui'
import { redirect } from 'next/navigation'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { useSlackSearchOnboarding } from '@/ee/slack-search/hooks/slack-search-onboarding'
import {
  slackSearchIntegrationsPath,
  slackSearchOnboardingPath,
} from '@/ee/slack-search/lib/onboarding'
import { useOAuthSwitchAccount } from '@/hooks/queries/oauth-provider'

interface SlackSearchOnboardingProps {
  token: string
  userId: string
}

const ACCOUNT_STATUS_COPY = {
  wrong_account:
    'Sign out of Sim, then open this link again and sign in using the same email as your Slack account.',
  verify_email:
    'Verify your Sim email address, then return here. Search requires the same verified email as your Slack account.',
  membership_required:
    "Accept your organization's invitation or sign in with SSO, then return here. If you haven't been invited, ask an organization admin for access.",
  identity_conflict:
    "Your Slack and Sim accounts don't match. Ask an organization admin to check the connection.",
} as const

export function SlackSearchOnboarding({ token, userId }: SlackSearchOnboardingProps) {
  const status = useSlackSearchOnboarding(token, userId)
  const switchAccount = useOAuthSwitchAccount()
  const callbackUrl = slackSearchOnboardingPath(token)
  const refresh = (
    <AuthButton disabled={status.isFetching} onClick={() => void status.refetch()}>
      {status.isFetching ? 'Checking…' : 'Check again'}
    </AuthButton>
  )
  if (status.isPending)
    return <p className='au:text-[var(--auth-secondary)] au:text-body'>Checking your connection…</p>
  if (status.isError)
    return (
      <div className='au:flex au:flex-col au:gap-4'>
        <h1 className='au:text-2xl'>{"Couldn't open this question"}</h1>
        <p className='au:text-[var(--auth-error)] au:text-body'>
          {getUserFacingErrorMessage(status.error, "Couldn't check your connection. Try again.")}
        </p>
        {refresh}
      </div>
    )
  const data = status.data
  if (!('organizationId' in data))
    return (
      <div className='au:flex au:flex-col au:gap-4'>
        <h1 className='au:text-2xl'>Finish your Sim account setup</h1>
        <p className='au:text-[var(--auth-secondary)] au:text-body'>
          {ACCOUNT_STATUS_COPY[data.status]}
        </p>
        <div className='au:flex au:flex-wrap au:gap-2'>
          <AuthButton
            disabled={switchAccount.isPending}
            onClick={() =>
              switchAccount.mutate(undefined, {
                onSuccess: () =>
                  window.location.assign(
                    buildAuthCrossLink('/login', { callbackUrl, isInviteFlow: false })
                  ),
              })
            }
          >
            Sign in again
          </AuthButton>
          {data.status === 'membership_required' && (
            <AuthLinkButton href={`/sso?${new URLSearchParams({ callbackUrl })}`}>
              Sign in with SSO
            </AuthLinkButton>
          )}
          {refresh}
        </div>
        {switchAccount.isError && (
          <p className='au:text-[var(--auth-error)] au:text-body'>
            {getUserFacingErrorMessage(switchAccount.error, "Couldn't sign out. Try again.")}
          </p>
        )}
      </div>
    )
  redirect(slackSearchIntegrationsPath(data.organizationId, token))
}
