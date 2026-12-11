import { db } from '@sim/db'
import {
  account,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServers,
  user,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
import { getEmailSubject, renderConnectionNeedsReconnectEmail } from '@/components/emails'
import { OutboxPermanentError } from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { buildCredentialGroupConnectUrl } from '@/lib/credential-groups/connect-url'
import {
  CONNECTION_RECONNECT_NOTICE_EVENT,
  type ConnectionReconnectNoticePayload,
} from '@/lib/credentials/reconnect-notice-event'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getServiceConfigByProviderId } from '@/lib/oauth/utils'

const logger = createLogger('ConnectionReconnectNotices')

interface ReconnectNotice {
  /** Credential id for managed notices, account id for personal ones. */
  id: string
  ownerId: string
  providerName: string
  connectionName?: string
  reconnectLink: string
}

/** A managed connection that is broken and not announced since it was last granted. */
const managedNoticeOwed = and(
  inArray(credential.type, ['managed_oauth', 'managed_mcp']),
  eq(credential.managedOauthStatus, 'needs_reauth'),
  isNull(credential.revokedAt),
  or(
    isNull(credential.reauthNotifiedAt),
    and(isNotNull(credential.grantedAt), lt(credential.reauthNotifiedAt, credential.grantedAt))
  )
)

/**
 * Claims the managed connections owed a notice that their owner can reconnect, with where to do
 * it: an OAuth grant's connect page, or an organization MCP connection's Integrations page. One
 * broken by its option's removal, its MCP server being turned off, or its group being disabled has
 * nothing to reconnect, so it stays unclaimed. A reconnect moves `granted_at` past the marker,
 * so the next break is announced again.
 */
async function claimManagedNotices(credentialIds: string[]): Promise<ReconnectNotice[]> {
  const candidates = await db
    .select({
      id: credential.id,
      ownerId: credentialGroupEnrollment.userId,
      providerId: credential.providerId,
      displayName: credential.displayName,
      optionId: credential.credentialGroupOptionId,
      publicId: credentialGroup.publicId,
      options: credentialGroup.options,
      mcpServerName: mcpServers.name,
      mcpOrganizationId: mcpServers.organizationId,
      mcpServerLive: sql<boolean>`${mcpServers.enabled} AND ${mcpServers.deletedAt} IS NULL`,
    })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .leftJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .where(
      and(
        inArray(credential.id, credentialIds),
        managedNoticeOwed,
        eq(credentialGroup.status, 'active')
      )
    )
  const baseUrl = getBaseUrl()
  const reconnectable = candidates.flatMap((row): ReconnectNotice[] => {
    if (!row.ownerId) return []
    if (row.mcpServerName) {
      if (!row.mcpOrganizationId || !row.mcpServerLive) return []
      return [
        {
          id: row.id,
          ownerId: row.ownerId,
          providerName: row.mcpServerName,
          connectionName: row.displayName,
          reconnectLink: `${baseUrl}${organizationRoutes(row.mcpOrganizationId).integrations}`,
        },
      ]
    }
    const option = row.options.find((candidate) => candidate.id === row.optionId)
    if (!row.providerId || option?.status !== 'active') return []
    return [
      {
        id: row.id,
        ownerId: row.ownerId,
        providerName: option.label,
        connectionName: row.displayName,
        reconnectLink: buildCredentialGroupConnectUrl({
          publicId: row.publicId,
          provider: row.providerId,
        }),
      },
    ]
  })
  if (reconnectable.length === 0) return []

  const claimed = await db
    .update(credential)
    .set({ reauthNotifiedAt: new Date() })
    .where(
      and(
        inArray(
          credential.id,
          reconnectable.map((notice) => notice.id)
        ),
        managedNoticeOwed
      )
    )
    .returning({ id: credential.id })
  const claimedIds = new Set(claimed.map((row) => row.id))
  return reconnectable.filter((notice) => claimedIds.has(notice.id))
}

/**
 * Claims the personal accounts whose current revocation was not announced yet. The marker holds
 * the revoked token's fingerprint, so re-probing the same revocation never queues or emails again.
 * Every revoked account is marked, but only one behind a saved credential is emailed: a sign-in
 * identity nobody connected to a tool has nothing to reconnect.
 */
async function claimAccountNotices(accountIds: string[]): Promise<ReconnectNotice[]> {
  const claimed = await db
    .update(account)
    .set({ refreshRevokedNotifiedHash: sql`${account.refreshRevokedTokenHash}` })
    .where(
      and(
        inArray(account.id, accountIds),
        isNotNull(account.refreshRevokedTokenHash),
        sql`${account.refreshRevokedNotifiedHash} IS DISTINCT FROM ${account.refreshRevokedTokenHash}`
      )
    )
    .returning({ id: account.id, ownerId: account.userId, providerId: account.providerId })
  if (claimed.length === 0) return []

  const credentials = await db
    .selectDistinctOn([credential.accountId], {
      id: credential.id,
      accountId: credential.accountId,
      displayName: credential.displayName,
      workspaceId: credential.workspaceId,
      organizationId: credential.organizationId,
    })
    .from(credential)
    .where(
      and(
        inArray(
          credential.accountId,
          claimed.map((row) => row.id)
        ),
        eq(credential.type, 'oauth')
      )
    )
    .orderBy(credential.accountId, desc(credential.updatedAt))
  const credentialByAccount = new Map(credentials.map((row) => [row.accountId, row]))

  const baseUrl = getBaseUrl()
  return claimed.flatMap((row): ReconnectNotice[] => {
    const saved = credentialByAccount.get(row.id)
    const path = saved?.workspaceId
      ? `/workspace/${saved.workspaceId}/integrations/connected/${encodeURIComponent(saved.id)}`
      : saved?.organizationId
        ? organizationRoutes(saved.organizationId).integrations
        : null
    if (!saved || !path) return []
    return [
      {
        id: row.id,
        ownerId: row.ownerId,
        providerName: getServiceConfigByProviderId(row.providerId)?.name ?? row.providerId,
        connectionName: saved.displayName,
        reconnectLink: `${baseUrl}${path}`,
      },
    ]
  })
}

/** Gives back the claims whose email failed, so the outbox retry sends them. */
async function releaseClaims(kind: ConnectionReconnectNoticePayload['kind'], ids: string[]) {
  if (ids.length === 0) return
  if (kind === 'managed') {
    await db.update(credential).set({ reauthNotifiedAt: null }).where(inArray(credential.id, ids))
    return
  }
  await db
    .update(account)
    .set({ refreshRevokedNotifiedHash: null })
    .where(
      and(
        inArray(account.id, ids),
        eq(account.refreshRevokedNotifiedHash, account.refreshRevokedTokenHash)
      )
    )
}

function parsePayload(payload: unknown): ConnectionReconnectNoticePayload {
  if (
    !isRecordLike(payload) ||
    (payload.kind !== 'managed' && payload.kind !== 'account') ||
    !Array.isArray(payload.ids) ||
    !payload.ids.every((id) => typeof id === 'string')
  )
    throw new OutboxPermanentError('Invalid reconnect notice payload')
  return { kind: payload.kind, ids: payload.ids }
}

/**
 * Emails each owner once per break. A claim is taken before sending, so concurrent events for the
 * same connection send one email; a failed send gives its claim back and fails the event, so the
 * outbox retry sends only what is still owed.
 */
async function sendConnectionReconnectNotices(rawPayload: unknown): Promise<void> {
  const payload = parsePayload(rawPayload)
  const notices =
    payload.kind === 'managed'
      ? await claimManagedNotices(payload.ids)
      : await claimAccountNotices(payload.ids)
  if (notices.length === 0) return

  const owners = await db
    .select({ id: user.id, email: user.email, name: user.name })
    .from(user)
    .where(
      inArray(
        user.id,
        notices.map((notice) => notice.ownerId)
      )
    )
  const ownerById = new Map(owners.map((owner) => [owner.id, owner]))
  const subject = getEmailSubject('connection-needs-reconnect')

  const failedIds: string[] = []
  for (const notice of notices) {
    const owner = ownerById.get(notice.ownerId)
    if (!owner) continue
    try {
      const html = await renderConnectionNeedsReconnectEmail({
        recipientName: owner.name || undefined,
        providerName: notice.providerName,
        connectionName:
          notice.connectionName && notice.connectionName !== notice.providerName
            ? notice.connectionName
            : undefined,
        reconnectLink: notice.reconnectLink,
      })
      const result = await sendEmail({ to: owner.email, subject, html, emailType: 'notifications' })
      if (result.success) continue
      logger.error('Reconnect email was not sent', { kind: payload.kind, message: result.message })
    } catch (error) {
      logger.error('Failed to send reconnect email', error, { kind: payload.kind })
    }
    failedIds.push(notice.id)
  }
  await releaseClaims(payload.kind, failedIds)

  logger.info('Sent reconnect emails', {
    kind: payload.kind,
    sent: notices.length - failedIds.length,
    failed: failedIds.length,
  })
  if (failedIds.length > 0) throw new Error(`${failedIds.length} reconnect emails were not sent`)
}

export const connectionReconnectNoticeOutboxHandlers = {
  [CONNECTION_RECONNECT_NOTICE_EVENT]: sendConnectionReconnectNotices,
} as const
