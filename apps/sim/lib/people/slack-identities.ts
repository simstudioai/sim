import { db } from '@sim/db'
import {
  peopleSlackIdentity as identity,
  slackSearchInstallation as installation,
  peopleSlackSync as refresh,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { chunkArray, sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { backoffWithJitter } from '@sim/utils/retry'
import { and, desc, eq, notInArray, sql } from 'drizzle-orm'
import { listSlackSearchMembers, type SlackSearchMember } from '@/lib/internal/slack/search-client'
import { loadSlackSearchCredential } from '@/lib/knowledge/application/slack-search/repository'
import { isPeopleEnabled } from '@/lib/people/feature-flag'
import { directoryTimeZone } from '@/lib/people/validation'

const logger = createLogger('PeopleSlackIdentities')
const REFRESH_INTERVAL_MS = 24 * 60 * 60_000
const RETRY_INTERVAL_MS = 6 * 60 * 60_000
/** How long one sweep holds an organization; a later sweep may take it over once this lapses. */
const LEASE_MS = 15 * 60_000
/** Members one refresh reads: Slack's 200-member pages, at most this many of them. */
const MAX_PAGES = 100
const MAX_RATE_LIMIT_WAITS = 6
const UPSERT_CHUNK = 1000
const SWEEP_DEADLINE_MS = 120_000

/** A failure whose message tells an administrator what to change. */
class SlackIdentityRefreshError extends Error {}

interface Lease {
  organizationId: string
  leaseToken: string
}

/**
 * Leases due organizations: those with an enabled Slack Search bot, and those still holding
 * identities from a bot since disabled. Each lease is fenced by its token, so a sweep that
 * outlives its lease cannot overwrite the next one's work.
 */
async function leaseDue(limit: number): Promise<Lease[]> {
  const leaseToken = generateId()
  return db.execute<Lease>(sql`
    WITH due AS (
      SELECT DISTINCT i.organization_id FROM ${installation} i
      LEFT JOIN ${refresh} r ON r.organization_id = i.organization_id
      WHERE i.enabled AND (r.organization_id IS NULL OR r.next_refresh_at <= now())
      UNION
      SELECT r.organization_id FROM ${refresh} r WHERE r.next_refresh_at <= now()
      LIMIT ${limit}
    )
    INSERT INTO ${refresh} (organization_id, next_refresh_at, lease_token)
    SELECT organization_id, now() + make_interval(secs => ${LEASE_MS / 1000}), ${leaseToken} FROM due
    ON CONFLICT (organization_id) DO UPDATE
      SET next_refresh_at = excluded.next_refresh_at, lease_token = excluded.lease_token
      WHERE ${refresh.nextRefreshAt} <= now()
    RETURNING organization_id AS "organizationId", lease_token AS "leaseToken"
  `)
}

const holds = (lease: Lease) =>
  and(eq(refresh.organizationId, lease.organizationId), eq(refresh.leaseToken, lease.leaseToken))

async function readMembers(
  accessToken: string,
  teamId: string,
  signal: AbortSignal
): Promise<SlackSearchMember[]> {
  const members: SlackSearchMember[] = []
  let cursor: string | null = null
  let pages = 0
  let waits = 0
  while (true) {
    const result = await listSlackSearchMembers(accessToken, teamId, cursor, signal)
    if (result.rateLimited) {
      if (++waits > MAX_RATE_LIMIT_WAITS)
        throw new SlackIdentityRefreshError('Slack kept rate limiting the member list')
      await sleep(backoffWithJitter(waits, null, { baseMs: 2_000, maxMs: 15_000 }))
      signal.throwIfAborted()
      continue
    }
    members.push(...result.members)
    if (!result.next) return members
    if (++pages >= MAX_PAGES)
      throw new SlackIdentityRefreshError('The Slack workspace has too many members to read')
    cursor = result.next
  }
}

/**
 * Brings one organization's Slack identities to its bot's current member list, writing only the
 * rows that changed. An organization without People or an enabled bot loses its identities and
 * its refresh state, so it is not visited again until a bot is enabled.
 */
async function refreshOrganization(lease: Lease, signal: AbortSignal) {
  const { organizationId } = lease
  const [bot] = (await isPeopleEnabled(organizationId))
    ? await db
        .select({ credentialId: installation.credentialId, teamId: installation.teamId })
        .from(installation)
        .where(and(eq(installation.organizationId, organizationId), eq(installation.enabled, true)))
        .orderBy(desc(installation.updatedAt))
        .limit(1)
    : []
  if (!bot) {
    await db.transaction(async (tx) => {
      const [held] = await tx.delete(refresh).where(holds(lease)).returning()
      if (held) await tx.delete(identity).where(eq(identity.organizationId, organizationId))
    })
    return
  }
  const { botToken } = await loadSlackSearchCredential(bot.credentialId, organizationId)
  const members = await readMembers(botToken, bot.teamId, signal)
  const rows = [...new Map(members.map((member) => [member.email, member])).values()].map(
    (member) => ({
      organizationId,
      email: member.email,
      slackUserId: member.userId,
      timezone: directoryTimeZone(member.timezone),
    })
  )
  await db.transaction(async (tx) => {
    const [held] = await tx
      .update(refresh)
      .set({
        refreshedAt: new Date(),
        nextRefreshAt: new Date(Date.now() + REFRESH_INTERVAL_MS),
        lastError: null,
        leaseToken: null,
      })
      .where(holds(lease))
      .returning()
    if (!held) return
    for (const chunk of chunkArray(rows, UPSERT_CHUNK))
      await tx
        .insert(identity)
        .values(chunk)
        .onConflictDoUpdate({
          target: [identity.organizationId, identity.email],
          set: { slackUserId: sql`excluded.slack_user_id`, timezone: sql`excluded.timezone` },
          setWhere: sql`(${identity.slackUserId}, ${identity.timezone}) IS DISTINCT FROM (excluded.slack_user_id, excluded.timezone)`,
        })
    await tx.delete(identity).where(
      and(
        eq(identity.organizationId, organizationId),
        rows.length
          ? notInArray(
              identity.email,
              rows.map((row) => row.email)
            )
          : undefined
      )
    )
  })
}

/**
 * Refreshes, a few organizations per sweep, the Slack user ID and time zone of each person in
 * the organization's Slack Search workspace, so People can show them.
 */
export async function refreshDueSlackIdentities() {
  const signal = AbortSignal.timeout(SWEEP_DEADLINE_MS)
  let refreshed = 0
  for (const lease of await leaseDue(2)) {
    try {
      await refreshOrganization(lease, signal)
      refreshed++
    } catch (error) {
      logger.warn('Could not refresh Slack identities', {
        organizationId: lease.organizationId,
        error: getErrorMessage(error),
      })
      await db
        .update(refresh)
        .set({
          nextRefreshAt: new Date(Date.now() + RETRY_INTERVAL_MS),
          lastError:
            error instanceof SlackIdentityRefreshError
              ? error.message
              : 'Slack identities could not be refreshed',
          leaseToken: null,
        })
        .where(holds(lease))
    }
  }
  return { refreshed }
}
