import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { describeError, getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import type { CredentialGroupOAuthCallbackQuery } from '@/lib/api/contracts/credential-groups'
import { internalSessionAuth } from '@/lib/api/server/routes'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { credentialGroupOAuthAttemptPrincipal } from '@/lib/credential-groups/application/enrollment-auth'
import { completePublicCredentialGroupOAuth } from '@/lib/credential-groups/application/public-enrollment'
import { CredentialGroupOAuthStateVersionError } from '@/lib/credential-groups/oauth-attempt-version'
import type { CredentialGroupOAuthFailure } from '@/lib/credential-groups/oauth-completion'
import { consumeCredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import {
  CredentialGroupInvitationUnavailableError,
  CredentialGroupOAuthError,
  CredentialGroupProviderConfigurationError,
} from '@/lib/credential-groups/provider-adapter'
import type { CredentialGroupProvider } from '@/lib/credential-groups/providers'
import { completeGitHubSetupReaderOAuth } from '@/lib/knowledge/application/github-setup'
import { githubSetupContinueUrl } from '@/lib/knowledge/github-setup-urls'
import {
  createCredentialGroupCompletionRedirect,
  createCredentialGroupEnrollmentRedirect,
} from '@/app/api/credential-groups/enrollment-redirect'

const logger = createLogger('CredentialGroupOAuthCallbackAPI')
const DIAGNOSTIC_ERROR_TYPES = new Set([
  'Error',
  'TypeError',
  'ReferenceError',
  'SyntaxError',
  'RangeError',
  'ZodError',
  'PostgresError',
  'DrizzleQueryError',
  'InternalUnauthenticatedError',
  'ManagedOAuthCredentialError',
])

interface HandleCredentialGroupOAuthCallbackParams {
  request: NextRequest
  provider: CredentialGroupProvider
  query: CredentialGroupOAuthCallbackQuery
  limited: NextResponse | null
}

/** Completes a parsed managed-enrollment callback from the provider's configured callback route. */
export async function handleCredentialGroupOAuthCallback({
  request,
  provider,
  query,
  limited,
}: HandleCredentialGroupOAuthCallbackParams): Promise<NextResponse> {
  const { state, code, error: providerError } = query
  let attempt
  try {
    attempt = await consumeCredentialGroupOAuthAttempt(state)
  } catch (error) {
    if (error instanceof CredentialGroupOAuthStateVersionError) {
      return createCredentialGroupCompletionRedirect({ oauth: 'expired' })
    }
    logger.error('Failed to consume credential group OAuth state', {
      error: getErrorMessage(error),
    })
    return createCredentialGroupCompletionRedirect({ oauth: 'unavailable' })
  }
  if (attempt && 'expired' in attempt)
    return createCredentialGroupCompletionRedirect({ oauth: 'expired', returnTo: attempt.returnTo })
  if (!attempt || attempt.provider !== provider) {
    return createCredentialGroupCompletionRedirect({ oauth: limited ? 'rate_limited' : 'expired' })
  }
  // Origin and return destination come only from server-held attempt state, never the query.
  const focus: Record<string, string> = {
    ...(attempt.origin ? { optionId: attempt.optionId, origin: attempt.origin } : {}),
    ...(attempt.returnTo ? { return: attempt.returnTo } : {}),
  }
  const setupRedirect = (oauth?: CredentialGroupOAuthFailure) =>
    new NextResponse(null, {
      status: 303,
      headers: {
        Location: githubSetupContinueUrl(
          { organizationId: attempt.organizationId!, setupId: attempt.completionId! },
          oauth
        ),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    })
  const installationSetup =
    attempt.origin === 'github-installation' && attempt.organizationId && attempt.completionId
  const returnOrganizationId =
    attempt.origin === 'integrations' ? attempt.organizationId : undefined
  const completionRedirect = (oauth?: CredentialGroupOAuthFailure) =>
    createCredentialGroupCompletionRedirect({
      oauth,
      completionId: attempt.completionId,
      organizationId: returnOrganizationId,
      returnTo: attempt.returnTo,
    })
  const failureRedirect = (oauth: CredentialGroupOAuthFailure) =>
    installationSetup
      ? setupRedirect(oauth)
      : attempt.completionRedirect
        ? completionRedirect(oauth)
        : createCredentialGroupEnrollmentRedirect(attempt.invitationToken, { ...focus, oauth })
  if (limited) {
    return failureRedirect('rate_limited')
  }
  if (providerError) {
    return failureRedirect('denied')
  }
  if (!code) {
    return failureRedirect('failed')
  }

  let stage = 'session_authentication'
  try {
    if (installationSetup) {
      const principal = await internalSessionAuth.authenticate()
      stage = 'setup_completion'
      await completeGitHubSetupReaderOAuth.execute({ principal, input: { attempt, code }, request })
      return setupRedirect()
    }
    stage = 'enrollment_authentication'
    const principal = await credentialGroupOAuthAttemptPrincipal(attempt)
    stage = 'enrollment_completion'
    await completePublicCredentialGroupOAuth.execute({
      principal,
      input: { attempt, code },
      request,
    })
    return attempt.completionRedirect
      ? completionRedirect()
      : createCredentialGroupEnrollmentRedirect(attempt.invitationToken, {
          ...focus,
          connected: attempt.optionId,
        })
  } catch (error) {
    const identityFailure =
      error instanceof CredentialGroupOAuthError ? error.identityFailure : undefined
    let status: CredentialGroupOAuthFailure =
      error instanceof CredentialGroupInvitationUnavailableError
        ? 'unavailable'
        : error instanceof CredentialGroupOAuthError && error.statusCode === 403
          ? 'permissions_required'
          : error instanceof CredentialGroupOAuthError && error.statusCode === 409
            ? 'configuration_changed'
            : 'failed'
    if (error instanceof CredentialGroupOAuthError && error.failure) status = error.failure
    if (identityFailure) {
      switch (identityFailure.reason) {
        case 'email_unverified':
          status = provider === 'github-repositories' ? 'github_email_unverified' : 'failed'
          break
        case 'email_access_denied':
          status =
            provider === 'github-repositories'
              ? 'github_email_access_denied'
              : 'permissions_required'
          break
        case 'rate_limited':
          status = 'rate_limited'
          break
        case 'provider_unavailable':
        case 'invalid_response':
          status = 'provider_unavailable'
          break
      }
    }
    const applicationError = asOrchestrationError(error)
    const errorClass =
      error instanceof CredentialGroupInvitationUnavailableError
        ? 'invitation_unavailable'
        : error instanceof CredentialGroupOAuthError
          ? 'credential_group_oauth'
          : error instanceof CredentialGroupProviderConfigurationError
            ? 'provider_configuration'
            : applicationError
              ? 'application'
              : 'unexpected'
    const unexpectedError = errorClass === 'unexpected' ? describeError(error) : undefined
    // The provider granted less than the connection requires, because the person declined a
    // requested permission or authorized another workspace: theirs to redo, so warn, not error.
    const level = status === 'permissions_required' ? 'warn' : 'error'
    logger[level]('Managed OAuth authorization failed', {
      provider,
      failure: status,
      errorClass,
      /** Provider errors and SQL parameters may contain credentials; retain only bounded diagnostics. */
      ...(unexpectedError && {
        stage,
        errorType: DIAGNOSTIC_ERROR_TYPES.has(unexpectedError.name)
          ? unexpectedError.name
          : 'UnknownError',
        fingerprint: sha256Hex(unexpectedError.message).slice(0, 12),
        ...(unexpectedError.code && /^[0-9A-Z]{5}$/.test(unexpectedError.code)
          ? { databaseCode: unexpectedError.code }
          : {}),
      }),
      ...(error instanceof CredentialGroupOAuthError && { statusCode: error.statusCode }),
      ...(error instanceof CredentialGroupProviderConfigurationError && { statusCode: 503 }),
      ...(applicationError && {
        applicationCode: applicationError.code,
        statusCode: statusForOrchestrationError(applicationError.code),
      }),
      ...(identityFailure && {
        identityReason: identityFailure.reason,
        identityStage: identityFailure.stage,
        providerStatus: identityFailure.httpStatus,
      }),
    })
    return failureRedirect(status)
  }
}
