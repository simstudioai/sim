import { OAuthError, ServerError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { db } from '@sim/db'
import { mcpServers } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { truncate } from '@sim/utils/string'
import { and, eq, isNull } from 'drizzle-orm'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { startMcpOauthContract } from '@/lib/api/contracts/mcp'
import { parseRequest } from '@/lib/api/server'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { isMcpUrlRefusal } from '@/lib/mcp/domain-check'
import { withMcpAuth } from '@/lib/mcp/middleware'
import {
  assertSafeOauthServerUrl,
  getOrCreateOauthRow,
  loadPreregisteredClient,
  makeTimedStep,
  mcpAuthGuarded,
  McpOauthInsecureUrlError,
  McpOauthRedirectRequired,
  McpOauthSignInRefusedError,
  OauthStepTimeoutError,
  setOauthRowUser,
  SimMcpOauthProvider,
} from '@/lib/mcp/oauth'
import { createMcpErrorResponse } from '@/lib/mcp/utils'

const logger = createLogger('McpOauthStartAPI')
const timedStep = makeTimedStep(logger)
const OAUTH_START_TTL_MS = 10 * 60 * 1000
/**
 * Per-step budgets, kept small so the whole request stays under the client's 30s `/oauth/start`
 * deadline even in the worst case: up to four bounded DB steps (loadServer, getOrCreateOauthRow,
 * setOauthRowUser, loadPreregisteredClient) + the auth step = 4×4 + 10 = 26s, leaving margin for
 * middleware and network. OAuth discovery + DCR occasionally hits the transient
 * headers-then-stalled-body class documented for CDN-fronted MCP hosts; the bound turns that into
 * a fast, labeled failure so the popup closes with a clear error and the user can retry (a fresh
 * click = a fresh connection that dodges the per-connection stall) rather than the popup hanging
 * blank. We deliberately do NOT auto-retry here: `timedStep` can't cancel a wedged attempt, and a
 * lingering first attempt sharing this server's OAuth row could overwrite the retry's PKCE
 * verifier / state and break the callback.
 */
const DB_STEP_MS = 4_000
const MCP_AUTH_STEP_MS = 10_000
const MAX_SURFACED_ERROR_LENGTH = 250
const DCR_UNSUPPORTED_MESSAGE =
  "This server doesn't support automatic OAuth client registration. Add a pre-registered OAuth client ID and secret, or configure a token instead."

/**
 * The MCP SDK throws a plain `Error` (no typed class or code) when an auth server lacks a
 * `registration_endpoint`, so this string-match is the only available signal. Pinned to
 * `@modelcontextprotocol/sdk` v1.32.1 `registerClient` (client/auth.js): "Incompatible auth
 * server: does not support dynamic client registration". If a version bump rephrases this, the
 * 422 branch silently stops firing (users get a generic 500) — update the substring here.
 */
function isDynamicClientRegistrationUnsupported(error: unknown): boolean {
  return getErrorMessage(error, '')
    .toLowerCase()
    .includes('does not support dynamic client registration')
}

export function surfaceOauthError(error: unknown): string {
  // Spec-compliant OAuth servers throw typed subclasses with clean RFC 6749 fields.
  if (error instanceof OAuthError && !(error instanceof ServerError)) {
    return truncateSurfacedError(`${error.errorCode}: ${error.message}`)
  }

  // ServerError wraps non-spec response bodies as "HTTP N: Invalid OAuth error
  // response: ... Raw body: {...}". Dig the vendor message out of the JSON tail.
  if (error instanceof Error) {
    const rawBodyMatch = error.message.match(/Raw body:\s*(\{[\s\S]*\})\s*$/)
    if (rawBodyMatch) {
      try {
        const body = JSON.parse(rawBodyMatch[1]) as Record<string, unknown>
        const vendorMessage =
          (typeof body.error_description === 'string' && body.error_description) ||
          (typeof body.message === 'string' && body.message) ||
          (typeof body.error === 'string' && body.error) ||
          null
        if (vendorMessage) return truncateSurfacedError(`Authorization server: ${vendorMessage}`)
      } catch {}
    }
    return truncateSurfacedError(error.message.split('\n')[0] || 'Failed to start OAuth flow')
  }
  return 'Failed to start OAuth flow'
}

function truncateSurfacedError(message: string): string {
  return truncate(message, MAX_SURFACED_ERROR_LENGTH, '…')
}

export const dynamic = 'force-dynamic'

export const GET = withRouteHandler(
  withMcpAuth(
    'write',
    'mcp_tools.use'
  )(async (request: NextRequest, { userId, workspaceId }) => {
    try {
      const parsed = await parseRequest(startMcpOauthContract, request, {})
      if (!parsed.success) return parsed.response
      const { serverId } = parsed.data.query
      logger.info(`Starting MCP OAuth flow for server ${serverId}`)

      const [server] = await timedStep('loadServer', DB_STEP_MS, () =>
        db
          .select()
          .from(mcpServers)
          .where(
            and(
              eq(mcpServers.id, serverId),
              eq(mcpServers.workspaceId, workspaceId),
              isNull(mcpServers.deletedAt)
            )
          )
          .limit(1)
      )

      if (!server) {
        return createMcpErrorResponse(new Error('Server not found'), 'Server not found', 404)
      }
      if (server.authType !== 'oauth') {
        return createMcpErrorResponse(
          new Error(`Server authType is "${server.authType}", not oauth`),
          'Server is not configured for OAuth',
          400
        )
      }
      if (!server.url) {
        return createMcpErrorResponse(new Error('Server has no URL'), 'Missing server URL', 400)
      }
      const serverUrl = server.url
      try {
        assertSafeOauthServerUrl(serverUrl)
      } catch (e) {
        if (e instanceof McpOauthInsecureUrlError) {
          return createMcpErrorResponse(
            e,
            'MCP OAuth requires https (or http://localhost for development)',
            400
          )
        }
        throw e
      }

      const row = await timedStep('getOrCreateOauthRow', DB_STEP_MS, () =>
        getOrCreateOauthRow({
          mcpServerId: server.id,
          userId,
          workspaceId,
        })
      )
      const hasActiveFlow =
        !!row.state &&
        !!row.stateCreatedAt &&
        row.stateCreatedAt.getTime() > Date.now() - OAUTH_START_TTL_MS
      if (hasActiveFlow && row.userId && row.userId !== userId) {
        return createMcpErrorResponse(
          new Error('OAuth authorization already in progress'),
          'OAuth authorization already in progress for this server',
          409
        )
      }
      if (row.userId !== userId) {
        await timedStep('setOauthRowUser', DB_STEP_MS, () => setOauthRowUser(row.id, userId))
        row.userId = userId
      }
      const preregistered = await timedStep('loadPreregisteredClient', DB_STEP_MS, () =>
        loadPreregisteredClient(server.id, serverUrl)
      )
      const provider = new SimMcpOauthProvider({ row, serverUrl, preregistered })

      // OAuth discovery + DCR through the guarded fetch, bounded so a transient stall fails
      // fast with a labeled log instead of hanging the popup. `McpOauthRedirectRequired` is
      // the SUCCESS signal (a throw carrying the authorize URL), and an authorization-server
      // refusal or an egress refusal of a URL the server named is an expected outcome rather
      // than a Sim fault, so all are caught INSIDE the bounded step and returned as values —
      // otherwise timedStep would error-log them. Only a real error or a timeout escapes as a
      // throw.
      const authOutcome = await timedStep('mcpAuthGuarded', MCP_AUTH_STEP_MS, async () => {
        try {
          return { kind: 'result' as const, value: await mcpAuthGuarded(provider, { serverUrl }) }
        } catch (e) {
          if (e instanceof McpOauthRedirectRequired) {
            return { kind: 'redirect' as const, authorizationUrl: e.authorizationUrl }
          }
          if (isMcpUrlRefusal(e)) {
            return { kind: 'refused' as const, error: e }
          }
          if (isDynamicClientRegistrationUnsupported(e)) {
            return {
              kind: 'rejected' as const,
              error: toError(e),
              message: DCR_UNSUPPORTED_MESSAGE,
            }
          }
          if (e instanceof McpOauthSignInRefusedError) {
            return { kind: 'rejected' as const, error: e, message: e.message }
          }
          if (e instanceof OAuthError) {
            return { kind: 'rejected' as const, error: e, message: surfaceOauthError(e) }
          }
          throw e
        }
      })
      if (authOutcome.kind === 'redirect') {
        logger.info(`OAuth redirect for server ${serverId}`)
        return NextResponse.json({
          status: 'redirect',
          authorizationUrl: authOutcome.authorizationUrl,
        })
      }
      if (authOutcome.kind === 'rejected') {
        logger.warn('MCP OAuth flow refused', {
          serverId,
          error: authOutcome.error.message,
        })
        return createMcpErrorResponse(authOutcome.error, authOutcome.message, 422)
      }
      if (authOutcome.kind === 'refused') {
        logger.warn('MCP OAuth URL refused by egress policy', {
          serverId,
          error: authOutcome.error.message,
        })
        return createMcpErrorResponse(authOutcome.error, authOutcome.error.message, 400)
      }
      if (authOutcome.value === 'AUTHORIZED') {
        return NextResponse.json({ status: 'already_authorized' })
      }
      return createMcpErrorResponse(
        new Error('Provider did not capture redirect URL'),
        'Failed to start OAuth flow',
        500
      )
    } catch (error) {
      // Any bounded step timing out (DB reads or the auth step) is a stall, not a bug —
      // surface it as a fast 504 so the popup closes with a clear "try again" rather than a
      // generic 500. A fresh retry is a clean flow: the callback correlates on the `state`
      // nonce, so even if a lingering timed-out attempt later overwrites the row's state, the
      // user's authorize URL (carrying the fresh nonce) simply fails `invalid_state` — a clean
      // retry, never silent corruption.
      if (error instanceof OauthStepTimeoutError) {
        logger.warn('MCP OAuth start stalled')
        return createMcpErrorResponse(
          error,
          'Authorization is taking too long — please try again.',
          504
        )
      }
      logger.error('Error starting MCP OAuth flow:', error)
      return createMcpErrorResponse(toError(error), 'Failed to start OAuth flow', 500)
    }
  })
)
