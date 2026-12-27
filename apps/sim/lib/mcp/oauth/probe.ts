import { extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { createLogger } from '@sim/logger'
import { isLoopbackHostname } from '@sim/security/hostnames'
import { createPinnedFetchWithDispatcher } from '@/lib/core/security/input-validation.server'
import { MCP_EGRESS_PROFILE } from '@/lib/mcp/domain-check'
import { assertSafeOauthServerUrl } from '@/lib/mcp/oauth/url-validation'
import { createSsrfGuardedMcpFetch } from '@/lib/mcp/pinned-fetch'
import type { McpAuthType } from '@/lib/mcp/types'

const logger = createLogger('McpOauthProbe')

const PROBE_TIMEOUT_MS = 5000

type McpChallenge = ReturnType<typeof extractWWWAuthenticateParams>

/** Classifies an MCP server's auth requirement by how it answers without a sign-in. */
export async function detectMcpAuthType(
  url: string,
  resolvedIP?: string | null
): Promise<McpAuthType> {
  const answer = await probeMcpServer(url, resolvedIP)
  if (answer?.ok) return 'none'
  // RFC 9728: resource_metadata / scope signal OAuth; a bare invalid_token is generic Bearer (API-key servers use it too).
  return answer?.challenge?.resourceMetadataUrl || answer?.challenge?.scope ? 'oauth' : 'headers'
}

/**
 * Where the server says its OAuth resource metadata is, for one that does not serve it at the
 * well-known address. Undefined when it names no address, or one Sim must not use.
 */
export async function findMcpResourceMetadataUrl(url: string): Promise<URL | undefined> {
  const named = (await probeMcpServer(url))?.challenge?.resourceMetadataUrl
  if (!named) return undefined
  try {
    return assertSafeOauthServerUrl(named.href)
  } catch {
    return undefined
  }
}

/**
 * Sends an MCP server a first message without a sign-in. Undefined when it cannot be reached.
 *
 * The probe must never re-resolve DNS independently of the caller's SSRF
 * validation, or it re-opens the DNS-rebinding window. When the caller passes a
 * pre-validated `resolvedIP` the connection is pinned to it; otherwise an
 * SSRF-guarded fetch validates and pins each request itself.
 */
async function probeMcpServer(
  url: string,
  resolvedIP?: string | null
): Promise<{ ok: boolean; challenge?: McpChallenge } | undefined> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  const isLoopbackHttp = parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)
  if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
    return undefined
  }

  // Pre-validated IP → pin directly (we own the Agent); otherwise the SSRF-guarded fetch
  // self-manages its per-request Agent teardown.
  const pinned = resolvedIP
    ? createPinnedFetchWithDispatcher(resolvedIP, { profile: MCP_EGRESS_PROFILE })
    : undefined
  const probeFetch: FetchLike =
    pinned?.fetch ?? createSsrfGuardedMcpFetch({ serverUrl: url, followRedirects: 'caller' })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  // Session cleanup runs after we return; the pinned Agent must outlive it, so tear it
  // down once cleanup settles.
  let sessionClose: Promise<void> = Promise.resolve()

  try {
    const res = await probeFetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'sim-platform-probe', version: '1.0.0' },
        },
      }),
      signal: controller.signal,
    })

    const sessionId = res.headers.get('mcp-session-id')
    if (sessionId) {
      sessionClose = closeMcpSession(url, sessionId, probeFetch)
    }

    return {
      ok: res.ok,
      ...(res.status === 401 ? { challenge: extractWWWAuthenticateParams(res) } : {}),
    }
  } catch (e) {
    logger.warn(`Probe failed for ${url}`, e)
    return undefined
  } finally {
    clearTimeout(timer)
    // destroy() after the session-close hop settles, so that cleanup isn't aborted mid-flight.
    if (pinned) {
      void sessionClose.finally(() => pinned.dispatcher.destroy().catch(() => {}))
    }
  }
}

/**
 * Best-effort DELETE to release the streamable-HTTP session the probe just
 * allocated. Reuses the probe's pinned fetch so this cleanup hop stays pinned.
 * Failures are ignored — the session will expire on the server side.
 */
async function closeMcpSession(
  url: string,
  sessionId: string,
  probeFetch: FetchLike
): Promise<void> {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    try {
      await probeFetch(url, {
        method: 'DELETE',
        headers: { 'Mcp-Session-Id': sessionId },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  } catch {
    // Ignore — best-effort cleanup
  }
}
