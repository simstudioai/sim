import type { ApiKeyAccess } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import {
  apiKeyCreationErrorStatus,
  performCreatePersonalApiKey,
  performCreateWorkspaceApiKey,
} from '@/lib/api-key/orchestration'
import { pollCliAuthContract } from '@/lib/api/contracts'
import { DAY_MS } from '@/lib/api/contracts/api-keys'
import { parseRequest } from '@/lib/api/server'
import type { ApprovalGrant } from '@/lib/cli-auth/approval-store'
import { completeApproval, pollApproval, releaseMint } from '@/lib/cli-auth/approval-store'
import { cliHandoffRefusal } from '@/lib/cli-auth/authorization'
import { enforceIpRateLimit } from '@/lib/core/rate-limiter'
import type { TokenBucketConfig } from '@/lib/core/rate-limiter/storage'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { CopilotApiKeyError } from '@/lib/mothership/server/api-keys'
import { generateCopilotApiKeyForSession } from '@/lib/mothership/server/session-api-keys'

const logger = createLogger('CliAuthPollAPI')

/**
 * The CLI polls every 2s (30/min) for up to 15 minutes. The default public-IP
 * bucket (10 burst, 5/min) would 429 within ~20s, so size the limit to the poll
 * cadence with headroom. The endpoint is not a brute-force surface — an unknown
 * request id just returns `pending`, and minting needs the 256-bit verifier — so
 * a generous per-IP limit is safe.
 */
const POLL_RATE_LIMIT: TokenBucketConfig = {
  maxTokens: 60,
  refillRate: 60,
  refillIntervalMs: 60_000,
}

/**
 * Names a minted key for the instant it was issued, e.g. `CLI (2026-07-30
 * 15:42:07Z)`.
 *
 * Second precision, not day: key names are unique per owner, so a date-only
 * name made the second login of the day fail outright with "a key named …
 * already exists" — after the user had already approved in the browser. UTC so
 * the name is unambiguous in a shared workspace list and sorts chronologically.
 */
function cliKeyName(): string {
  return `CLI (${new Date().toISOString().slice(0, 19).replace('T', ' ')}Z)`
}

/**
 * Slack added to an approved lifetime. Key creation refuses an expiry under one
 * day from its own clock reading, which comes a moment after this one, so a
 * one-day approval would otherwise always be refused.
 */
const EXPIRY_SLACK_MS = 60_000

/** The expiry the approval asked for, counted from now; null for a key that never expires. */
function approvedExpiresAt(grant: ApprovalGrant): string | null {
  if (grant.expiresInDays === null) return null
  return new Date(Date.now() + grant.expiresInDays * DAY_MS + EXPIRY_SLACK_MS).toISOString()
}

/**
 * Mints from the key space the approval recorded.
 *
 * A name collision is still surfaced rather than retried under a suffixed name:
 * with second precision it means something genuinely unexpected, and silently
 * accumulating near-identical rows would hide it.
 */
async function mintForGrant(
  grant: ApprovalGrant,
  request: NextRequest
): Promise<
  | {
      ok: true
      key: { id: string; apiKey: string; name: string }
      settings?: { access: ApiKeyAccess; expiresAt: string | null }
    }
  | { ok: false; status: number; message: string }
> {
  const name = cliKeyName()

  if (grant.scope === 'copilot') {
    try {
      const key = await generateCopilotApiKeyForSession(grant, name, {
        source: 'cli',
        request,
      })
      if (!key) {
        return { ok: false, status: 401, message: 'The session that approved this login has ended' }
      }
      return { ok: true, key: { id: key.id, apiKey: key.apiKey, name } }
    } catch (error) {
      const status = error instanceof CopilotApiKeyError ? error.upstreamStatus : undefined
      return { ok: false, status: status ?? 500, message: 'Failed to generate copilot API key' }
    }
  }

  // `workspaceId` alone only names the terminal's default workspace; binding the
  // key to it is a separate decision made at approval and rechecked by
  // `cliHandoffRefusal`. Nothing in the poll body can set it; access and lifetime
  // come from the same approval.
  const settings = { access: grant.access, expiresAt: approvedExpiresAt(grant) }
  const result =
    grant.workspaceBound && grant.workspaceId
      ? await performCreateWorkspaceApiKey({
          workspaceId: grant.workspaceId,
          userId: grant.userId,
          sessionId: grant.sessionId,
          name,
          source: 'cli',
          request,
          ...settings,
        })
      : await performCreatePersonalApiKey({
          userId: grant.userId,
          sessionId: grant.sessionId,
          name,
          source: 'cli',
          request,
          ...settings,
        })

  if (!result.success || !result.key) {
    return {
      ok: false,
      status: apiKeyCreationErrorStatus(result.errorCode),
      message: result.error ?? 'Failed to generate API key',
    }
  }

  return {
    ok: true,
    key: { id: result.key.id, apiKey: result.key.key, name },
    settings: {
      access: result.key.access,
      expiresAt: result.key.expiresAt?.toISOString() ?? null,
    },
  }
}

/**
 * The CLI's poll endpoint. Unauthenticated by necessity — the CLI has no
 * session — but the request id is only a rendezvous handle and minting requires
 * the poll secret, which never leaves the CLI. Returns `pending` until the user
 * approves; on an authorized poll it mints, then consumes the approval — a
 * failed mint releases the reservation so a later poll can retry.
 */
export const POST = withRouteHandler(async (request: NextRequest) => {
  const rateLimited = await enforceIpRateLimit('cli-auth-poll', request, POLL_RATE_LIMIT)
  if (rateLimited) return rateLimited

  const parsed = await parseRequest(pollCliAuthContract, request, {})
  if (!parsed.success) return parsed.response

  const { request: requestId, verifier } = parsed.data.body

  const result = await pollApproval(requestId, verifier)
  if (result.status === 'pending') {
    return NextResponse.json({ status: 'pending' })
  }

  /**
   * {@link cliHandoffRefusal}. A refusal consumes the approval, since a retry would only be
   * refused again; a check that fails to run releases the reservation so a later poll retries.
   */
  let refusal: Awaited<ReturnType<typeof cliHandoffRefusal>>
  try {
    refusal = await cliHandoffRefusal(result)
  } catch (error) {
    logger.error('Failed to recheck a CLI approval before minting', {
      error,
      userId: result.userId,
    })
    await releaseMint(requestId)
    return NextResponse.json({ error: 'Could not check CLI access. Try again.' }, { status: 503 })
  }
  if (refusal) {
    await completeApproval(requestId).catch((error) => {
      logger.error('Failed to consume a refused CLI approval', { error, userId: result.userId })
    })
    logger.warn('CLI key mint refused on poll', {
      userId: result.userId,
      scope: result.scope,
      workspaceId: result.workspaceId,
      status: refusal.status,
    })
    return NextResponse.json({ error: refusal.error }, { status: refusal.status })
  }

  const minted = await mintForGrant(result, request)
  if (!minted.ok) {
    // Mint failed — release the reservation so a later poll can retry.
    await releaseMint(requestId)
    return NextResponse.json({ error: minted.message }, { status: minted.status })
  }

  // Mint succeeded — the key exists. Consuming the approval is best-effort: a
  // cleanup failure must NOT release the lock (that would let a later poll mint
  // a second, orphaned key). The record and lock share a TTL and expire together.
  await completeApproval(requestId).catch((error) => {
    logger.error('Failed to consume CLI approval after minting', {
      error,
      userId: result.userId,
    })
  })
  logger.info('Minted CLI key on approved poll', {
    userId: result.userId,
    scope: result.scope,
    workspaceId: result.workspaceId,
    workspaceBound: result.workspaceBound,
    access: minted.settings?.access,
    expiresAt: minted.settings?.expiresAt,
  })
  return NextResponse.json({
    status: 'complete',
    key: minted.key,
    scope: result.scope,
    workspaceId: result.workspaceId,
    workspaceBound: result.workspaceBound,
    ...minted.settings,
  })
})
