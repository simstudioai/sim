/**
 * Organization adoption reads against real PostgreSQL: whose activity they count, the 1/7/28-day
 * bounds, coverage and stickiness, the member list (inactive members included), and the
 * department and Search MCP breakdowns.
 */
import { db } from '@sim/db'
import {
  member,
  memberProfile,
  organization,
  organizationMemberActivityDaily,
  organizationSearchMcpInvocation,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AdoptionSurface } from '@/lib/api/contracts/organization-adoption'
import {
  adoptionDays,
  readAdoptionBreakdown,
  readAdoptionMemberPage,
  readAdoptionSummary,
} from '@/lib/billing/core/organization-adoption'

const organizationId = generateId()
const otherOrganizationId = generateId()
const [ana, ben, cal, formerId, otherOrgUser] = Array.from({ length: 5 }, () => generateId())
const users = [ana, ben, cal, formerId, otherOrgUser]
const names = ['Ana', 'Ben', 'Cal', 'Former', 'Other']
const anaMember = generateId()
const benMember = generateId()

/** A 28-day window ending at the start of 2026-11-29 (UTC), so its last day is 2026-11-28. */
const days = adoptionDays(
  organizationId,
  { start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-11-29T00:00:00Z') },
  new Date('2026-12-15T00:00:00Z')
)

function activity(
  userId: string,
  day: string,
  surface: AdoptionSurface,
  eventCount = 1,
  orgId = organizationId
) {
  const at = new Date(`${day}T12:00:00Z`)
  return { organizationId: orgId, userId, day, surface, eventCount, firstAt: at, lastAt: at }
}

describe('organization adoption', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      users.map((id, index) => ({
        id,
        name: names[index] ?? '',
        email: `${id}@adoption.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Adoption fixture',
        slug: `adoption-${id}`,
      }))
    )
    await db.insert(member).values([
      { id: anaMember, userId: ana, organizationId, role: 'member' },
      { id: benMember, userId: ben, organizationId, role: 'member' },
      { id: generateId(), userId: cal, organizationId, role: 'member' },
      {
        id: generateId(),
        userId: otherOrgUser,
        organizationId: otherOrganizationId,
        role: 'member',
      },
    ])
    await db.insert(memberProfile).values([
      { memberId: anaMember, department: 'Engineering' },
      { memberId: benMember, department: 'Engineering' },
    ])
    await db
      .insert(organizationMemberActivityDaily)
      .values([
        activity(ana, '2026-11-28', 'assistant', 3),
        activity(ana, '2026-11-25', 'search'),
        activity(ana, '2026-11-02', 'slack'),
        activity(ana, '2026-11-02', 'api'),
        activity(ben, '2026-11-10', 'search_mcp', 4),
        activity(ana, '2026-10-31', 'assistant'),
        activity(formerId, '2026-11-28', 'assistant'),
        activity(otherOrgUser, '2026-11-28', 'assistant', 1, otherOrganizationId),
      ])
    await db.insert(organizationSearchMcpInvocation).values(
      [
        ['search', 'success', '2026-11-10T09:00:00Z', null],
        ['search', 'error', '2026-11-10T09:05:00Z', null],
        ['search', 'rate_limited', '2026-11-10T09:06:00Z', null],
        ['search', 'rate_limited', '2026-11-13T09:00:00Z', null, cal],
        ['chat', 'success', '2026-11-11T09:00:00Z', 'Claude'],
        ['search', 'success', '2026-10-31T23:59:00Z', null],
        ['search', 'success', '2026-11-12T09:00:00Z', null, formerId],
      ].map(([toolName, outcome, createdAt, clientName, userId]) => ({
        id: generateId(),
        organizationId,
        userId: userId ?? ben,
        authKind: clientName ? ('oauth_access_token' as const) : ('personal_api_key' as const),
        oauthClientId: clientName ? 'client' : null,
        clientName,
        toolName: toolName as 'search' | 'chat',
        outcome: outcome as 'success' | 'error' | 'rate_limited',
        durationMs: 5,
        createdAt: new Date(createdAt as string),
      }))
    )
  })

  afterAll(async () => {
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, users))
  })

  it('counts current members only, over 1, 7 and 28 days ending at the window end', async () => {
    const summary = await readAdoptionSummary(days)

    expect(summary.members).toBe(3)
    expect(summary.activeMembers).toEqual({ day: 1, week: 1, month: 2 })
    expect(summary.windowActiveMembers).toBe(2)
    expect(summary.historyStartsOn).toBe('2026-10-31')
    expect(summary.coverage).toBeCloseTo(2 / 3)
    expect(
      Object.fromEntries(summary.surfaces.map((s) => [s.surface, [s.activeMembers, s.uses]]))
    ).toEqual({
      assistant: [1, 3],
      agent: [0, 0],
      search: [1, 1],
      search_mcp: [1, 4],
      slack: [1, 1],
      workflows: [0, 0],
      api: [1, 1],
    })
  })

  it('draws one point per day of the window and derives stickiness from it', async () => {
    const summary = await readAdoptionSummary(days)

    expect(summary.series).toHaveLength(28)
    expect(summary.series[0]).toEqual({ timestamp: '2026-11-01T00:00:00.000Z', activeMembers: 0 })
    expect(summary.series.at(-1)).toEqual({
      timestamp: '2026-11-28T00:00:00.000Z',
      activeMembers: 1,
    })
    expect(summary.stickiness).toBeCloseTo(4 / 28 / 2)
  })

  it('reads a window that starts after today as empty, with headlines still ending today', async () => {
    const future = adoptionDays(
      organizationId,
      { start: new Date('2027-01-01T00:00:00Z'), end: new Date('2027-02-01T00:00:00Z') },
      new Date('2026-11-28T12:00:00Z')
    )
    expect(future.from).toBe(future.to)
    const summary = await readAdoptionSummary(future)
    expect([summary.windowActiveMembers, summary.series.length]).toEqual([0, 0])
    expect(summary.activeMembers.day).toBe(1)
    expect(
      (await readAdoptionMemberPage(future, 'days', 0)).rows.every((row) => !row.daysActive)
    ).toBe(true)
  })

  it('reads a window starting tomorrow as empty, with headlines ending today', () => {
    const now = new Date('2026-11-28T15:00:00Z')
    const tomorrow = adoptionDays(
      organizationId,
      { start: new Date('2026-11-29T00:00:00Z'), end: new Date('2026-11-30T00:00:00Z') },
      now
    )
    expect([tomorrow.from, tomorrow.to, tomorrow.asOf]).toEqual([
      '2026-11-29',
      '2026-11-29',
      '2026-11-29',
    ])
  })

  it('keeps the day a short window inside one UTC day falls on', () => {
    const short = adoptionDays(
      organizationId,
      { start: new Date('2026-11-10T00:30:00Z'), end: new Date('2026-11-10T23:30:00Z') },
      new Date('2026-12-15T00:00:00Z')
    )
    expect([short.from, short.to]).toEqual(['2026-11-10', '2026-11-11'])
  })

  it('runs a window ending now through today', () => {
    const now = new Date('2026-11-28T15:00:00Z')
    const trailing = adoptionDays(
      organizationId,
      { start: new Date('2026-11-21T15:00:00Z'), end: now },
      new Date(now.getTime() + 1000)
    )
    expect([trailing.from, trailing.to, trailing.asOf]).toEqual([
      '2026-11-21',
      '2026-11-29',
      '2026-11-29',
    ])
  })

  it('reads a period in another time zone as the same UTC days, for counts and Search MCP alike', async () => {
    const pacific = adoptionDays(
      organizationId,
      { start: new Date('2026-11-01T08:00:00Z'), end: new Date('2026-11-29T08:00:00Z') },
      new Date('2026-12-15T00:00:00Z')
    )
    expect([pacific.from, pacific.to]).toEqual([days.from, days.to])
    const late = generateId()
    await db.insert(organizationSearchMcpInvocation).values({
      id: late,
      organizationId,
      userId: ben,
      authKind: 'personal_api_key',
      toolName: 'search',
      outcome: 'success',
      durationMs: 5,
      createdAt: new Date('2026-11-29T05:00:00Z'),
    })
    try {
      const tools = await readAdoptionBreakdown(pacific, 'mcp_tool')
      expect(tools.rows.find((row) => row.id === 'search')?.total).toBe(2)
    } finally {
      await db
        .delete(organizationSearchMcpInvocation)
        .where(eq(organizationSearchMcpInvocation.id, late))
    }
  })

  it('lists every current member, inactive ones included, most days active first', async () => {
    const page = await readAdoptionMemberPage(days, 'days', 0)

    expect(page.hasMore).toBe(false)
    expect(page.rows.map((row) => [row.name, row.daysActive, row.department])).toEqual([
      ['Ana', 3, 'Engineering'],
      ['Ben', 1, 'Engineering'],
      ['Cal', 0, null],
    ])
    expect(page.rows[0]?.uses).toEqual({
      assistant: 3,
      agent: 0,
      search: 1,
      search_mcp: 0,
      slack: 1,
      workflows: 0,
      api: 1,
    })
    expect(page.rows[0]?.lastActiveAt).toBe('2026-11-28T12:00:00.000Z')
    expect(page.rows[2]?.lastActiveAt).toBeNull()
  })

  it('orders members by uses and by most recent activity', async () => {
    const byUses = await readAdoptionMemberPage(days, 'uses', 0)
    expect(byUses.rows.map((row) => [row.name, row.daysActive])).toEqual([
      ['Ana', 3],
      ['Ben', 1],
      ['Cal', 0],
    ])
    await db
      .insert(organizationMemberActivityDaily)
      .values(activity(ben, '2026-11-27', 'search_mcp', 3))
    const byUsesAfter = await readAdoptionMemberPage(days, 'uses', 0)
    expect(byUsesAfter.rows.map((row) => row.name)).toEqual(['Ben', 'Ana', 'Cal'])
    const recent = await readAdoptionMemberPage(days, 'recent', 0)
    expect(recent.rows.map((row) => row.name)).toEqual(['Ana', 'Ben', 'Cal'])
    await db
      .delete(organizationMemberActivityDaily)
      .where(
        and(
          eq(organizationMemberActivityDaily.organizationId, organizationId),
          eq(organizationMemberActivityDaily.userId, ben),
          eq(organizationMemberActivityDaily.day, '2026-11-27')
        )
      )
  })

  it('breaks adoption down by department, with members who have none', async () => {
    const { rows } = await readAdoptionBreakdown(days, 'department')
    expect(rows.map((row) => [row.label, row.activeMembers, row.total])).toEqual([
      ['Engineering', 2, 2],
      ['', 0, 1],
    ])
  })

  it('breaks admitted Search MCP calls by current members in the window down by tool and by client', async () => {
    const tools = await readAdoptionBreakdown(days, 'mcp_tool')
    expect(tools.rows.map((row) => [row.label, row.total, row.failed, row.activeMembers])).toEqual([
      ['search', 2, 1, 1],
      ['chat', 1, 0, 1],
    ])
    const clients = await readAdoptionBreakdown(days, 'mcp_client')
    expect(clients.rows.map((row) => [row.label, row.total])).toEqual([
      ['Personal API key', 2],
      ['Claude', 1],
    ])
  })
})
