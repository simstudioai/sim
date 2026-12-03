import { AuthLinkButton as ChipLink } from '@sim/auth-ui'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { resolveCredentialGroupConnectTarget } from '@/lib/credential-groups/application/connect-target'
import { getCredentialGroupProviderService } from '@/lib/credential-groups/providers'
import {
  enforcePublicCredentialGroupIpRateLimit,
  isCredentialGroupConnectUserRateLimited,
} from '@/lib/credential-groups/rate-limit'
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
  'This link isn’t available. Ask the person or app that sent it for a new one.'

/**
 * The secret-free link a workflow shows when someone has not connected an account yet. Signs the
 * person in, resolves their own enrollment, and hands off to the enrollment page with a
 * short-lived link focused on the one account asked for. Link unfurlers and prefetchers are never
 * signed in, so they stop at the login redirect and mint nothing.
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

  const limited = await enforcePublicCredentialGroupIpRateLimit(
    { headers: await headers() },
    'metadata'
  )
  if (limited) return <UnavailableInvitation rateLimited />
  if (!publicId || publicId.length > 128 || !provider || provider.length > 128)
    return <UnavailableInvitation title='Link unavailable' message={UNAVAILABLE_MESSAGE} />

  const callbackQuery = new URLSearchParams({ provider })
  if (optionId) callbackQuery.set('optionId', optionId)
  if (returnValue) callbackQuery.set('return', returnValue)
  const callbackUrl = `/credential-groups/${encodeURIComponent(publicId)}/connect?${callbackQuery}`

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

  const target = await resolveCredentialGroupConnectTarget.execute({
    principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
    input: {
      publicId,
      provider,
      ...(optionId ? { optionId } : {}),
      ...(returnValue ? { returnUrl: returnValue } : {}),
    },
  })

  switch (target.kind) {
    case 'ready': {
      const next = new URLSearchParams({ optionId: target.optionId, returnTo: 'connect' })
      if (target.returnUrl) next.set('return', target.returnUrl)
      return redirect(
        `/credential-groups/enroll/${encodeURIComponent(target.invitationToken)}?${next}`
      )
    }
    case 'wrong_account':
      return (
        <WrongAccount
          description={`You’re signed in as ${session.user.email}, which is not the account ${target.organizationName} asked to connect.`}
          callbackUrl={callbackUrl}
        />
      )
    case 'not_invited': {
      const integration = getCredentialGroupProviderService(target.provider).name
      return (
        <UnavailableInvitation
          title='No connection requested'
          message={`You haven’t been asked to connect ${integration} for ${target.organizationName}. Ask an admin of ${target.organizationName} to send you a request.`}
        />
      )
    }
    case 'revoked':
      return (
        <UnavailableInvitation
          title='Connection no longer needed'
          message={`${target.organizationName} no longer needs this connection.`}
        />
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
            {target.options.map((option) => {
              const choice = new URLSearchParams(callbackQuery)
              choice.set('optionId', option.id)
              return (
                <ChipLink
                  key={option.id}
                  href={`/credential-groups/${encodeURIComponent(publicId)}/connect?${choice}`}
                >
                  {option.label}
                </ChipLink>
              )
            })}
          </div>
        </CredentialGroupPageShell>
      )
    }
    case 'unavailable':
      return <UnavailableInvitation title='Link unavailable' message={UNAVAILABLE_MESSAGE} />
  }
}
