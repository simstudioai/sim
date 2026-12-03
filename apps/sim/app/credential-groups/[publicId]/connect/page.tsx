import { AuthButton as Chip, AuthLinkButton as ChipLink } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import {
  resolveCredentialGroupConnectTarget,
  startCredentialGroupConnect,
} from '@/lib/credential-groups/application/connect-target'
import {
  buildCredentialGroupConnectHandoffPath,
  buildCredentialGroupConnectPath,
} from '@/lib/credential-groups/connect-url'
import { getCredentialGroupProviderService } from '@/lib/credential-groups/providers'
import {
  enforcePublicCredentialGroupIpRateLimit,
  isCredentialGroupConnectUserRateLimited,
} from '@/lib/credential-groups/rate-limit'
import { parseCredentialGroupReturnUrl } from '@/lib/credential-groups/return-url'
import { AuthHeader } from '@/app/(auth)/components'
import {
  CredentialGroupPageShell,
  UnavailableInvitation,
  WrongAccount,
} from '@/app/credential-groups/link-states'

export const metadata: Metadata = {
  title: 'Connect your account',
  robots: { index: false, follow: false },
}

/** Every visit mints a fresh link for whoever is signed in, so nothing here may be cached. */
export const dynamic = 'force-dynamic'
export const revalidate = 0

const MAX_PARAM_LENGTH = 2048

interface CredentialGroupConnectPageProps {
  params: Promise<{ publicId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function getSearchParam(
  searchParams: Record<string, string | string[] | undefined>,
  key: string
): string | undefined {
  const value = searchParams[key]
  const first = Array.isArray(value) ? value[0] : value
  return first && first.length <= MAX_PARAM_LENGTH ? first : undefined
}

const UNAVAILABLE_MESSAGE =
  'This link isn’t available. Ask whoever sent it to check it’s still set up.'

/**
 * Where a dead end sends the person back to: `return=slack` is the Slack app, and any other value
 * must pass the Slack allowlist. Rendered only as a link the person clicks.
 */
function resolveSlackReturnHref(returnValue: string | undefined): string | undefined {
  if (!returnValue) return undefined
  return parseCredentialGroupReturnUrl(returnValue === 'slack' ? 'slack://open' : returnValue)?.href
}

/**
 * The secret-free link a workflow shows when someone has not connected an account yet. Signs the
 * person in, resolves their own enrollment, and hands off to the enrollment page with a
 * short-lived link focused on the one account asked for. Link unfurlers and prefetchers are never
 * signed in, so they stop at the login redirect and mint nothing. An organization member with no
 * enrollment confirms with a button whose POST enrolls them; this GET never creates one.
 */
export default async function CredentialGroupConnectPage({
  params,
  searchParams,
}: CredentialGroupConnectPageProps) {
  const { publicId } = await params
  const query = await searchParams
  const provider = getSearchParam(query, 'provider')
  const optionId = getSearchParam(query, 'optionId')
  const returnValue = getSearchParam(query, 'return')
  const slackReturnHref = resolveSlackReturnHref(returnValue)
  const recovery = slackReturnHref
    ? { recoveryHref: slackReturnHref, recoveryLabel: 'Return to Slack' }
    : {}

  const limited = await enforcePublicCredentialGroupIpRateLimit(
    { headers: await headers() },
    'metadata'
  )
  if (limited) return <UnavailableInvitation rateLimited />
  if (!publicId || publicId.length > 128 || !provider || provider.length > 128)
    return (
      <UnavailableInvitation title='Link unavailable' message={UNAVAILABLE_MESSAGE} {...recovery} />
    )

  const callbackUrl = buildCredentialGroupConnectPath({ publicId, provider, optionId, returnValue })

  const session = await getSession()
  if (!session?.user) redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
  if (!session.user.emailVerified)
    return (
      <UnavailableInvitation
        title='Verify your email'
        message='Verify your Sim email address before connecting your account.'
        recoveryHref={`/verify?redirectAfter=${encodeURIComponent(callbackUrl)}`}
        recoveryLabel='Verify email'
      />
    )
  if (await isCredentialGroupConnectUserRateLimited(session.user.id))
    return <UnavailableInvitation rateLimited />

  const principal = {
    kind: 'session' as const,
    userId: session.user.id,
    sessionId: session.session.id,
  }
  const input = {
    publicId,
    provider,
    ...(optionId ? { optionId } : {}),
    ...(returnValue ? { returnUrl: returnValue } : {}),
  }
  const resolved = await resolveCredentialGroupConnectTarget.execute({ principal, input })
  const target =
    resolved.kind === 'connect'
      ? await startCredentialGroupConnect.execute({ principal, input })
      : resolved

  switch (target.kind) {
    case 'ready':
      return redirect(buildCredentialGroupConnectHandoffPath(target))
    case 'wrong_account':
      return (
        <WrongAccount
          description={`You’re signed in as ${session.user.email}. ${target.organizationName} asked ${target.maskedEmail} to connect.`}
          callbackUrl={callbackUrl}
        />
      )
    case 'confirm_self_enrollment': {
      const integration = getCredentialGroupProviderService(target.provider).name
      const confirmQuery = new URLSearchParams({ provider, optionId: target.optionId })
      if (returnValue) confirmQuery.set('return', returnValue)
      return (
        <CredentialGroupPageShell>
          <AuthHeader title={`Connect your ${integration} account`} />
          <form
            action={`/api/credential-groups/connect/${encodeURIComponent(publicId)}?${confirmQuery}`}
            method='post'
            className='au:mt-[var(--auth-group-gap)] au:flex au:justify-center'
          >
            <Chip type='submit' variant='primary'>
              Connect {integration}
            </Chip>
          </form>
        </CredentialGroupPageShell>
      )
    }
    case 'not_invited': {
      const integration = getCredentialGroupProviderService(target.provider).name
      return (
        <UnavailableInvitation
          title='No connection requested'
          message={`You haven’t been asked to connect ${integration}. Ask an admin of ${target.organizationName} for a request.`}
          {...recovery}
        />
      )
    }
    case 'revoked':
      return (
        <UnavailableInvitation title='Connection no longer needed' message={null} {...recovery} />
      )
    case 'choose_option': {
      const integration = getCredentialGroupProviderService(target.provider).name
      return (
        <CredentialGroupPageShell>
          <AuthHeader
            title={`Connect your ${integration} account`}
            description={`${target.organizationName} collects more than one ${integration} account. Choose which to connect.`}
          />
          <div className='au:mt-[var(--auth-group-gap)] au:flex au:flex-col au:gap-2'>
            {target.options.map((option) => (
              <ChipLink
                key={option.id}
                href={buildCredentialGroupConnectPath({
                  publicId,
                  provider,
                  optionId: option.id,
                  returnValue,
                })}
              >
                {option.label}
              </ChipLink>
            ))}
          </div>
        </CredentialGroupPageShell>
      )
    }
    case 'unavailable':
      return (
        <UnavailableInvitation
          title='Link unavailable'
          message={UNAVAILABLE_MESSAGE}
          {...recovery}
        />
      )
  }
}
