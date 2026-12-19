import type { ApiKeyAccess } from '@sim/auth/principal'
import { safeCompare } from '@sim/security/compare'
import { sha256Base64Url, sha256Hex } from '@sim/security/hash'
import type { CliAuthScope } from '@/lib/api/contracts/cli-auth'
import { getRedisClient } from '@/lib/core/config/redis'

/**
 * Short-lived storage for CLI authorization approvals.
 *
 * The device-flow rendezvous: the CLI polls by `requestId` while the user
 * approves in a browser. The record is created only when a signed-in user
 * approves, so an abandoned flow leaves nothing behind — nothing to expire, and
 * nothing to poll until the click happens.
 *
 * Redis rather than Postgres: the records are ephemeral and self-expiring, so a
 * table would need a migration plus a sweeper for rows that are garbage two
 * minutes after they're written. It holds no credential — the API key is minted
 * at poll time, so a Redis dump yields nothing redeemable.
 */

const APPROVAL_TTL_MS = 120_000
// The mint lock must outlive the approval it guards: if a mint succeeds but the
// cleanup delete fails, the still-held lock is what stops a later poll from
// re-minting the now-orphaned key. Matching the approval TTL means the record
// and the lock expire together, so there is never a window where the approval
// is redeemable but the lock is gone.
const MINT_LOCK_TTL_MS = APPROVAL_TTL_MS

interface ApprovalRecord {
  /** BASE64URL(SHA256(pollSecret)) — the CLI proves possession of the secret at poll time. */
  challenge: string
  /** Always taken from the approving user's session, never from a request body. */
  userId: string
  /** The approving session: no key is minted once it has ended. Absent on older records. */
  sessionId?: string
  /**
   * Which key space to mint from, fixed at approval time. Recording it here
   * rather than reading it from the poll body is what makes the browser consent
   * binding: the poll carries only a secret, so it cannot widen what the user
   * agreed to. Absent on records written before the field existed — those are
   * copilot approvals.
   */
  scope?: CliAuthScope
  /** Platform scope only: the workspace the user picked, for the terminal's default. */
  workspaceId?: string
  /** Whether to mint a key scoped to `workspaceId`. Admin-verified at approval. */
  workspaceBound?: boolean
  /** Platform scope only: the approved access. Absent on older records, which mint full access. */
  access?: ApiKeyAccess
  /** Platform scope only: the approved lifetime in days. Absent means the key never expires. */
  expiresInDays?: number
  createdAt: number
}

export interface ApprovalGrant {
  userId: string
  sessionId?: string
  scope: CliAuthScope
  workspaceId: string | null
  workspaceBound: boolean
  access: ApiKeyAccess
  expiresInDays: number | null
}

export type PollResult = { status: 'pending' } | ({ status: 'approved' } & ApprovalGrant)

/**
 * `requestId` is the rendezvous handle the CLI puts in the browser URL, so it is
 * semi-public (OAuth's `user_code`, not its `device_code`). Hashing it as the
 * key keeps raw ids out of a Redis dump; the actual secret is the pollSecret,
 * never stored in the clear.
 */
function approvalKey(requestId: string): string {
  return `cli:auth:req:${sha256Hex(requestId)}`
}

/** Guards the mint step so two concurrent valid polls can't both mint a key. */
function mintLockKey(requestId: string): string {
  return `cli:auth:mint:${sha256Hex(requestId)}`
}

/** Records a signed-in user's approval. Overwrites any prior approval for the same request. */
export async function createApproval(
  userId: string,
  requestId: string,
  challenge: string,
  grant: {
    scope: CliAuthScope
    workspaceId?: string
    workspaceBound?: boolean
    access?: ApiKeyAccess
    expiresInDays?: number
    sessionId?: string
  } = {
    scope: 'copilot',
  }
): Promise<void> {
  const redis = getRedisClient()
  const record: ApprovalRecord = {
    challenge,
    userId,
    scope: grant.scope,
    ...(grant.workspaceId
      ? { workspaceId: grant.workspaceId, workspaceBound: grant.workspaceBound === true }
      : {}),
    ...(grant.access ? { access: grant.access } : {}),
    ...(grant.expiresInDays ? { expiresInDays: grant.expiresInDays } : {}),
    ...(grant.sessionId ? { sessionId: grant.sessionId } : {}),
    createdAt: Date.now(),
  }
  await redis.set(approvalKey(requestId), JSON.stringify(record), 'PX', APPROVAL_TTL_MS)
}

/**
 * Polls for an approval and reserves the mint slot, without consuming the
 * approval itself.
 *
 * `pending` covers every non-terminal state — not yet approved, expired, a wrong
 * `pollSecret`, or another poll already minting — so the endpoint is not an
 * oracle for which requests exist or whether a secret is close. The approving
 * user is returned only to a caller that proves possession of the secret.
 *
 * Verifies *before* reserving: an attacker who knows the semi-public `requestId`
 * but not the secret can never touch the record. The reservation is an atomic
 * `SET NX` lock (not a delete) so two concurrent valid polls can't both mint,
 * while the approval survives a *failed* mint — the caller releases the lock and
 * a later poll retries, instead of forcing a fresh browser approval. Its short
 * TTL frees the slot if the minting caller dies. Callers MUST finish with
 * {@link completeApproval} on success or {@link releaseMint} on failure.
 */
export async function pollApproval(requestId: string, pollSecret: string): Promise<PollResult> {
  const redis = getRedisClient()

  const raw = await redis.get(approvalKey(requestId))
  if (!raw) return { status: 'pending' }

  const record = JSON.parse(raw) as ApprovalRecord
  if (!safeCompare(sha256Base64Url(pollSecret), record.challenge)) return { status: 'pending' }

  const reserved = await redis.set(mintLockKey(requestId), '1', 'PX', MINT_LOCK_TTL_MS, 'NX')
  if (reserved !== 'OK') return { status: 'pending' }

  return {
    status: 'approved',
    userId: record.userId,
    sessionId: record.sessionId,
    scope: record.scope ?? 'copilot',
    workspaceId: record.workspaceId ?? null,
    workspaceBound: record.workspaceBound === true,
    access: record.access ?? 'write',
    expiresInDays: record.expiresInDays ?? null,
  }
}

/** Consumes the approval after a successful mint — single-use from here on. */
export async function completeApproval(requestId: string): Promise<void> {
  const redis = getRedisClient()
  await redis.del(approvalKey(requestId), mintLockKey(requestId))
}

/** Releases the mint reservation after a failed mint so a later poll can retry. */
export async function releaseMint(requestId: string): Promise<void> {
  const redis = getRedisClient()
  await redis.del(mintLockKey(requestId))
}
