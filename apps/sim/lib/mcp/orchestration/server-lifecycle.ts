import { AuditAction, AuditResourceType, auditUpdatedFields, recordAudit } from '@sim/audit'
import { db, mcpServers } from '@sim/db'
import { credential, mcpServerOauth, workflowBlocks } from '@sim/db/schema'
import { sealBlockSubBlocks } from '@sim/db/sealed-json'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { and, eq, isNull } from 'drizzle-orm'
import { isEqual } from 'es-toolkit'
import type { NextRequest } from 'next/server'
import { encryptSecret } from '@/lib/core/security/encryption'
import { sanitizeUrlForLog } from '@/lib/core/utils/logging'
import type { DbOrTx } from '@/lib/db/types'
import {
  McpDnsResolutionError,
  McpDomainNotAllowedError,
  McpSsrfError,
  validateMcpDomain,
  validateMcpServerSsrf,
} from '@/lib/mcp/domain-check'
import { detectMcpAuthType, oauthCredsChanged, revokeMcpOauthTokens } from '@/lib/mcp/oauth'
import { mcpService } from '@/lib/mcp/service'
import { sanitizeForHttp } from '@/lib/mcp/shared'
import type { McpAuthType } from '@/lib/mcp/types'
import { generateMcpServerId, isSameMcpServerDestination } from '@/lib/mcp/utils'
import { captureServerEvent } from '@/lib/posthog/server'

const logger = createLogger('McpServerOrchestration')

type McpServerOrchestrationErrorCode =
  'validation' | 'not_found' | 'forbidden' | 'bad_gateway' | 'conflict' | 'internal'

type McpServerTransport = (typeof mcpServers.$inferInsert)['transport']

interface ActorMetadata {
  actorName?: string | null
  actorEmail?: string | null
  request?: NextRequest
}

export interface PerformCreateMcpServerParams extends ActorMetadata {
  workspaceId: string
  userId: string
  /** The person choosing the URL and headers; null when no person is. */
  configuredBy: string | null
  name: string
  description?: string | null
  transport?: McpServerTransport
  url: string
  headers?: Record<string, string>
  timeout?: number
  retries?: number
  enabled?: boolean
  source?: string
  authType?: McpAuthType
  oauthClientId?: string | null
  oauthClientIdProvided?: boolean
  oauthClientSecret?: string | null
  oauthClientSecretProvided?: boolean
  existingServerBehavior?: 'update' | 'reject'
}

export interface PerformUpdateMcpServerParams extends ActorMetadata {
  workspaceId: string
  userId: string
  /** The person making the change; null when no person is. Recorded only if they change the URL or a header. */
  configuredBy: string | null
  serverId: string
  /**
   * Whether the caller may point the server at a different host or path.
   * Deployed workflows pin a server by id, so this is reserved for admins.
   */
  allowDestinationChange: boolean
  name?: string
  description?: string | null
  transport?: McpServerTransport
  url?: string
  headers?: Record<string, string>
  timeout?: number
  retries?: number
  enabled?: boolean
  authType?: McpAuthType
  oauthClientId?: string | null
  oauthClientIdProvided?: boolean
  oauthClientSecret?: string | null
  oauthClientSecretProvided?: boolean
}

export interface PerformDeleteMcpServerParams extends ActorMetadata {
  workspaceId: string
  userId: string
  serverId: string
  source?: string
}

export interface PerformMcpServerResult {
  success: boolean
  error?: string
  errorCode?: McpServerOrchestrationErrorCode
  serverId?: string
  server?: typeof mcpServers.$inferSelect
  updated?: boolean
  /**
   * Whether an `updated` result brought a soft-deleted row back rather than
   * rewriting a live one. The two need different audit actions: a revival is an
   * addition, a rewrite is an update.
   */
  revived?: boolean
  authType?: McpAuthType
  configurationChanged?: boolean
  retiredManagedConnectionIds?: string[]
  /**
   * Fields the update's SET clause wrote, minus `updatedAt`, for audit. Only
   * the writer knows these: a param is not a write, and callers cannot see the
   * `connectionStatus`/`lastConnected`/`lastError` reset that an auth or
   * credential change forces. Record this instead of deriving names from input.
   */
  updatedFields?: string[]
}

export type McpServerMutationAction = 'create' | 'update' | 'delete'

type ValidateMcpServerUrlResult =
  { ok: true; resolvedIP: string | null } | { ok: false; result: PerformMcpServerResult }

/**
 * Checks an MCP server URL the way a create or URL change does before it writes: the domain
 * allowlist and egress policy (`forbidden`) and DNS (`bad_gateway`), as the result a refused write
 * returns. A URL whose hostname holds an env reference passes, checked again once resolved.
 */
export async function validateMcpServerUrl(url: string): Promise<ValidateMcpServerUrlResult> {
  try {
    validateMcpDomain(url)
    const resolvedIP = await validateMcpServerSsrf(url)
    return { ok: true, resolvedIP }
  } catch (error) {
    if (error instanceof McpDomainNotAllowedError || error instanceof McpSsrfError) {
      return { ok: false, result: { success: false, error: error.message, errorCode: 'forbidden' } }
    }
    if (error instanceof McpDnsResolutionError) {
      return {
        ok: false,
        result: { success: false, error: error.message, errorCode: 'bad_gateway' },
      }
    }
    throw error
  }
}

const MANAGED_SERVER_REFUSAL = {
  success: false,
  error: 'This MCP server is managed from its Credential Group settings',
  errorCode: 'conflict',
} as const satisfies PerformMcpServerResult

const REENTER_CLIENT_SECRET_REFUSAL = {
  success: false,
  error: 'Enter the OAuth client secret again to change the server URL',
  errorCode: 'validation',
} as const satisfies PerformMcpServerResult

/**
 * What an update does with the saved OAuth client secret. The new URL names its own authorization
 * server, and the grant that bound the secret to the old one is deleted with the change, so
 * carrying the secret over would let someone who cannot read it send it to a server of their
 * choosing. It must be entered again, or is cleared when the server no longer uses the client.
 */
function savedSecretOutcome({
  urlChanged,
  authType,
  params,
  current,
}: {
  urlChanged: boolean
  authType: McpAuthType
  params: Pick<
    PerformUpdateMcpServerParams,
    'oauthClientId' | 'oauthClientIdProvided' | 'oauthClientSecretProvided'
  >
  current: Pick<typeof mcpServers.$inferSelect, 'oauthClientId' | 'oauthClientSecret'>
}): 'unaffected' | 'absent' | 'reenter' | 'clear' {
  if (!urlChanged || params.oauthClientSecretProvided) return 'unaffected'
  if (current.oauthClientSecret === null) return 'absent'
  const oauthClientId = params.oauthClientIdProvided ? params.oauthClientId : current.oauthClientId
  return authType === 'oauth' && oauthClientId ? 'reenter' : 'clear'
}

interface McpDestination {
  url?: string | null
  headers?: unknown
}

/** Headers as the settings form sends them: cleaned, without the ones that end up empty. */
function cleanedHeaders(headers: unknown): [name: string, value: string][] {
  return Object.entries(headers ?? {})
    .map(([name, value]): [string, string] => [
      sanitizeForHttp(name),
      typeof value === 'string' ? sanitizeForHttp(value) : '',
    ])
    .filter(([name, value]) => name !== '' && value !== '')
}

/**
 * Whether `next` has a URL or a header that `current` lacks. Whoever makes that change becomes the
 * server's author. Headers without a reference count too, because one like `Host` can redirect the
 * others.
 *
 * A dropped header or character must not count. The settings form tests and saves every server it
 * opens, and drops some on the way, so a server stored with one of those would otherwise make each
 * person who opens it vouch for references they never chose.
 */
function changesConnection(current: McpDestination, next: McpDestination): boolean {
  if (sanitizeForHttp(current.url ?? '') !== sanitizeForHttp(next.url ?? '')) return true
  const stored = cleanedHeaders(current.headers)
  return cleanedHeaders(next.headers).some(
    (header) => !stored.some((existing) => isEqual(existing, header))
  )
}

/**
 * Locks the server and reports whether its URL and headers are still what the caller read. Compared
 * here and not in the `UPDATE`, because header values are sealed in the table.
 */
async function lockIfUnchanged(
  tx: DbOrTx,
  serverId: string,
  read: McpDestination
): Promise<boolean> {
  const [locked] = await tx
    .select({ url: mcpServers.url, headers: mcpServers.headers })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId))
    .for('update')
  return locked !== undefined && locked.url === read.url && isEqual(locked.headers, read.headers)
}

export async function createMcpServer(
  params: Omit<PerformCreateMcpServerParams, keyof ActorMetadata | 'source'>
): Promise<PerformMcpServerResult> {
  const validation = await validateMcpServerUrl(params.url)
  if (!validation.ok) return validation.result
  const validatedIP = validation.resolvedIP

  const transport = params.transport || 'streamable-http'
  const timeout = params.timeout || 30000
  /**
   * `0` is a published, in-range value meaning "no retry", so the default may
   * only apply when the field is absent. `||` folded it into `3`, which is the
   * opposite of what the caller asked for; the update path already guards on
   * `!== undefined`.
   */
  const retries = params.retries ?? 3
  const enabled = params.enabled !== false
  const serverId = params.url ? generateMcpServerId(params.workspaceId, params.url) : generateId()

  const oauthClientSecretEncrypted = params.oauthClientSecret
    ? (await encryptSecret(params.oauthClientSecret)).encrypted
    : null
  const oauthClientId = params.oauthClientId || null
  const hasHeaders = params.headers && Object.keys(params.headers).length > 0

  try {
    const [existingServer] = await db
      .select({
        id: mcpServers.id,
        deletedAt: mcpServers.deletedAt,
        url: mcpServers.url,
        transport: mcpServers.transport,
        headers: mcpServers.headers,
        authType: mcpServers.authType,
        oauthClientId: mcpServers.oauthClientId,
        oauthClientSecret: mcpServers.oauthClientSecret,
        managedConnectorId: mcpServers.managedConnectorId,
      })
      .from(mcpServers)
      .where(and(eq(mcpServers.id, serverId), eq(mcpServers.workspaceId, params.workspaceId)))
      .limit(1)

    const urlChanged = existingServer ? existingServer.url !== params.url : true

    /**
     * Server ids are a 32-bit hash of the URL, so a different destination can
     * collide with an existing row. Deployed workflows pin that id, so an
     * upsert must never repoint it at another host.
     */
    if (
      existingServer &&
      (!existingServer.url || !isSameMcpServerDestination(existingServer.url, params.url))
    ) {
      return {
        success: false,
        error: 'An MCP server with a conflicting id already exists in this workspace',
        errorCode: 'conflict',
      }
    }

    if (existingServer?.managedConnectorId) return MANAGED_SERVER_REFUSAL

    if (
      existingServer &&
      existingServer.deletedAt === null &&
      params.existingServerBehavior === 'reject'
    ) {
      return {
        success: false,
        error: 'An MCP server with this URL already exists in this workspace',
        errorCode: 'conflict',
      }
    }

    let resolvedAuthType: McpAuthType = params.authType ?? 'headers'
    if (!params.authType) {
      if (existingServer && !urlChanged) {
        resolvedAuthType = (existingServer.authType ?? 'headers') as McpAuthType
      } else if (params.url && !hasHeaders) {
        try {
          resolvedAuthType = await detectMcpAuthType(params.url, validatedIP)
        } catch (e) {
          logger.warn('Probe failed, defaulting to headers', { url: params.url, error: e })
          resolvedAuthType = 'headers'
        }
      }
    }
    /**
     * An OAuth client id only *implies* an auth type; it may not overrule one
     * the caller stated. Unconditional promotion turned an explicit
     * `authType: 'headers'` into `oauth`, so the caller's own header
     * configuration was never used to authenticate. The update path already
     * promotes only when `authType` is absent.
     */
    if (!params.authType && params.oauthClientId) resolvedAuthType = 'oauth'

    if (existingServer) {
      const savedSecret = savedSecretOutcome({
        urlChanged,
        authType: resolvedAuthType,
        params,
        current: existingServer,
      })
      if (savedSecret === 'reenter') return REENTER_CLIENT_SECRET_REFUSAL

      const credsChanged = await oauthCredsChanged({
        incomingClientId: oauthClientId,
        incomingClientIdProvided: params.oauthClientIdProvided ?? false,
        incomingClientSecret: params.oauthClientSecret,
        incomingClientSecretProvided: params.oauthClientSecretProvided ?? false,
        currentClientId: existingServer.oauthClientId,
        currentEncryptedClientSecret: existingServer.oauthClientSecret,
      })
      const isRevival = existingServer.deletedAt !== null
      // Turning OAuth off orphans its tokens; revoke and delete them, mirroring the update path.
      const oauthDisabled = existingServer.authType === 'oauth' && resolvedAuthType !== 'oauth'
      const shouldClearOauth = urlChanged || credsChanged || isRevival || oauthDisabled
      const destinationOrHeadersChanged =
        isRevival || urlChanged || !isEqual(existingServer.headers ?? {}, params.headers || {})
      /**
       * Everything a connection is established from. `name`, `description`,
       * `timeout`, `retries`, and `enabled` are deliberately absent: none of
       * them changes what the server answers to a discovery, so rewriting one
       * must not invalidate a status a real discovery earned.
       */
      const connectionInputsChanged =
        destinationOrHeadersChanged ||
        credsChanged ||
        existingServer.transport !== transport ||
        (existingServer.authType ?? 'headers') !== resolvedAuthType

      if (shouldClearOauth) await revokeMcpOauthTokens(serverId, params.workspaceId)

      const checkedUrl = existingServer.url
      if (!checkedUrl) throw new Error(`MCP server ${serverId} has no URL to re-register against`)
      let updatedFields: string[] = []
      const rewritten = await db.transaction(async (tx) => {
        const updateValues: Partial<typeof mcpServers.$inferInsert> = {
          name: params.name,
          description: params.description,
          transport,
          authType: resolvedAuthType,
          timeout,
          retries,
          enabled,
          updatedAt: new Date(),
          deletedAt: null,
        }
        if (destinationOrHeadersChanged) {
          if (!(await lockIfUnchanged(tx, serverId, existingServer))) return false
          updateValues.url = params.url
          updateValues.headers = params.headers || {}
          if (isRevival || changesConnection(existingServer, params)) {
            updateValues.configuredBy = params.configuredBy
          }
        }
        /**
         * A re-registration must never stamp `connected` itself: the former
         * `else` branch published a fresh `lastConnected` for any non-OAuth
         * re-registration without contacting the endpoint, and left `lastError`
         * alone, so `connected` could sit beside a stale error.
         * `mcpService.updateServerStatus` is the only writer entitled to claim a
         * connection, and it does so after a real discovery.
         *
         * Resetting is scoped to the inputs a connection is actually made from.
         * A re-registration also rewrites `name` and `description`, and clearing
         * the status for those strands an OAuth server: `isServerEligibleForDiscovery`
         * skips an OAuth row that is not `connected`, so the only writer that can
         * restore the status is gated on the status just cleared, and a rename
         * silently removes every tool the server publishes.
         */
        if (connectionInputsChanged) {
          updateValues.connectionStatus = 'disconnected'
          updateValues.lastConnected = null
          updateValues.lastError = null
        }
        if (params.oauthClientIdProvided) updateValues.oauthClientId = oauthClientId
        if (params.oauthClientSecretProvided) {
          updateValues.oauthClientSecret = oauthClientSecretEncrypted
        } else if (savedSecret === 'clear') {
          updateValues.oauthClientSecret = null
        }
        /**
         * Drizzle skips `undefined` in `.set()`, and this object assigns every
         * column unconditionally — `description` is present but undefined when
         * the registration omits it. Keys must therefore be filtered by value,
         * or the audit claims a column the write never touched. `null` stays:
         * clearing a value is a write.
         */
        updatedFields = Object.entries(updateValues)
          .filter(([key, value]) => key !== 'updatedAt' && value !== undefined)
          .map(([key]) => key)
        /**
         * Matching what was checked keeps a concurrent admin repoint from being written back, a
         * secret saved meanwhile from moving to the new URL, and a server a Credential Group took
         * over from being rewritten.
         */
        const [updated] = await tx
          .update(mcpServers)
          .set(updateValues)
          .where(
            and(
              eq(mcpServers.id, serverId),
              eq(mcpServers.url, checkedUrl),
              isNull(mcpServers.managedConnectorId),
              savedSecret === 'absent' ? isNull(mcpServers.oauthClientSecret) : undefined
            )
          )
          .returning({ id: mcpServers.id })
        if (!updated) return false
        if (shouldClearOauth) {
          await tx.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, serverId))
        }
        return true
      })
      if (!rewritten) {
        return {
          success: false,
          error: 'The MCP server changed while saving; reload and try again',
          errorCode: 'conflict',
        }
      }

      const [server] = await db
        .select()
        .from(mcpServers)
        .where(and(eq(mcpServers.id, serverId), eq(mcpServers.workspaceId, params.workspaceId)))
        .limit(1)
      if (!server) throw new Error(`MCP server ${serverId} missing after a successful update`)
      return {
        success: true,
        serverId,
        server,
        updated: true,
        revived: isRevival,
        updatedFields,
        authType: resolvedAuthType,
      }
    }

    await db.insert(mcpServers).values({
      id: serverId,
      workspaceId: params.workspaceId,
      createdBy: params.userId,
      configuredBy: params.configuredBy,
      name: params.name,
      description: params.description,
      transport,
      url: params.url,
      authType: resolvedAuthType,
      oauthClientId,
      oauthClientSecret: oauthClientSecretEncrypted,
      headers: params.headers || {},
      timeout,
      retries,
      enabled,
      /**
       * Registration stores a configuration; it does not open a connection. The
       * only network touch on this path is `detectMcpAuthType`, an OAuth
       * discovery probe whose failure is swallowed, so a URL serving static HTML
       * — or nothing at all — reached this insert and was written as
       * `connected` with `lastConnected` set to now. Both columns are contracted
       * as the result of, and the time of, a real connection attempt, and
       * `tool-validation.ts` gates tool availability on the first of them, so an
       * unverified server read as healthy. The honest initial state is the
       * column default; `mcpService.updateServerStatus` moves it once a
       * discovery actually runs, which `isServerEligibleForDiscovery` allows for
       * a non-OAuth server immediately.
       */
      connectionStatus: 'disconnected',
      lastConnected: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const [server] = await db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.id, serverId), eq(mcpServers.workspaceId, params.workspaceId)))
      .limit(1)
    if (!server) throw new Error(`MCP server ${serverId} missing after a successful insert`)
    return { success: true, serverId, server, updated: false, authType: resolvedAuthType }
  } catch (error) {
    logger.error('Failed to create MCP server', { error })
    throw error
  }
}

/**
 * Whose references a connection test would resolve. Testing what a stored server already says keeps
 * its author, so opening someone else's server and testing it cannot send them the tester's
 * secrets. Anything else is the tester's own choice; null when no person is testing.
 *
 * Reads every server on purpose: past a limit, a matching server would count as the tester's own.
 */
export async function findMcpConfigAuthor(params: {
  workspaceId: string
  url: string | undefined
  headers: Record<string, string> | undefined
  personUserId: string | null
}): Promise<string | null> {
  const servers = await db
    .select({
      url: mcpServers.url,
      headers: mcpServers.headers,
      configuredBy: mcpServers.configuredBy,
    })
    .from(mcpServers)
    .where(and(eq(mcpServers.workspaceId, params.workspaceId), isNull(mcpServers.deletedAt)))
  const authors = servers
    .filter((server) => !changesConnection(server, params))
    .map((server) => server.configuredBy)
  return authors.length === 0 || authors.includes(params.personUserId)
    ? params.personUserId
    : authors[0]
}

export async function updateMcpServer(
  params: Omit<PerformUpdateMcpServerParams, keyof ActorMetadata>
): Promise<PerformMcpServerResult> {
  if (params.url) {
    const validation = await validateMcpServerUrl(params.url)
    if (!validation.ok) return validation.result
  }

  const oauthClientSecretEncrypted =
    params.oauthClientSecretProvided && params.oauthClientSecret
      ? (await encryptSecret(params.oauthClientSecret)).encrypted
      : null

  const updateData: Partial<typeof mcpServers.$inferInsert> = { updatedAt: new Date() }
  if (params.name !== undefined) updateData.name = params.name
  if (params.description !== undefined) updateData.description = params.description
  if (params.transport !== undefined) updateData.transport = params.transport
  if (params.timeout !== undefined) updateData.timeout = params.timeout
  if (params.retries !== undefined) updateData.retries = params.retries
  if (params.enabled !== undefined) updateData.enabled = params.enabled
  if (params.authType !== undefined) updateData.authType = params.authType
  if (params.oauthClientIdProvided) updateData.oauthClientId = params.oauthClientId || null
  if (params.oauthClientSecretProvided) {
    updateData.oauthClientSecret = oauthClientSecretEncrypted
  }

  try {
    const [currentServer] = await db
      .select({
        url: mcpServers.url,
        authType: mcpServers.authType,
        headers: mcpServers.headers,
        oauthClientId: mcpServers.oauthClientId,
        oauthClientSecret: mcpServers.oauthClientSecret,
        managedConnectorId: mcpServers.managedConnectorId,
      })
      .from(mcpServers)
      .where(
        and(
          eq(mcpServers.id, params.serverId),
          eq(mcpServers.workspaceId, params.workspaceId),
          isNull(mcpServers.deletedAt)
        )
      )
      .limit(1)

    if (!currentServer) return { success: false, error: 'Server not found', errorCode: 'not_found' }
    if (currentServer.managedConnectorId) return MANAGED_SERVER_REFUSAL

    const guardedUrl = params.allowDestinationChange ? undefined : params.url
    if (
      guardedUrl !== undefined &&
      (!currentServer.url || !isSameMcpServerDestination(currentServer.url, guardedUrl))
    ) {
      return {
        success: false,
        error: 'Only workspace admins can point an MCP server at a different URL',
        errorCode: 'forbidden',
      }
    }

    if (
      params.oauthClientId &&
      currentServer.authType !== 'oauth' &&
      updateData.authType === undefined
    ) {
      updateData.authType = 'oauth'
    }

    const urlChanged = params.url !== undefined && currentServer.url !== params.url
    const headersChanged =
      params.headers !== undefined && !isEqual(currentServer.headers ?? {}, params.headers)
    if (urlChanged) updateData.url = params.url
    if (headersChanged) updateData.headers = params.headers
    if (
      changesConnection(currentServer, {
        url: params.url ?? currentServer.url,
        headers: params.headers ?? currentServer.headers,
      })
    ) {
      updateData.configuredBy = params.configuredBy
    }
    const resolvedAuthType = (updateData.authType ?? currentServer.authType) as McpAuthType
    const savedSecret = savedSecretOutcome({
      urlChanged,
      authType: resolvedAuthType,
      params,
      current: currentServer,
    })
    if (savedSecret === 'reenter') return REENTER_CLIENT_SECRET_REFUSAL
    if (savedSecret === 'clear') updateData.oauthClientSecret = null
    const credsChanged = await oauthCredsChanged({
      incomingClientId: params.oauthClientId,
      incomingClientIdProvided: params.oauthClientIdProvided ?? false,
      incomingClientSecret: params.oauthClientSecret,
      incomingClientSecretProvided: params.oauthClientSecretProvided ?? false,
      currentClientId: currentServer.oauthClientId,
      currentEncryptedClientSecret: currentServer.oauthClientSecret,
    })
    const authTypeChanged = resolvedAuthType !== currentServer.authType
    // Turning OAuth off must revoke and delete its now-orphaned tokens, not just reset the connection.
    const oauthDisabled = currentServer.authType === 'oauth' && resolvedAuthType !== 'oauth'
    const shouldClearOauth = urlChanged || credsChanged || oauthDisabled
    /**
     * On a `headers` server the headers *are* the credential, so rotating them
     * invalidates the connection exactly as an OAuth credential change does —
     * and the registration path already counts headers as a connection input.
     * The reset is scoped to that auth type: under `oauth` (or `none`) the
     * headers authenticate nothing, and clearing an OAuth server's status
     * strands it, since discovery only reruns for an OAuth row that is
     * `connected`. Header revocation never revokes the OAuth grant, so this
     * stays out of `shouldClearOauth`.
     */
    const headersInvalidateAuth = resolvedAuthType === 'headers' && headersChanged
    // An auth-type flip (either direction) or OAuth creds/URL change invalidates the connection: reset and clear stale state.
    if (
      authTypeChanged ||
      headersInvalidateAuth ||
      (shouldClearOauth && resolvedAuthType === 'oauth')
    ) {
      updateData.connectionStatus = 'disconnected'
      updateData.lastConnected = null
      updateData.lastError = null
    }

    if (shouldClearOauth) await revokeMcpOauthTokens(params.serverId, params.workspaceId)

    /** A new URL or secret is accepted only for the URL the checks above read. */
    const pinsUrl = params.url !== undefined || params.oauthClientSecretProvided
    const server = await db.transaction(async (tx) => {
      if (
        (urlChanged || headersChanged) &&
        !(await lockIfUnchanged(tx, params.serverId, currentServer))
      ) {
        return null
      }
      const [updated] = await tx
        .update(mcpServers)
        .set(updateData)
        .where(
          and(
            eq(mcpServers.id, params.serverId),
            eq(mcpServers.workspaceId, params.workspaceId),
            isNull(mcpServers.deletedAt),
            isNull(mcpServers.managedConnectorId),
            !pinsUrl
              ? undefined
              : currentServer.url === null
                ? isNull(mcpServers.url)
                : eq(mcpServers.url, currentServer.url),
            savedSecret === 'absent' ? isNull(mcpServers.oauthClientSecret) : undefined
          )
        )
        .returning()

      if (!updated) return null

      if (shouldClearOauth) {
        await tx.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, params.serverId))
      }
      return updated
    })

    if (!server) {
      return pinsUrl || headersChanged
        ? {
            success: false,
            error: 'The MCP server changed while saving; reload and try again',
            errorCode: 'conflict',
          }
        : { success: false, error: 'Server not found', errorCode: 'not_found' }
    }

    const shouldClearCache =
      urlChanged ||
      credsChanged ||
      params.transport !== undefined ||
      authTypeChanged ||
      params.enabled !== undefined ||
      params.headers !== undefined ||
      params.timeout !== undefined ||
      params.retries !== undefined

    return {
      success: true,
      server,
      configurationChanged: shouldClearCache,
      updatedFields: auditUpdatedFields(updateData),
    }
  } catch (error) {
    logger.error('Failed to update MCP server', { error })
    throw error
  }
}

export async function deleteMcpServer(
  params: Omit<PerformDeleteMcpServerParams, keyof ActorMetadata | 'source'>
): Promise<PerformMcpServerResult> {
  try {
    const [existing] = await db
      .select({ managedConnectorId: mcpServers.managedConnectorId })
      .from(mcpServers)
      .where(
        and(eq(mcpServers.id, params.serverId), eq(mcpServers.workspaceId, params.workspaceId))
      )
      .limit(1)
    if (!existing) return { success: false, error: 'Server not found', errorCode: 'not_found' }
    if (existing.managedConnectorId) return MANAGED_SERVER_REFUSAL

    await revokeMcpOauthTokens(params.serverId, params.workspaceId)
    const deleted = await db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(mcpServers)
        .where(
          and(eq(mcpServers.id, params.serverId), eq(mcpServers.workspaceId, params.workspaceId))
        )
        .limit(1)
        .for('update')
      if (!target) return null
      if (target.managedConnectorId) return 'managed'

      const retired = await tx
        .delete(credential)
        .where(
          and(
            eq(credential.workspaceId, params.workspaceId),
            eq(credential.type, 'managed_mcp'),
            eq(credential.mcpServerId, params.serverId)
          )
        )
        .returning({ id: credential.id })
      const [server] = await tx
        .delete(mcpServers)
        .where(
          and(eq(mcpServers.id, params.serverId), eq(mcpServers.workspaceId, params.workspaceId))
        )
        .returning()
      if (!server) throw new Error('MCP server disappeared during deletion')
      return { server, retiredManagedConnectionIds: retired.map((row) => row.id) }
    })

    if (!deleted) return { success: false, error: 'Server not found', errorCode: 'not_found' }
    if (deleted === 'managed') return MANAGED_SERVER_REFUSAL

    return { success: true, ...deleted }
  } catch (error) {
    logger.error('Failed to delete MCP server', { error })
    throw error
  }
}

function legacySource(source: string | undefined): 'settings' | 'tool_input' | undefined {
  return source === 'settings' || source === 'tool_input' ? source : undefined
}

/** Preserves the legacy internal registration result, analytics, audit, and effects contract. */
export async function performCreateMcpServer(
  params: PerformCreateMcpServerParams
): Promise<PerformMcpServerResult> {
  try {
    const result = await createMcpServer(params)
    if (!result.success) return result
    if (!result.server) throw new Error('Successful MCP registration is missing its server')

    await applyMcpServerMutationEffects({
      action: 'create',
      workspaceId: params.workspaceId,
      result,
    })
    const source = legacySource(params.source)
    if (!result.updated) {
      captureServerEvent(
        params.userId,
        'mcp_server_connected',
        {
          workspace_id: params.workspaceId,
          server_name: result.server.name,
          transport: result.server.transport,
          source,
        },
        {
          groups: { workspace: params.workspaceId },
          setOnce: { first_mcp_connected_at: new Date().toISOString() },
        }
      )
    }

    /**
     * Registering a URL that already exists rewrites the live row — headers, the
     * URL's query string, transport, enabled — so it is an update, not an
     * addition. Reviving a soft-deleted row is still an addition. Auditing only
     * the insert left both cases with no trace at all.
     */
    const isRewrite = result.updated === true && !result.revived
    recordAudit({
      workspaceId: params.workspaceId,
      actorId: params.userId,
      actorName: params.actorName ?? undefined,
      actorEmail: params.actorEmail ?? undefined,
      action: isRewrite ? AuditAction.MCP_SERVER_UPDATED : AuditAction.MCP_SERVER_ADDED,
      resourceType: AuditResourceType.MCP_SERVER,
      resourceId: result.server.id,
      resourceName: result.server.name,
      description: `${isRewrite ? 'Updated' : 'Added'} MCP server "${result.server.name}"`,
      metadata: {
        serverName: result.server.name,
        transport: result.server.transport,
        url: result.server.url ? sanitizeUrlForLog(result.server.url) : null,
        timeout: result.server.timeout,
        retries: result.server.retries,
        source,
        ...(isRewrite ? { updatedFields: result.updatedFields ?? [] } : {}),
      },
      request: params.request,
    })
    return result
  } catch (error) {
    logger.error('Failed to register MCP server', { error })
    return { success: false, error: 'Failed to register MCP server', errorCode: 'internal' }
  }
}

/** Preserves the legacy internal update result, audit, and effects contract. */
export async function performUpdateMcpServer(
  params: PerformUpdateMcpServerParams
): Promise<PerformMcpServerResult> {
  try {
    const result = await updateMcpServer(params)
    if (!result.success || !result.server) return result

    recordAudit({
      workspaceId: params.workspaceId,
      actorId: params.userId,
      actorName: params.actorName ?? undefined,
      actorEmail: params.actorEmail ?? undefined,
      action: AuditAction.MCP_SERVER_UPDATED,
      resourceType: AuditResourceType.MCP_SERVER,
      resourceId: result.server.id,
      resourceName: result.server.name,
      description: `Updated MCP server "${result.server.name}"`,
      metadata: {
        serverName: result.server.name,
        transport: result.server.transport,
        url: result.server.url ? sanitizeUrlForLog(result.server.url) : null,
        updatedFields: result.updatedFields ?? [],
      },
      request: params.request,
    })
    await applyMcpServerMutationEffects({
      action: 'update',
      workspaceId: params.workspaceId,
      result,
    })
    return result
  } catch (error) {
    logger.error('Failed to update MCP server', { error })
    return { success: false, error: 'Failed to update MCP server', errorCode: 'internal' }
  }
}

/** Preserves the legacy internal delete result, analytics, audit, and effects contract. */
export async function performDeleteMcpServer(
  params: PerformDeleteMcpServerParams
): Promise<PerformMcpServerResult> {
  try {
    const result = await deleteMcpServer(params)
    if (!result.success || !result.server) return result

    const source = legacySource(params.source)
    captureServerEvent(
      params.userId,
      'mcp_server_disconnected',
      {
        workspace_id: params.workspaceId,
        server_name: result.server.name,
        source,
      },
      { groups: { workspace: params.workspaceId } }
    )
    recordAudit({
      workspaceId: params.workspaceId,
      actorId: params.userId,
      actorName: params.actorName ?? undefined,
      actorEmail: params.actorEmail ?? undefined,
      action: AuditAction.MCP_SERVER_REMOVED,
      resourceType: AuditResourceType.MCP_SERVER,
      resourceId: result.server.id,
      resourceName: result.server.name,
      description: `Removed MCP server "${result.server.name}"`,
      metadata: {
        serverName: result.server.name,
        transport: result.server.transport,
        url: result.server.url ? sanitizeUrlForLog(result.server.url) : null,
        source,
      },
      request: params.request,
    })
    await applyMcpServerMutationEffects({
      action: 'delete',
      workspaceId: params.workspaceId,
      result,
    })
    return result
  } catch (error) {
    logger.error('Failed to delete MCP server', { error })
    return { success: false, error: 'Failed to delete MCP server', errorCode: 'internal' }
  }
}

/** Applies shared cache, connection, and domain-telemetry effects after semantic audit. */
export async function applyMcpServerMutationEffects(params: {
  action: McpServerMutationAction
  workspaceId: string
  result: PerformMcpServerResult
}): Promise<void> {
  const { action, workspaceId, result } = params
  if (!result.serverId && !result.server?.id) {
    throw new Error(`MCP ${action} result is missing its server ID`)
  }
  const serverId = result.serverId ?? result.server!.id

  if (action === 'update' && !result.configurationChanged) return
  await mcpService.clearCache(workspaceId)
  if (action !== 'create' || result.updated) {
    await mcpService.closeServerConnections(serverId, workspaceId)
  }
  await Promise.all(
    (result.retiredManagedConnectionIds ?? []).map((connectionId) =>
      mcpService.evictServerConnections(connectionId, 'managed connection retired')
    )
  )

  if (action === 'create' && result.updated === false && result.server) {
    const { PlatformEvents } = await import('@/lib/core/telemetry')
    PlatformEvents.mcpServerAdded({
      serverId,
      serverName: result.server.name,
      transport: result.server.transport,
      workspaceId,
    })
  }
}

/**
 * Stores an agent block's draft fields after a server refresh rewrote its MCP tool schemas, with
 * the agent's secret fields sealed as every draft writer seals them.
 */
export async function writeAgentBlockToolSchemas(
  blockId: string,
  subBlocks: Record<string, unknown>
): Promise<void> {
  await db
    .update(workflowBlocks)
    .set({ subBlocks: sealBlockSubBlocks('agent', subBlocks), updatedAt: new Date() })
    .where(eq(workflowBlocks.id, blockId))
}
