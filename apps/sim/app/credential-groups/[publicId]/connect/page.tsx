import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { startCredentialGroupConnect } from '@/lib/credential-groups/application/connect-target'
import {
  buildCredentialGroupConnectHandoffPath,
  buildCredentialGroupConnectPath,
} from '@/lib/credential-groups/connect-url'
import { getCredentialGroupProviderService } from '@/lib/credential-groups/providers'
import {
  enforcePublicCredentialGroupIpRateLimit,
  isCredentialGroupConnectUserRateLimited,
} from '@/lib/credential-groups/rate-limit'
import { resolveCredentialGroupConnectReturnUrl } from '@/lib/credential-groups/return-url'
import {
  ChooseConnectOption,
  ConnectConfirm,
  NotInvited,
  UnavailableInvitation,
  VerifyEmail,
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
  const slackReturnHref = resolveCredentialGroupConnectReturnUrl(returnValue)

  const limited = await enforcePublicCredentialGroupIpRateLimit(
    { headers: await headers() },
    'metadata'
  )
  if (limited) return <UnavailableInvitation rateLimited />
  const unavailable = (
    <UnavailableInvitation
      title='Link unavailable'
      message={UNAVAILABLE_MESSAGE}
      slackHref={slackReturnHref}
    />
  )
  if (!publicId || publicId.length > 128 || !provider || provider.length > 128) return unavailable

  const callbackUrl = buildCredentialGroupConnectPath({ publicId, provider, optionId, returnValue })

  const session = await getSession()
  if (!session?.user) redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
  if (!session.user.emailVerified)
    return <VerifyEmail verifyHref={`/verify?redirectAfter=${encodeURIComponent(callbackUrl)}`} />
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
  const target = await startCredentialGroupConnect.execute({ principal, input })

  switch (target.kind) {
    case 'ready':
      return redirect(buildCredentialGroupConnectHandoffPath(target))
    case 'wrong_account':
      return (
        <WrongAccount
          description={`You’re signed in as ${session.user.email}. ${target.organizationName} asked ${target.maskedEmail} to connect.`}
          callbackUrl={callbackUrl}
          slackHref={slackReturnHref}
        />
      )
    case 'confirm_self_enrollment': {
      const confirmQuery = new URLSearchParams({ provider, optionId: target.optionId })
      if (returnValue) confirmQuery.set('return', returnValue)
      return (
        <ConnectConfirm
          integration={getCredentialGroupProviderService(target.provider).name}
          organizationName={target.organizationName}
          action={`/api/credential-groups/connect/${encodeURIComponent(publicId)}?${confirmQuery}`}
          slackHref={slackReturnHref}
        />
      )
    }
    case 'not_invited':
      return (
        <NotInvited
          integration={getCredentialGroupProviderService(target.provider).name}
          organizationName={target.organizationName}
          viewerEmail={session.user.email}
          callbackUrl={callbackUrl}
          slackHref={slackReturnHref}
        />
      )
    case 'revoked':
      return (
        <UnavailableInvitation
          title='Connection no longer needed'
          message={null}
          slackHref={slackReturnHref}
        />
      )
    case 'choose_option':
      return (
        <ChooseConnectOption
          integration={getCredentialGroupProviderService(target.provider).name}
          organizationName={target.organizationName}
          options={target.options.map((option) => ({
            ...option,
            href: buildCredentialGroupConnectPath({
              publicId,
              provider,
              optionId: option.id,
              returnValue,
            }),
          }))}
          slackHref={slackReturnHref}
        />
      )
    case 'unavailable':
      return unavailable
  }
}
