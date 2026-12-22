import type { ApiKeyAccess } from '@sim/auth/principal'
import { db } from '@sim/db'
import { generalApiAccess } from '@sim/db/personal-api-key-scopes'
import { apiKey as apiKeyTable, organizationApiKey, user as userTable } from '@sim/db/schema'
import { createLogger, setRequestAuth } from '@sim/logger'
import { and, eq, isNull, lt, or } from 'drizzle-orm'
import { hashApiKey } from '@/lib/api-key/crypto'
import { API_KEY_EXPIRED, GENERAL_API_SCOPE_REQUIRED } from '@/lib/api-key/policy-messages'
import { readPersonalKeyScopes } from '@/lib/api-key/principal'
import { type ApiKeyRejectionReason, recordApiKeyRejection } from '@/lib/api-key/rejection-audit'
import { getAuthPool } from '@/lib/auth/database-context'
import { createDetachedTouch } from '@/lib/core/utils/background'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'
import { getWorkspaceBillingSettings, type WorkspaceBillingSettings } from '@/lib/workspaces/utils'

const logger = createLogger('ApiKeyService')

export interface ApiKeyAuthOptions {
  userId?: string
  workspaceId?: string
  keyTypes?: ('personal' | 'workspace')[]
}

export interface ApiKeyAuthResult {
  success: boolean
  userId?: string
  keyId?: string
  keyType?: 'personal' | 'workspace'
  access?: ApiKeyAccess
  keyName?: string
  /** A personal key's stored scopes; null for a key from before scopes existed. */
  scopes?: string[] | null
  workspaceId?: string
  error?: string
}

const INVALID = { success: false, error: 'Invalid API key' } as const

interface HashCandidate {
  id: string
  userId: string
  workspaceId: string | null
  type: string
  name: string
  access: ApiKeyAccess
  scopes: string[] | null
  expiresAt: Date | null
  userBanned: boolean | null
  userSuspendedAt: Date | null
}

/**
 * Authenticate an API key from header with flexible filtering options.
 *
 * Looks up a single row by `sha256(apiKeyHeader)` and applies the scope /
 * expiry / permission gates. An expired key reports {@link API_KEY_EXPIRED};
 * any other miss — no matching hash or a failed gate — returns `INVALID`.
 *
 * Every surface that authenticates here is the General API, and some never reach
 * the operation funnel, so a personal key without a General API scope is refused
 * here.
 */
export async function authenticateApiKeyFromHeader(
  apiKeyHeader: string,
  options: ApiKeyAuthOptions = {}
): Promise<ApiKeyAuthResult> {
  if (!apiKeyHeader) {
    return { success: false, error: 'API key required' }
  }

  try {
    let workspaceSettings: WorkspaceBillingSettings | null = null

    if (options.workspaceId) {
      workspaceSettings = await getWorkspaceBillingSettings(options.workspaceId, getAuthPool())
      if (!workspaceSettings) {
        return { success: false, error: 'Workspace not found' }
      }
    }

    const keyHash = hashApiKey(apiKeyHeader)
    const rows: HashCandidate[] = await getAuthPool()
      .select({
        id: apiKeyTable.id,
        userId: apiKeyTable.userId,
        workspaceId: apiKeyTable.workspaceId,
        type: apiKeyTable.type,
        name: apiKeyTable.name,
        access: apiKeyTable.access,
        scopes: apiKeyTable.scopes,
        expiresAt: apiKeyTable.expiresAt,
        userBanned: userTable.banned,
        userSuspendedAt: userTable.suspendedAt,
      })
      .from(apiKeyTable)
      .leftJoin(userTable, eq(apiKeyTable.userId, userTable.id))
      .where(eq(apiKeyTable.keyHash, keyHash))

    if (rows.length === 0) return INVALID

    const record = rows[0]
    const keyType = record.type as 'personal' | 'workspace'

    const recordRejection = (reason: ApiKeyRejectionReason) =>
      recordApiKeyRejection(
        {
          id: record.id,
          name: record.name,
          workspaceId: record.workspaceId,
          ...(keyType === 'personal' ? { ownerId: record.userId } : {}),
        },
        reason
      )

    // Defense in depth: banning deletes a user's keys, but reject any survivor too.
    if (record.userBanned) {
      recordRejection('owner_banned')
      return INVALID
    }

    /**
     * A suspension deliberately leaves the account's resources intact, so unlike
     * a ban it does not delete the keys. Refusing a personal key here is what
     * ends the member's own machine access. A workspace key is shared and
     * belongs to the workspace, so one member's suspension does not break it.
     */
    if (record.userSuspendedAt && keyType === 'personal') {
      recordRejection('owner_suspended')
      return INVALID
    }

    if (options.userId && record.userId !== options.userId) return INVALID
    if (options.keyTypes?.length && !options.keyTypes.includes(keyType)) return INVALID

    if (
      options.workspaceId &&
      keyType === 'workspace' &&
      record.workspaceId !== options.workspaceId
    ) {
      return INVALID
    }

    if (options.workspaceId && keyType === 'personal') {
      if (!workspaceSettings?.allowPersonalApiKeys) return INVALID
      if (!record.userId) return INVALID

      const permission = await getUserEntityPermissions(
        record.userId,
        'workspace',
        options.workspaceId
      )
      if (permission === null) return INVALID
    }

    /** Last, so a key that fails any other gate reports invalid rather than expired. */
    if (record.expiresAt && record.expiresAt < new Date()) {
      recordRejection('expired')
      return { success: false, error: API_KEY_EXPIRED }
    }

    if (keyType === 'personal' && !generalApiAccess(readPersonalKeyScopes(record))) {
      recordRejection('missing_api_scope')
      return { success: false, error: GENERAL_API_SCOPE_REQUIRED }
    }

    logger.debug('API key matched via hash lookup', { keyId: record.id, keyType })
    setRequestAuth(
      { kind: keyType === 'personal' ? 'personal_api_key' : 'workspace_api_key' },
      { preserveExisting: true }
    )

    return {
      success: true,
      userId: record.userId,
      keyId: record.id,
      keyType,
      access: record.access,
      keyName: record.name,
      scopes: record.scopes,
      workspaceId: record.workspaceId || options.workspaceId || undefined,
    }
  } catch (error) {
    logger.error('API key authentication error:', error)
    return { success: false, error: 'Authentication failed' }
  }
}

const LAST_USED_STALENESS_WINDOW_MS = 10 * 60 * 1000

const touchApiKeyLastUsed = createDetachedTouch({
  label: 'API key last used',
  write: writeLastUsed,
  debounce: { intervalMs: LAST_USED_STALENESS_WINDOW_MS, maxKeys: 10_000 },
})

/**
 * Record that an API key was used, without delaying the request.
 *
 * `lastUsed` is display-only, so the write is detached (see {@link createDetachedTouch}): a
 * commit waiting on the database must never hold up an authenticated request. Across processes
 * the write only fires when the stored value is older than {@link LAST_USED_STALENESS_WINDOW_MS},
 * so high-traffic keys do not rewrite the same row on every request. The 10-minute window matches
 * GitLab's personal-access-token last-used tracking.
 */
export function updateApiKeyLastUsed(keyId: string): void {
  touchApiKeyLastUsed(keyId)
}

async function writeLastUsed(keyId: string): Promise<void> {
  try {
    const staleBefore = new Date(Date.now() - LAST_USED_STALENESS_WINDOW_MS)
    await db
      .update(apiKeyTable)
      .set({ lastUsed: new Date() })
      .where(
        and(
          eq(apiKeyTable.id, keyId),
          or(isNull(apiKeyTable.lastUsed), lt(apiKeyTable.lastUsed, staleBefore))
        )
      )
  } catch (error) {
    logger.error('Error updating API key last used:', error)
  }
}

const touchOrganizationApiKeyLastUsed = createDetachedTouch({
  label: 'Organization API key last used',
  write: writeOrganizationApiKeyLastUsed,
  debounce: { intervalMs: LAST_USED_STALENESS_WINDOW_MS, maxKeys: 10_000 },
})

/** {@link updateApiKeyLastUsed} for an organization API key. */
export function updateOrganizationApiKeyLastUsed(keyId: string): void {
  touchOrganizationApiKeyLastUsed(keyId)
}

async function writeOrganizationApiKeyLastUsed(keyId: string): Promise<void> {
  try {
    const staleBefore = new Date(Date.now() - LAST_USED_STALENESS_WINDOW_MS)
    await db
      .update(organizationApiKey)
      .set({ lastUsed: new Date() })
      .where(
        and(
          eq(organizationApiKey.id, keyId),
          or(isNull(organizationApiKey.lastUsed), lt(organizationApiKey.lastUsed, staleBefore))
        )
      )
  } catch (error) {
    logger.error('Error updating organization API key last used:', error)
  }
}
