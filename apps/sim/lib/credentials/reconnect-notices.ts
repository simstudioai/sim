import { db } from '@sim/db'
import {
  account,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  credentialMember,
  mcpServers,
  member,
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
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('ConnectionReconnectNotices')

interface ReconnectNotice {
  /** Credential id for managed notices, account id for personal ones. */
  id: string
  /** The marker value this run wrote, so a release gives back only its own claim. */
  claim: Date | string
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

/** Where a managed connection's owner reconnects it, or `null` when they cannot. */
async function managedReconnectLink(
  row: {
    ownerId: string | null
    providerId: string | null
    optionId: string | null
    organizationId: string | null
    workspaceId: string | null
    publicId: string
    options: { id: string; label: string; status: 'active' | 'disabled' }[]
    mcpServerName: string | null
    mcpServerLive: boolean | null
    ownerMembership: string | null
  },
  baseUrl: string
): Promise<{ url: string; providerName: string } | null> {
  if (!row.ownerId) return null
  if (row.organizationId) {
    if (!row.ownerMembership) return null
    const url = `${baseUrl}${organizationRoutes(row.organizationId).integrations}`
    if (row.mcpServerName)
      return row.mcpServerLive ? { url, providerName: row.mcpServerName } : null
    const option = row.options.find((candidate) => candidate.id === row.optionId)
    return option?.status === 'active' ? { url, providerName: option.label } : null
  }
  if (!row.workspaceId || row.mcpServerName || !row.providerId) return null
  const option = row.options.find((candidate) => candidate.id === row.optionId)
  if (option?.status !== 'active') return null
  if (!(await checkWorkspaceAccess(row.workspaceId, row.ownerId)).hasAccess) return null
  return {
    url: buildCredentialGroupConnectUrl({ publicId: row.publicId, provider: row.providerId }),
    providerName: option.label,
  }
}

/**
 * Claims the managed connections owed a notice whose owner can still reach them, with where to
 * reconnect: an organization's grant goes to its Integrations page, which marks the broken account
 * and offers its Reconnect; a workspace-owned group's grant goes to the group's connect page. An
 * owner no longer in the organization (or with no access to the workspace) is not emailed: leaving
 * keeps the enrollment, and nothing tells a removed member from an invited outsider. An MCP
 * connection reconnects only from Integrations, so a workspace-owned one is not announced. One
 * broken by its option's removal, its MCP server being turned off, or its group being disabled has
 * nothing to reconnect, so it stays unclaimed. A reconnect moves `granted_at` past the marker, so
 * the next break is announced again.
 */
async function claimManagedNotices(credentialIds: string[]): Promise<ReconnectNotice[]> {
  const candidates = await db
    .select({
      id: credential.id,
      ownerId: credentialGroupEnrollment.userId,
      providerId: credential.providerId,
      displayName: credential.displayName,
      optionId: credential.credentialGroupOptionId,
      organizationId: credentialGroup.organizationId,
      workspaceId: credentialGroup.workspaceId,
      publicId: credentialGroup.publicId,
      options: credentialGroup.options,
      mcpServerName: mcpServers.name,
      mcpServerLive: sql<boolean>`${mcpServers.enabled} AND ${mcpServers.deletedAt} IS NULL`,
      ownerMembership: member.id,
    })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .leftJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .leftJoin(
      member,
      and(
        eq(member.organizationId, credentialGroup.organizationId),
        eq(member.userId, credentialGroupEnrollment.userId)
      )
    )
    .where(
      and(
        inArray(credential.id, credentialIds),
        managedNoticeOwed,
        eq(credentialGroup.status, 'active')
      )
    )
  const claimedAt = new Date()
  const baseUrl = getBaseUrl()
  const reconnectable: ReconnectNotice[] = []
  for (const row of candidates) {
    const reconnectLink = await managedReconnectLink(row, baseUrl)
    if (!row.ownerId || !reconnectLink) continue
    reconnectable.push({
      id: row.id,
      claim: claimedAt,
      ownerId: row.ownerId,
      providerName: reconnectLink.providerName,
      connectionName: row.displayName,
      reconnectLink: reconnectLink.url,
    })
  }
  if (reconnectable.length === 0) return []

  const claimed = await db
    .update(credential)
    .set({ reauthNotifiedAt: claimedAt })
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
 * The newest of an account's saved workspace credentials its owner can still reconnect, with its
 * page: one in a workspace they administer, or one they hold an active admin membership on (the
 * detail page offers Reconnect only to a credential admin). A credential in a workspace they left,
 * or one they were removed from, is skipped. An organization connection is managed by its admins in
 * organization settings, not from the member pages, so it is never linked.
 */
async function firstReconnectableCredentialPath(
  saved: { id: string; displayName: string; workspaceId: string | null }[],
  ownerId: string
): Promise<{ path: string; displayName: string } | null> {
  for (const candidate of saved) {
    if (!candidate.workspaceId) continue
    const access = await checkWorkspaceAccess(candidate.workspaceId, ownerId)
    if (!access.hasAccess) continue
    if (!access.canAdmin) {
      const [membership] = await db
        .select({ id: credentialMember.id })
        .from(credentialMember)
        .where(
          and(
            eq(credentialMember.credentialId, candidate.id),
            eq(credentialMember.userId, ownerId),
            eq(credentialMember.status, 'active'),
            eq(credentialMember.role, 'admin')
          )
        )
        .limit(1)
      if (!membership) continue
    }
    return {
      path: `/workspace/${candidate.workspaceId}/integrations/connected/${encodeURIComponent(candidate.id)}`,
      displayName: candidate.displayName,
    }
  }
  return null
}

/**
 * Claims the personal accounts whose current revocation was not announced yet. The marker holds
 * the revoked token's fingerprint, so re-probing the same revocation never queues or emails again.
 * Every revoked account is marked, but only one behind a saved credential its owner can still
 * reconnect is emailed: a sign-in identity nobody connected to a tool has nothing to reconnect.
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
    .returning({
      id: account.id,
      ownerId: account.userId,
      providerId: account.providerId,
      claim: account.refreshRevokedNotifiedHash,
    })
  if (claimed.length === 0) return []
  try {
    const credentials = await db
      .select({
        id: credential.id,
        accountId: credential.accountId,
        displayName: credential.displayName,
        workspaceId: credential.workspaceId,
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
      .orderBy(desc(credential.updatedAt))

    const baseUrl = getBaseUrl()
    const notices: ReconnectNotice[] = []
    for (const row of claimed) {
      if (!row.claim) continue
      const saved = credentials.filter((candidate) => candidate.accountId === row.id)
      const reachable = await firstReconnectableCredentialPath(saved, row.ownerId)
      if (!reachable) continue
      notices.push({
        id: row.id,
        claim: row.claim,
        ownerId: row.ownerId,
        providerName: getServiceConfigByProviderId(row.providerId)?.name ?? row.providerId,
        connectionName: reachable.displayName,
        reconnectLink: `${baseUrl}${reachable.path}`,
      })
    }
    return notices
  } catch (error) {
    await releaseClaims(
      'account',
      claimed.flatMap((row) => (row.claim ? [{ id: row.id, claim: row.claim }] : []))
    )
    throw error
  }
}

/**
 * Gives back claims whose email was not sent, so the outbox retry sends them. Each release matches
 * the marker its own run wrote, so it never clears a newer break's notice.
 */
async function releaseClaims(
  kind: ConnectionReconnectNoticePayload['kind'],
  claims: Pick<ReconnectNotice, 'id' | 'claim'>[]
): Promise<void> {
  for (const { id, claim } of claims) {
    if (kind === 'managed' && claim instanceof Date) {
      await db
        .update(credential)
        .set({ reauthNotifiedAt: null })
        .where(and(eq(credential.id, id), eq(credential.reauthNotifiedAt, claim)))
    } else if (kind === 'account' && typeof claim === 'string') {
      await db
        .update(account)
        .set({ refreshRevokedNotifiedHash: null })
        .where(and(eq(account.id, id), eq(account.refreshRevokedNotifiedHash, claim)))
    }
  }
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
 * same connection send one email. Every claim not followed by a sent email is given back and the
 * event fails, so the outbox retry sends only what is still owed.
 */
async function sendConnectionReconnectNotices(rawPayload: unknown): Promise<void> {
  const payload = parsePayload(rawPayload)
  const notices =
    payload.kind === 'managed'
      ? await claimManagedNotices(payload.ids)
      : await claimAccountNotices(payload.ids)
  if (notices.length === 0) return

  const unsent = new Map(notices.map((notice) => [notice.id, notice]))
  try {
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

    for (const notice of notices) {
      const owner = ownerById.get(notice.ownerId)
      if (!owner) {
        unsent.delete(notice.id)
        continue
      }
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
        const result = await sendEmail({
          to: owner.email,
          subject,
          html,
          emailType: 'notifications',
        })
        if (result.success) {
          unsent.delete(notice.id)
          continue
        }
        logger.error('Reconnect email was not sent', {
          kind: payload.kind,
          message: result.message,
        })
      } catch (error) {
        logger.error('Failed to send reconnect email', error, { kind: payload.kind })
      }
    }
  } finally {
    await releaseClaims(payload.kind, [...unsent.values()])
  }

  logger.info('Sent reconnect emails', {
    kind: payload.kind,
    sent: notices.length - unsent.size,
    failed: unsent.size,
  })
  if (unsent.size > 0) throw new Error(`${unsent.size} reconnect emails were not sent`)
}

/** The outbox handler that sends {@link CONNECTION_RECONNECT_NOTICE_EVENT}. */
export const connectionReconnectNoticeOutboxHandlers = {
  [CONNECTION_RECONNECT_NOTICE_EVENT]: sendConnectionReconnectNotices,
} as const
