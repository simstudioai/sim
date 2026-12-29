import { db } from '@sim/db'
import { mcpServers } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { toError } from '@sim/utils/errors'
import { and, eq, isNull } from 'drizzle-orm'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { mcpOauthCallbackContract } from '@/lib/api/contracts/mcp'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { IdempotencyService } from '@/lib/core/idempotency/service'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { decryptSecretJson, encryptSecret } from '@/lib/core/security/encryption'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { credentialGroupOAuthAttemptPrincipal } from '@/lib/credential-groups/application/enrollment-auth'
import { completePublicCredentialGroupMcpOAuth } from '@/lib/credential-groups/application/public-enrollment'
import {
  consumeCredentialGroupMcpOAuthAttempt,
  isCredentialGroupMcpOAuthState,
} from '@/lib/credential-groups/mcp-oauth-state'
import { CredentialGroupOAuthStateVersionError } from '@/lib/credential-groups/oauth-attempt-version'
import type { CredentialGroupOAuthFailure } from '@/lib/credential-groups/oauth-completion'
import { CredentialGroupOAuthError } from '@/lib/credential-groups/provider-adapter'
import { enforcePublicCredentialGroupIpRateLimit } from '@/lib/credential-groups/rate-limit'
import { isMcpUrlRefusal } from '@/lib/mcp/domain-check'
import {
  assertSafeOauthServerUrl,
  clearState,
  clearVerifier,
  loadOauthRowByState,
  loadPreregisteredClient,
  makeTimedStep,
  mcpAuthGuarded,
  type McpOauthCallbackReason,
  McpOauthSignInRefusedError,
  SimMcpOauthProvider,
} from '@/lib/mcp/oauth'
import { mcpService } from '@/lib/mcp/service'
import {
  createCredentialGroupCompletionRedirect,
  createCredentialGroupEnrollmentRedirect,
} from '@/app/api/credential-groups/enrollment-redirect'

const logger = createLogger('McpOauthCallbackAPI')
const timedStep = makeTimedStep(logger)

export const dynamic = 'force-dynamic'

/** Answers are kept as long as a sign-in may take; a claim, for as long as a slow provider needs. */
const managedMcpCallbacks = new IdempotencyService({
  namespace: 'managed-mcp-oauth-callback',
  ttlSeconds: 10 * 60,
  inProgressTtlSeconds: 5 * 60,
})

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function jsonLiteral(value: string | undefined): string {
  if (value === undefined) return 'undefined'
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

function htmlClose(
  message: string,
  ok: boolean,
  reason: McpOauthCallbackReason,
  serverId?: string,
  state?: string
): NextResponse {
  if (!ok) {
    logger.warn(
      `MCP OAuth callback did not complete: ${reason}${serverId ? ` (server ${serverId})` : ''}`
    )
  }
  const safeMessage = escapeHtml(message)
  const title = ok ? 'Connected' : 'Connection failed'
  // Signal the opener over a same-origin BroadcastChannel rather than
  // `window.opener.postMessage`: a provider whose authorize page sets COOP
  // `same-origin` severs `window.opener`, which would silently drop the result and
  // leave the parent stuck on "Connecting…". A BroadcastChannel is origin-scoped and
  // unaffected by opener severance; the hook correlates on `state` and ignores flows it
  // did not start.
  const body = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family: system-ui; padding: 24px"><p>${safeMessage}</p><script>
    try { var ch = new BroadcastChannel('mcp-oauth'); ch.postMessage({ type: 'mcp-oauth', ok: ${ok ? 'true' : 'false'}, serverId: ${jsonLiteral(serverId)}, state: ${jsonLiteral(state)}, reason: ${jsonLiteral(reason)} }); ch.close() } catch (e) {}
    setTimeout(function () { window.close() }, 800)
  </script></body></html>`
  return new NextResponse(body, {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
}

interface ManagedMcpCallback {
  request: NextRequest
  state: string
  code?: string
  iss?: string
  error?: string
}

interface ManagedMcpCallbackAnswer {
  status: number
  headers: [string, string][]
  body: string
}

/**
 * Gives a repeated callback the first one's answer. A provider's page stays up while Sim finishes
 * the sign-in, and a click on it there sends the person back again: the browser drops the first
 * answer and shows only the second, which would find the state used and report a sign-in that
 * worked as expired. Only the same signed-in person gets the answer, which is stored encrypted
 * because it can carry their invitation token.
 */
async function answerManagedMcpCallback(params: ManagedMcpCallback): Promise<NextResponse> {
  const session = await getSession()
  if (!session?.user?.id) return completeManagedMcpCallback(params)
  let own = undefined as NextResponse | undefined
  let repeated: string
  try {
    repeated = await managedMcpCallbacks.executeWithIdempotency(
      session.user.id,
      sha256Hex(params.state),
      async () => {
        own = await completeManagedMcpCallback(params)
        const answer: ManagedMcpCallbackAnswer = {
          status: own.status,
          headers: [...own.headers],
          body: await own.clone().text(),
        }
        return (await encryptSecret(JSON.stringify(answer))).encrypted
      }
    )
  } catch (error) {
    // The sign-in is over, so failing to keep its answer for a repeat must not hide it.
    if (own) return own
    throw error
  }
  if (own) return own
  const { status, headers, body } = (await decryptSecretJson(repeated)) as ManagedMcpCallbackAnswer
  return new NextResponse(body || null, { status, headers })
}

async function completeManagedMcpCallback(params: ManagedMcpCallback): Promise<NextResponse> {
  let attempt
  try {
    attempt = await consumeCredentialGroupMcpOAuthAttempt(params.state)
  } catch (error) {
    if (error instanceof CredentialGroupOAuthStateVersionError) {
      return htmlClose(error.message, false, 'invalid_state', undefined, params.state)
    }
    throw error
  }
  if (!attempt) {
    return htmlClose(
      'Invalid or expired authorization state.',
      false,
      'invalid_state',
      undefined,
      params.state
    )
  }
  const failureRedirect = (oauth: CredentialGroupOAuthFailure) =>
    attempt.completionId
      ? createCredentialGroupCompletionRedirect({
          oauth,
          completionId: attempt.completionId,
          organizationId: attempt.origin === 'integrations' ? attempt.organizationId : undefined,
        })
      : createCredentialGroupEnrollmentRedirect(attempt.invitationToken, { oauth })
  if (params.error) {
    const errorCode = [
      'invalid_request',
      'unauthorized_client',
      'access_denied',
      'unsupported_response_type',
      'invalid_scope',
      'server_error',
      'temporarily_unavailable',
    ].includes(params.error)
      ? params.error
      : 'unknown'
    logger.warn('Managed MCP authorization returned a provider error', {
      phase: 'provider_authorization',
      errorCode,
    })
    return failureRedirect(
      errorCode === 'access_denied'
        ? 'denied'
        : errorCode === 'server_error' || errorCode === 'temporarily_unavailable'
          ? 'provider_unavailable'
          : 'failed'
    )
  }
  if (!params.code) {
    return failureRedirect('failed')
  }
  try {
    const principal = await credentialGroupOAuthAttemptPrincipal(attempt)
    const result = await completePublicCredentialGroupMcpOAuth.execute({
      principal,
      input: { attempt, code: params.code, iss: params.iss },
      request: params.request,
    })
    if (attempt.completionId)
      return createCredentialGroupCompletionRedirect({
        completionId: attempt.completionId,
        organizationId: attempt.origin === 'integrations' ? attempt.organizationId : undefined,
      })
    return createCredentialGroupEnrollmentRedirect(attempt.invitationToken, {
      mcp: 'connected',
      mcpServerId: result.mcpServerId,
    })
  } catch (error) {
    logger.error('Managed MCP OAuth callback failed', error)
    return failureRedirect(
      error instanceof CredentialGroupOAuthError && error.failure ? error.failure : 'failed'
    )
  }
}

export const GET = withRouteHandler(async (request: NextRequest) => {
  const parsed = await parseRequest(mcpOauthCallbackContract, request, {})
  if (!parsed.success) {
    return htmlClose('Malformed authorization callback.', false, 'missing_params')
  }
  const { state, code, iss, error: errorParam } = parsed.data.query

  if (state && isCredentialGroupMcpOAuthState(state)) {
    const limited = await enforcePublicCredentialGroupIpRateLimit(request, 'oauth-callback')
    if (limited) return limited
    return answerManagedMcpCallback({ request, state, code, iss, error: errorParam })
  }

  // Echo the flow's `state` on every result so the opener can correlate a broadcast back to
  // the exact flow it started — including failures (e.g. `invalid_state`) that never resolve
  // a serverId. Without it those results would strand the initiating tab on "Connecting…".
  const respond = (
    message: string,
    ok: boolean,
    reason: McpOauthCallbackReason,
    serverId?: string
  ) => htmlClose(message, ok, reason, serverId, state)

  const initialRow = state
    ? await timedStep('loadOauthRowByState', 15_000, () => loadOauthRowByState(state)).catch(
        () => null
      )
    : null
  const stateRowServerId = initialRow?.mcpServerId

  if (errorParam) {
    logger.warn(`MCP OAuth callback received error: ${errorParam}`)
    if (initialRow)
      await timedStep('clearState(provider_error)', 10_000, () =>
        clearState(initialRow.id, 'callback:provider_error')
      ).catch(() => {})
    return respond(
      `Authorization failed: ${errorParam}`,
      false,
      errorParam === 'access_denied' ? 'provider_denied' : 'provider_error',
      stateRowServerId
    )
  }
  if (!state || !code) {
    return respond(
      'Missing state or code in callback URL.',
      false,
      'missing_params',
      stateRowServerId
    )
  }

  let serverId: string | undefined
  try {
    const session = await timedStep('getSession', 15_000, () => getSession())
    if (!session?.user?.id) {
      return respond(
        'You must be signed in to complete authorization.',
        false,
        'unauthenticated',
        stateRowServerId
      )
    }

    const row = initialRow
    if (!row) {
      return respond('Invalid or expired authorization state.', false, 'invalid_state')
    }
    serverId = row.mcpServerId

    if (session.user.id !== row.userId) {
      return respond(
        'You must be signed in as the same user that initiated the flow.',
        false,
        'user_mismatch',
        serverId
      )
    }

    const [server] = await timedStep('loadServer', 15_000, () =>
      db
        .select({ id: mcpServers.id, url: mcpServers.url, workspaceId: mcpServers.workspaceId })
        .from(mcpServers)
        .where(and(eq(mcpServers.id, row.mcpServerId), isNull(mcpServers.deletedAt)))
        .limit(1)
    )
    if (!server || !server.url || !server.workspaceId) {
      return respond('Server no longer exists.', false, 'server_gone', serverId)
    }
    if (server.workspaceId !== row.workspaceId) {
      return respond(
        'Workspace mismatch on authorization callback.',
        false,
        'invalid_state',
        serverId
      )
    }
    const serverUrl = server.url
    const serverWorkspaceId = server.workspaceId
    try {
      assertSafeOauthServerUrl(serverUrl)
    } catch {
      return respond(
        'MCP OAuth requires https (or http://localhost for development).',
        false,
        'insecure_url',
        serverId
      )
    }

    // Burn state before token exchange so a replayed callback cannot reuse it.
    await timedStep('clearState(burn)', 10_000, () =>
      clearState(row.id, 'callback:burn-before-exchange')
    )

    const preregistered = await timedStep('loadPreregisteredClient', 15_000, () =>
      loadPreregisteredClient(server.id, serverUrl)
    )
    const provider = new SimMcpOauthProvider({ row, serverUrl, preregistered })
    let result: Awaited<ReturnType<typeof mcpAuthGuarded>>
    try {
      // An egress refusal of a URL the server named, or a code that is not that server's, is not
      // a Sim fault: returned as a value so timedStep does not error-log it.
      const outcome = await withResourceOutboundScope({ workspaceId: serverWorkspaceId }, () =>
        timedStep('mcpAuthGuarded', 120_000, () =>
          mcpAuthGuarded(provider, {
            serverUrl,
            authorizationResponse: { code, state, iss },
          }).catch((e: unknown) => {
            if (isMcpUrlRefusal(e) || e instanceof McpOauthSignInRefusedError) return e
            throw e
          })
        )
      )
      if (outcome instanceof Error) {
        logger.warn('MCP OAuth code exchange refused', {
          serverId: server.id,
          error: outcome.message,
        })
        return respond(
          outcome.message,
          false,
          outcome instanceof McpOauthSignInRefusedError
            ? 'sign_in_refused'
            : 'token_exchange_failed',
          server.id
        )
      }
      result = outcome
    } catch (e) {
      logger.error('Token exchange failed during MCP OAuth callback', e)
      return respond(
        'Token exchange failed. Please try again.',
        false,
        'token_exchange_failed',
        server.id
      )
    } finally {
      await timedStep('clearVerifier', 10_000, () => clearVerifier(row.id)).catch((e) =>
        logger.error('Failed to clear PKCE verifier after MCP OAuth callback', {
          error: toError(e).message,
        })
      )
    }

    if (result !== 'AUTHORIZED') {
      return respond('Authorization did not complete.', false, 'token_exchange_failed', server.id)
    }

    try {
      // forceRefresh: skip any stale cache from before re-auth.
      await timedStep('discoverServerTools', 60_000, () =>
        withResourceOutboundScope({ workspaceId: serverWorkspaceId }, () =>
          mcpService.discoverServerTools(
            { userId: session.user.id, workspaceSecretsOnly: false },
            server.id,
            serverWorkspaceId,
            'force'
          )
        )
      )
    } catch (e) {
      logger.warn('Post-auth tools refresh failed', toError(e).message)
    }

    return respond('Connected. You can close this window.', true, 'authorized', server.id)
  } catch (error) {
    logger.error('MCP OAuth callback failed', error)
    return respond('Authorization failed. Please try again.', false, 'unknown', serverId)
  }
})
