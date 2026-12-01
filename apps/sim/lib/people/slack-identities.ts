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
import { and, eq, or, type SQL, sql } from 'drizzle-orm'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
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
/** The longest pause a rate limit may ask for before this refresh gives up until its retry. */
const MAX_RATE_LIMIT_WAIT_MS = 60_000
const UPSERT_CHUNK = 1000
/** Slack Search bots one refresh reads: every one an organization may have, one per workspace. */
const MAX_WORKSPACES = 100
/** Each leased organization gets its own budget, so a slow one cannot starve the next. */
const ORGANIZATION_DEADLINE_MS = 100_000

/** A failure whose message tells an administrator what to change. */
class SlackIdentityRefreshError extends Error {}

type Lease = {
  organizationId: string
  leaseToken: string
}

/**
 * Leases due organizations: those with an enabled Slack Search bot, and, at once, those whose
 * last bot was disabled or removed, so their identities go on the next sweep. Each lease is fenced by its token, so a sweep that
 * outlives its lease cannot overwrite the next one's work.
 */
/** Whether the refresh row's organization has no enabled Slack Search bot left. */
function botless(organizationId: SQL) {
  return sql`NOT EXISTS (SELECT 1 FROM ${installation} i
    WHERE i.organization_id = ${organizationId} AND i.enabled)`
}

async function leaseDue(limit: number): Promise<Lease[]> {
  const leaseToken = generateId()
  return db.execute<Lease>(sql`
    WITH candidates AS (
      SELECT i.organization_id, r.next_refresh_at FROM ${installation} i
      LEFT JOIN ${refresh} r ON r.organization_id = i.organization_id
      WHERE i.enabled AND (r.organization_id IS NULL OR r.next_refresh_at <= now())
      UNION
      SELECT r.organization_id, r.next_refresh_at FROM ${refresh} r
      WHERE r.next_refresh_at <= now() OR (r.lease_token IS NULL AND ${botless(sql`r.organization_id`)})
    ),
    -- Never refreshed first, then the longest overdue, so no organization waits behind others.
    due AS (
      SELECT organization_id FROM candidates GROUP BY organization_id
      ORDER BY min(next_refresh_at) NULLS FIRST, organization_id LIMIT ${limit}
    )
    INSERT INTO ${refresh} (organization_id, next_refresh_at, lease_token)
    SELECT organization_id, now() + make_interval(secs => ${LEASE_MS / 1000}), ${leaseToken} FROM due
    ON CONFLICT (organization_id) DO UPDATE
      SET next_refresh_at = excluded.next_refresh_at, lease_token = excluded.lease_token
      WHERE ${refresh.nextRefreshAt} <= now()
        OR (${refresh.leaseToken} IS NULL AND ${botless(sql`${refresh.organizationId}`)})
    RETURNING organization_id AS "organizationId", lease_token AS "leaseToken"
  `)
}

const holds = (lease: Lease) =>
  and(eq(refresh.organizationId, lease.organizationId), eq(refresh.leaseToken, lease.leaseToken))

async function readMembers(
  accessToken: string,
  teamId: string,
  deadline: number,
  signal: AbortSignal
): Promise<SlackSearchMember[]> {
  const members: SlackSearchMember[] = []
  let cursor: string | null = null
  let pages = 0
  let waits = 0
  while (true) {
    const result = await listSlackSearchMembers(accessToken, teamId, cursor, signal)
    if (result.rateLimited) {
      const wait = backoffWithJitter(++waits, result.retryAfterMs, {
        baseMs: 2_000,
        maxMs: MAX_RATE_LIMIT_WAIT_MS,
      })
      if (waits > MAX_RATE_LIMIT_WAITS || Date.now() + wait >= deadline)
        throw new SlackIdentityRefreshError('Slack kept rate limiting the member list')
      await sleep(wait)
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
 * Brings one organization's Slack identities to the current member lists of its enabled Slack
 * Search bots, one workspace each, writing only the rows that changed. Without an enabled bot the
 * identities go, and so does the refresh state, so the organization is not visited again until a
 * bot is enabled; without People they go too, and the bots are checked again a day later. The
 * lists are written only while every bot read is still enabled with the same credential.
 */
/**
 * How a leased organization ended: its identities cleared or refreshed, or its lease lost to
 * another sweep before it could clear (`released`) or after it read Slack (`superseded`).
 */
type RefreshOutcome = 'cleared' | 'released' | 'refreshed' | 'superseded'

async function refreshOrganization(
  lease: Lease,
  deadline: number,
  signal: AbortSignal
): Promise<RefreshOutcome> {
  const { organizationId } = lease
  const bots = await db
    .select({
      id: installation.id,
      credentialId: installation.credentialId,
      credentialVersion: installation.credentialVersion,
      teamId: installation.teamId,
    })
    .from(installation)
    .where(and(eq(installation.organizationId, organizationId), eq(installation.enabled, true)))
    .orderBy(installation.teamId)
    .limit(MAX_WORKSPACES)
  if (!bots.length || !(await isPeopleEnabled(organizationId))) {
    return db.transaction(async (tx) => {
      const [held] = bots.length
        ? await tx
            .update(refresh)
            .set({
              nextRefreshAt: new Date(Date.now() + REFRESH_INTERVAL_MS),
              lastError: null,
              leaseToken: null,
            })
            .where(holds(lease))
            .returning()
        : await tx.delete(refresh).where(holds(lease)).returning()
      if (!held) return 'released'
      await tx.delete(identity).where(eq(identity.organizationId, organizationId))
      return 'cleared'
    })
  }
  const rows: (typeof identity.$inferInsert)[] = []
  for (const bot of bots) {
    const { botToken } = await loadSlackSearchCredential(bot.credentialId, organizationId)
    // Slack is reached through the organization's own outbound route, like any of its requests.
    const members = await runWithOutboundOrganization(organizationId, () =>
      readMembers(botToken, bot.teamId, deadline, signal)
    )
    for (const member of new Map(members.map((member) => [member.email, member])).values())
      rows.push({
        organizationId,
        slackTeamId: bot.teamId,
        email: member.email,
        slackUserId: member.userId,
        timezone: directoryTimeZone(member.timezone),
      })
  }
  return db.transaction(async (tx) => {
    const current = await tx
      .select({ id: installation.id })
      .from(installation)
      .where(
        and(
          eq(installation.organizationId, organizationId),
          eq(installation.enabled, true),
          or(
            ...bots.map((bot) =>
              and(
                eq(installation.id, bot.id),
                eq(installation.credentialVersion, bot.credentialVersion)
              )
            )
          )
        )
      )
      .for('share')
    if (current.length !== bots.length)
      throw new SlackIdentityRefreshError('A Slack bot changed during the refresh')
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
    if (!held) return 'superseded'
    for (const chunk of chunkArray(rows, UPSERT_CHUNK))
      await tx
        .insert(identity)
        .values(chunk)
        .onConflictDoUpdate({
          target: [identity.organizationId, identity.slackTeamId, identity.email],
          set: { slackUserId: sql`excluded.slack_user_id`, timezone: sql`excluded.timezone` },
          setWhere: sql`(${identity.slackUserId}, ${identity.timezone}) IS DISTINCT FROM (excluded.slack_user_id, excluded.timezone)`,
        })
    // One JSON parameter carries the kept identities, however many workspaces and members.
    const kept = JSON.stringify(rows.map((row) => ({ team: row.slackTeamId, email: row.email })))
    await tx.delete(identity).where(
      and(
        eq(identity.organizationId, organizationId),
        sql`NOT EXISTS (
          SELECT 1 FROM jsonb_to_recordset(${kept}::jsonb) AS k(team text, email text)
          WHERE k.team = ${identity.slackTeamId} AND k.email = ${identity.email}
        )`
      )
    )
    return 'refreshed'
  })
}

/** Organizations one sweep reads from Slack. */
const REFRESHES_PER_SWEEP = 2
/** Leases one sweep takes in all: one that only clears, as without People, takes no refresh. */
const LEASES_PER_SWEEP = 20

/**
 * Refreshes, a few organizations per sweep, the Slack user ID and time zone of each person in
 * the organization's Slack Search workspace, so People can show them. Leases are taken one at a
 * time, so an organization without People, which only has its identities cleared, does not take
 * a refresh from one that has it.
 */
export async function refreshDueSlackIdentities() {
  let refreshed = 0
  let slots = REFRESHES_PER_SWEEP
  for (let leases = 0; slots > 0 && leases < LEASES_PER_SWEEP; leases++) {
    const [lease] = await leaseDue(1)
    if (!lease) break
    const deadline = Date.now() + ORGANIZATION_DEADLINE_MS
    const signal = AbortSignal.timeout(ORGANIZATION_DEADLINE_MS)
    try {
      const outcome = await refreshOrganization(lease, deadline, signal)
      if (outcome === 'refreshed' || outcome === 'superseded') slots--
      if (outcome === 'refreshed' || outcome === 'cleared') refreshed++
    } catch (error) {
      slots--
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
