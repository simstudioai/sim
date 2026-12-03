import { Suspense } from 'react'
import {
  AuthButton as Chip,
  AuthLinkButton as ChipLink,
  AuthResourceRow as SettingsResourceRow,
  AuthSection as SettingsSection,
} from '@sim/auth-ui'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import type { ResourceOwner } from '@/lib/core/resource-scope'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { authenticateCredentialGroupEnrollment } from '@/lib/credential-groups/application/enrollment-auth'
import {
  type CredentialGroupEnrollmentLinkOutcome,
  explainCredentialGroupEnrollmentLink,
} from '@/lib/credential-groups/application/enrollment-link-outcome'
import { readPublicCredentialGroupEnrollment } from '@/lib/credential-groups/application/public-enrollment'
import { buildCredentialGroupConnectPath } from '@/lib/credential-groups/connect-url'
import { CredentialGroupEnrollmentError } from '@/lib/credential-groups/enrollments'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import { CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES } from '@/lib/credential-groups/oauth-completion'
import { CredentialGroupProviderConfigurationError } from '@/lib/credential-groups/provider-adapter'
import { getCredentialGroupProviderService } from '@/lib/credential-groups/providers'
import { enforcePublicCredentialGroupIpRateLimit } from '@/lib/credential-groups/rate-limit'
import {
  CREDENTIAL_GROUP_SLACK_RETURN_KEYWORD,
  parseCredentialGroupReturnUrl,
} from '@/lib/credential-groups/return-url'
import { APP_ENTRY_PATH, organizationRoutes } from '@/lib/navigation/paths'
import { AuthHeader } from '@/app/(auth)/components'
import { OAuthConnectLink } from '@/app/credential-groups/enroll/[token]/oauth-reconnect-link'
import { CredentialGroupOAuthToast } from '@/app/credential-groups/enroll/[token]/oauth-toast'
import {
  CredentialGroupLinkActions,
  CredentialGroupPageShell as PageShell,
  UnavailableInvitation,
  WrongAccount,
} from '@/app/credential-groups/link-states'
import { SourceCompletion } from '@/app/desktop/connect/source-completion'

export const metadata: Metadata = {
  title: 'Connect accounts',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

interface CredentialGroupEnrollmentPageProps {
  params: Promise<{ token: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

interface EnrollmentLinkProblemProps {
  token: string
  outcome: CredentialGroupEnrollmentLinkOutcome
  signedInEmail: string
  callbackUrl: string
  fallbackMessage?: string
  /**
   * An allowlisted Slack destination the link carried: the way out of a dead end, and offered
   * beside Start again on an expired connect link.
   */
  slackReturnUrl?: string
}

function needsNewLinkCopy(
  outcome: Extract<CredentialGroupEnrollmentLinkOutcome, { kind: 'needs_new_link' }>
): string {
  const asker =
    outcome.inviterName ??
    (outcome.organizationName ? `an admin at ${outcome.organizationName}` : 'an admin')
  return `Ask ${asker} for a new link.`
}

/** Tells a signed-in person why their link did not open; unknown links stay generic. */
function EnrollmentLinkProblem({
  token,
  outcome,
  signedInEmail,
  callbackUrl,
  fallbackMessage,
  slackReturnUrl,
}: EnrollmentLinkProblemProps) {
  switch (outcome.kind) {
    case 'wrong_account':
      return (
        <WrongAccount
          token={token}
          description={`You’re signed in as ${signedInEmail}. This link is for ${outcome.maskedEmail}.`}
          callbackUrl={callbackUrl}
          slackHref={slackReturnUrl}
        />
      )
    case 'revoked':
      return (
        <UnavailableInvitation
          token={token}
          title='Connection no longer needed'
          message={null}
          slackHref={slackReturnUrl}
        />
      )
    case 'paused':
      return (
        <UnavailableInvitation
          token={token}
          title='Connections paused'
          message={`${outcome.organizationName || 'Your organization'} isn’t collecting account connections right now.`}
          slackHref={slackReturnUrl}
        />
      )
    case 'reopen':
      return (
        <PageShell>
          <SourceCompletion kind='enrollment' id={token} error='unavailable' />
          <div className='au:my-auto au:py-16 au:text-center'>
            <AuthHeader title='Link expired' />
            <CredentialGroupLinkActions slackHref={slackReturnUrl} className='au:mt-6'>
              <ChipLink
                href={buildCredentialGroupConnectPath({
                  ...outcome.connect,
                  returnValue: slackReturnUrl ? CREDENTIAL_GROUP_SLACK_RETURN_KEYWORD : undefined,
                })}
                variant='primary'
              >
                Start again
              </ChipLink>
            </CredentialGroupLinkActions>
          </div>
        </PageShell>
      )
    case 'needs_new_link':
      return (
        <UnavailableInvitation
          token={token}
          title={outcome.reason === 'expired' ? 'Link expired' : 'Link no longer active'}
          message={needsNewLinkCopy(outcome)}
          slackHref={slackReturnUrl}
        />
      )
    case 'unavailable':
      return (
        <UnavailableInvitation token={token} message={fallbackMessage} slackHref={slackReturnUrl} />
      )
    case 'unknown':
      return <UnavailableInvitation token={token} slackHref={slackReturnUrl} />
  }
}

interface UnavailableSearchConnectionProps {
  token: string
  returnHref: string
  returnLabel: string
  slackHref?: string
}

function UnavailableSearchConnection({
  token,
  returnHref,
  returnLabel,
  slackHref,
}: UnavailableSearchConnectionProps) {
  return (
    <PageShell>
      <SourceCompletion kind='enrollment' id={token} error='unavailable' />
      <AuthHeader
        title='Connection unavailable'
        description='Ask an admin to check this source’s connected account settings, then start a new connection.'
      />
      <CredentialGroupLinkActions
        slackHref={slackHref}
        align='end'
        className='au:mt-[var(--auth-group-gap)]'
      >
        {!slackHref && <ChipLink href={returnHref}>{returnLabel}</ChipLink>}
      </CredentialGroupLinkActions>
    </PageShell>
  )
}

const OAUTH_MESSAGES = {
  ...CREDENTIAL_GROUP_OAUTH_FAILURE_MESSAGES,
  denied: 'Authorization was canceled. Nothing was connected.',
  permissions_required: 'All requested permissions are required to connect this account.',
  configuration_changed: 'This credential option changed. Reload the page and try again.',
  unavailable: 'Account authorization is temporarily unavailable. Please try again.',
  failed: 'Account authorization did not complete. Please try again.',
  other_option: 'This link only connects the account shown here.',
} as const

function getSearchParam(
  searchParams: Record<string, string | string[] | undefined>,
  key: string
): string | undefined {
  const value = searchParams[key]
  return Array.isArray(value) ? value[0] : value
}

export default async function CredentialGroupEnrollmentPage({
  params,
  searchParams,
}: CredentialGroupEnrollmentPageProps) {
  const { token } = await params
  const requestHeaders = await headers()
  const limited = await enforcePublicCredentialGroupIpRateLimit(
    { headers: requestHeaders },
    'metadata'
  )
  if (limited) return <UnavailableInvitation token={token} rateLimited />

  if (!token || token.length > 128) return <UnavailableInvitation token={token} />
  const resolvedSearchParams = await searchParams
  const rawReturnUrl = getSearchParam(resolvedSearchParams, 'return')
  const slackReturnUrl = rawReturnUrl
    ? parseCredentialGroupReturnUrl(rawReturnUrl)?.href
    : undefined
  const callback = new URLSearchParams()
  for (const key of ['returnTo', 'optionId']) {
    const value = getSearchParam(resolvedSearchParams, key)
    if (value) callback.set(key, value)
  }
  if (slackReturnUrl) callback.set('return', slackReturnUrl)
  const callbackUrl = `/credential-groups/enroll/${encodeURIComponent(token)}${callback.size ? `?${callback}` : ''}`
  const session = await getSession()
  if (!session?.user) {
    redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
  }
  if (!session.user.emailVerified)
    return (
      <UnavailableInvitation
        token={token}
        message='Verify your Sim email address before connecting your accounts.'
        recoveryHref={`/verify?redirectAfter=${encodeURIComponent(callbackUrl)}`}
        recoveryLabel='Verify email'
      />
    )
  const explainLinkProblem = async (fallbackMessage?: string) => (
    <EnrollmentLinkProblem
      token={token}
      outcome={
        await explainCredentialGroupEnrollmentLink.execute({
          principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
          input: { invitationToken: token },
        })
      }
      signedInEmail={session.user.email}
      callbackUrl={callbackUrl}
      fallbackMessage={fallbackMessage}
      slackReturnUrl={slackReturnUrl}
    />
  )
  const principal = await authenticateCredentialGroupEnrollment(token)
  if (!principal) return explainLinkProblem()
  const returnTo = getSearchParam(resolvedSearchParams, 'returnTo')
  const returnToSearch = returnTo === 'search'
  const requestedReturnTo =
    returnTo === 'search' || returnTo === 'accounts' || returnTo === 'connect'
      ? returnTo
      : undefined
  const requestedOptionId = resolvedSearchParams.optionId
  const requestedFocusOptionId =
    typeof requestedOptionId === 'string' && requestedOptionId.length <= 128
      ? requestedOptionId
      : ''
  const enrollmentResult = await readPublicCredentialGroupEnrollment
    .execute({
      principal,
      input: requestedReturnTo ? { optionId: requestedFocusOptionId } : {},
    })
    .catch((error: unknown) => {
      if (error instanceof CredentialGroupEnrollmentError)
        return { enrollment: null, enrollmentError: error.message }
      if (asOrchestrationError(error)?.code === 'not_found') return null
      if (requestedReturnTo && error instanceof CredentialGroupProviderConfigurationError)
        return { enrollment: null }
      throw error
    })
  if (!enrollmentResult) return explainLinkProblem()
  if ('enrollmentError' in enrollmentResult)
    return explainLinkProblem(enrollmentResult.enrollmentError)
  const { enrollment } = enrollmentResult
  /** A link limited to one option is focused on it whatever the query says; the server enforces it. */
  const linkOptionId = 'focusOptionId' in enrollmentResult ? enrollmentResult.focusOptionId : null
  const focusedReturnTo = linkOptionId ? (requestedReturnTo ?? 'connect') : requestedReturnTo
  const focused = focusedReturnTo !== undefined
  const focusedOptionId = linkOptionId ?? requestedFocusOptionId
  const canReturnToSearch =
    returnToSearch &&
    ('canSearch' in enrollmentResult ? enrollmentResult.canSearch : !principal.organizationId)
  const returnHref =
    slackReturnUrl ?? (canReturnToSearch ? sourceReturnPath(principal) : APP_ENTRY_PATH)
  const returnLabel = slackReturnUrl
    ? 'Return to Slack'
    : canReturnToSearch
      ? principal.organizationId
        ? 'Return to Search'
        : 'Open knowledge bases'
      : 'Open Sim'
  const oauthStartQuery = new URLSearchParams()
  if (focusedReturnTo) oauthStartQuery.set('returnTo', focusedReturnTo)
  if (slackReturnUrl) oauthStartQuery.set('return', slackReturnUrl)
  const oauthStartSuffix = oauthStartQuery.size ? `?${oauthStartQuery}` : ''
  if (!enrollment)
    return (
      <UnavailableSearchConnection
        token={token}
        returnHref={returnHref}
        returnLabel={returnLabel}
        slackHref={slackReturnUrl}
      />
    )

  const oauthStatus = getSearchParam(resolvedSearchParams, 'oauth')
  const connectedOptionId = getSearchParam(resolvedSearchParams, 'connected')
  const connectedMcpServerId =
    getSearchParam(resolvedSearchParams, 'mcp') === 'connected'
      ? getSearchParam(resolvedSearchParams, 'mcpServerId')
      : undefined
  const oauthMessage =
    oauthStatus && Object.hasOwn(OAUTH_MESSAGES, oauthStatus)
      ? OAUTH_MESSAGES[oauthStatus as keyof typeof OAUTH_MESSAGES]
      : null
  const activeOptions = enrollment.options.filter((option) => option.status === 'active')
  const focusedOption = focused
    ? activeOptions.find((option) => option.id === focusedOptionId)
    : undefined
  if (focused && !focusedOption)
    return (
      <UnavailableSearchConnection
        token={token}
        returnHref={returnHref}
        returnLabel={returnLabel}
        slackHref={slackReturnUrl}
      />
    )
  const visibleOptions = focusedOption ? [focusedOption] : activeOptions
  const focusedAccounts =
    focusedOption?.connections.filter((connection) => connection.status !== 'revoked') ?? []
  // A connect link opened by someone already connected reads as done, not as a fresh ask.
  const focusedConnected =
    focusedOption !== undefined &&
    focusedAccounts.length > 0 &&
    focusedAccounts.every((connection) => connection.status === 'connected') &&
    (returnToSearch || focusedReturnTo === 'connect' || connectedOptionId === focusedOption.id)
  const connectedOption = connectedOptionId
    ? activeOptions.find((option) => option.id === connectedOptionId)
    : undefined
  const connectedMcpServer = connectedMcpServerId
    ? enrollment.mcpServers.find((server) => server.id === connectedMcpServerId)
    : undefined
  const notification =
    !focused && connectedMcpServerId
      ? {
          message: `${connectedMcpServer?.name ?? 'MCP server'} connected successfully.`,
          variant: 'success' as const,
        }
      : connectedOptionId &&
          (!focused || (connectedOptionId === focusedOption?.id && focusedConnected))
        ? {
            message: `${connectedOption ? getCredentialGroupProviderService(connectedOption.provider).name : 'Account'} connected successfully.`,
            variant: 'success' as const,
          }
        : oauthMessage
          ? { message: oauthMessage, variant: 'error' as const }
          : null
  return (
    <PageShell>
      {(oauthMessage ||
        connectedOption?.connections.some((connection) => connection.status === 'connected') ||
        connectedMcpServer?.connection?.status === 'connected') && (
        <SourceCompletion
          kind='enrollment'
          id={token}
          error={oauthMessage ? 'failed' : undefined}
        />
      )}
      {notification && (
        <Suspense fallback={null}>
          <CredentialGroupOAuthToast {...notification} />
        </Suspense>
      )}
      <AuthHeader
        title={
          focusedOption
            ? focusedConnected
              ? `${getCredentialGroupProviderService(focusedOption.provider).name} connected`
              : `Connect your ${getCredentialGroupProviderService(focusedOption.provider).name} account`
            : 'Connect your accounts'
        }
        description={
          focused
            ? `${focusedConnected ? 'Your account is connected for' : 'Connect your account for'} ${enrollment.workspaceName}.`
            : `${enrollment.inviterName ? `${enrollment.inviterName} invited you` : 'You have been invited'} to connect accounts for ${enrollment.workspaceName}.`
        }
      />

      <div className='au:mt-[var(--auth-group-gap)]'>
        <SettingsSection title='Accounts'>
          <div className='au:space-y-2'>
            {visibleOptions.map((option) => {
              const ProviderIcon = getCredentialGroupProviderService(option.provider).icon
              const visibleConnections = option.connections.filter(
                (connection) => connection.status !== 'revoked'
              )
              return (
                <SettingsResourceRow
                  key={option.id}
                  icon={<ProviderIcon />}
                  title={option.label}
                  description={
                    visibleConnections.length > 0
                      ? visibleConnections.map((account) => (
                          <span key={`${account.email}-${account.grantedAt}`} className='au:block'>
                            {account.email}
                            {account.status === 'connected'
                              ? ' — Connected'
                              : ' — Reconnect needed'}
                          </span>
                        ))
                      : 'Not connected'
                  }
                  actions={
                    focusedConnected &&
                    visibleConnections.every(
                      (account) => account.status === 'connected'
                    ) ? undefined : (
                      <OAuthConnectLink
                        href={`/api/credential-groups/enroll/${encodeURIComponent(token)}/oauth/${encodeURIComponent(option.id)}${oauthStartSuffix}`}
                        reconnect={visibleConnections.length > 0}
                        variant={focused ? 'primary' : undefined}
                      />
                    )
                  }
                />
              )
            })}
            {!focused &&
              enrollment.mcpServers.map((server) => {
                const ConnectorIcon = getManagedMcpConnectorIcon(server.managedConnectorId)
                return (
                  <SettingsResourceRow
                    key={server.id}
                    icon={<ConnectorIcon />}
                    title={server.name}
                    description={
                      server.connection?.status === 'connected'
                        ? 'Connected'
                        : server.connection
                          ? 'Reconnect needed'
                          : server.description || 'Not connected'
                    }
                    actions={
                      <OAuthConnectLink
                        href={`/api/credential-groups/enroll/${token}/mcp/${server.id}`}
                        reconnect={Boolean(server.connection)}
                      />
                    }
                  />
                )
              })}
          </div>
        </SettingsSection>
        {focused ? (
          <CredentialGroupLinkActions
            slackHref={slackReturnUrl}
            slackPrimary={focusedConnected}
            align='end'
            className='au:mt-[var(--auth-group-gap)]'
          >
            {!slackReturnUrl && (
              <ChipLink href={returnHref} variant={focusedConnected ? 'primary' : undefined}>
                {returnLabel}
              </ChipLink>
            )}
          </CredentialGroupLinkActions>
        ) : (
          <form
            action={`/api/credential-groups/enroll/${token}/complete${slackReturnUrl ? `?${new URLSearchParams({ return: slackReturnUrl })}` : ''}`}
            method='post'
            className='au:mt-[var(--auth-group-gap)]'
          >
            <CredentialGroupLinkActions slackHref={slackReturnUrl} align='end'>
              <Chip type='submit' variant='primary' disabled={enrollment.status === 'completed'}>
                {enrollment.status === 'completed' ? 'Submitted' : 'Submit'}
              </Chip>
            </CredentialGroupLinkActions>
          </form>
        )}
      </div>
    </PageShell>
  )
}

function sourceReturnPath(owner: ResourceOwner): string {
  const scope = resourceScopeFromOwner(owner)
  return scope.kind === 'workspace'
    ? `/workspace/${encodeURIComponent(scope.workspaceId)}/knowledge`
    : organizationRoutes(scope.organizationId).search
}
