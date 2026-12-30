import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { resolveEmailVerificationRoute } from '@/lib/auth/email-verification-route'
import { openCredentialGroupConnect } from '@/lib/credential-groups/application/connect-target'
import {
  connectReturnHref,
  parseConnectReturnDestination,
} from '@/lib/credential-groups/connect-return'
import { resolveCredentialGroupConnectSession } from '@/lib/credential-groups/connect-session'
import {
  buildCredentialGroupConnectPath,
  buildCredentialGroupConnectStartPath,
  parseCredentialGroupConnectError,
} from '@/lib/credential-groups/connect-url'
import { getCredentialGroupProviderService } from '@/lib/credential-groups/providers'
import { enforcePublicCredentialGroupIpRateLimit } from '@/lib/credential-groups/rate-limit'
import {
  AlreadyConnected,
  ChooseConnectOption,
  ConnectConfirm,
  ConnectionRevoked,
  DifferentEmail,
  NotInvited,
  RequestExpired,
  UnavailableInvitation,
  VerifyEmail,
  WrongAccount,
} from '@/app/credential-groups/link-states'

export const metadata: Metadata = {
  title: 'Connect your account',
  robots: { index: false, follow: false },
}

/** Each visit is decided for whoever is signed in, so nothing here may be cached. */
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
  "This link isn't available. Ask whoever sent it to check it's still set up."
const TRY_AGAIN_MESSAGE = 'Try again in a moment.'

/**
 * The secret-free link a workflow shows when someone has not connected an account yet. Signs the
 * person in and shows what the link will do for them, or that their account is already
 * connected; it writes nothing. Its one Connect button POSTs to the start route, which enrolls or
 * binds the person, mints their focused link, and goes on to the provider. Link unfurlers and
 * prefetchers only GET, so they never enroll anyone.
 */
export default async function CredentialGroupConnectPage({
  params,
  searchParams,
}: CredentialGroupConnectPageProps) {
  const { publicId } = await params
  const query = await searchParams
  const providerParam = getSearchParam(query, 'provider')
  const optionId = getSearchParam(query, 'optionId')
  const requestHandle = getSearchParam(query, 'for')
  const returnTo = parseConnectReturnDestination(getSearchParam(query, 'return'))
  const slackHref = returnTo ? connectReturnHref(returnTo) : undefined
  const startError = parseCredentialGroupConnectError(getSearchParam(query, 'error'))
  const provider =
    publicId && publicId.length <= 128 && providerParam && providerParam.length <= 128
      ? providerParam
      : undefined
  const link = { publicId, optionId, requestHandle, returnTo }
  const rateLimited = (retryHref: string | undefined) => (
    <UnavailableInvitation rateLimited retryHref={retryHref} slackHref={slackHref} />
  )

  const limited = await enforcePublicCredentialGroupIpRateLimit(
    { headers: await headers() },
    'metadata'
  )
  if (limited)
    return rateLimited(provider && buildCredentialGroupConnectPath({ ...link, provider }))
  const unavailable = (
    <UnavailableInvitation
      title='Link unavailable'
      message={UNAVAILABLE_MESSAGE}
      slackHref={slackHref}
    />
  )
  if (startError === 'unavailable' || !provider) return unavailable

  const linkPath = (overrides: { optionId?: string } = {}) =>
    buildCredentialGroupConnectPath({ ...link, provider, ...overrides })
  const callbackUrl = linkPath()
  const tryAgain = (
    <UnavailableInvitation
      title='Connection not started'
      message={TRY_AGAIN_MESSAGE}
      recovery={{ href: callbackUrl, label: 'Try again' }}
      slackHref={slackHref}
    />
  )
  const verifyEmail = async (email: string) => (
    <VerifyEmail
      callbackUrl={callbackUrl}
      verification={await resolveEmailVerificationRoute(email)}
      slackHref={slackHref}
    />
  )

  const session = await resolveCredentialGroupConnectSession()
  switch (session.kind) {
    case 'sign_in':
      return redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
    case 'verify_email':
      return verifyEmail(session.email)
  }
  switch (startError) {
    case 'rate_limited':
      return rateLimited(callbackUrl)
    case 'try_again':
      return tryAgain
    case undefined:
      break
    default:
      startError satisfies never
  }

  const outcome = await openCredentialGroupConnect.execute({
    principal: session.principal,
    input: {
      publicId,
      provider,
      ...(optionId ? { optionId } : {}),
      ...(requestHandle ? { requestHandle } : {}),
    },
  })
  switch (outcome.kind) {
    case 'ready_to_connect':
    case 'confirm_self_enrollment': {
      return (
        <ConnectConfirm
          integration={getCredentialGroupProviderService(outcome.provider).name}
          organizationName={outcome.organizationName}
          reconnect={outcome.reconnect}
          action={buildCredentialGroupConnectStartPath({
            publicId,
            provider,
            optionId: outcome.optionId,
            requestHandle,
            returnTo,
          })}
          slackHref={slackHref}
        />
      )
    }
    case 'already_connected':
      return (
        <AlreadyConnected
          integration={getCredentialGroupProviderService(outcome.provider).name}
          organizationName={outcome.organizationName}
          slackHref={slackHref}
        />
      )
    case 'verify_email':
      return verifyEmail(session.email)
    case 'different_email':
      return (
        <DifferentEmail
          viewerEmail={session.email}
          callbackUrl={callbackUrl}
          slackHref={slackHref}
        />
      )
    case 'wrong_account':
      return (
        <WrongAccount
          description={`You're signed in as ${session.email}. ${outcome.organizationName} asked ${outcome.maskedEmail} to connect.`}
          callbackUrl={callbackUrl}
          slackHref={slackHref}
        />
      )
    case 'not_invited':
      return (
        <NotInvited
          integration={getCredentialGroupProviderService(outcome.provider).name}
          organizationName={outcome.organizationName}
          viewerEmail={session.email}
          callbackUrl={callbackUrl}
          slackHref={slackHref}
        />
      )
    case 'expired':
      return <RequestExpired organizationName={outcome.organizationName} slackHref={slackHref} />
    case 'revoked':
      return <ConnectionRevoked organizationName={outcome.organizationName} slackHref={slackHref} />
    case 'choose_option':
      return (
        <ChooseConnectOption
          integration={getCredentialGroupProviderService(outcome.provider).name}
          organizationName={outcome.organizationName}
          options={outcome.options.map((option) => ({
            ...option,
            href: linkPath({ optionId: option.id }),
          }))}
          slackHref={slackHref}
        />
      )
    case 'unavailable':
      return unavailable
  }
}
