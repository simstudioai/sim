/**
 * Organization adoption history against real PostgreSQL: which organization a person's use is
 * counted for, that buffered uses and Search integration counts add up across flushes and scopes,
 * which Search MCP calls, Search page queries, searches and opens count, that a failed write stays
 * silent, and that the retention sweep removes only rows past their age and keeps going when one
 * table is blocked.
 */
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  member,
  organization,
  organizationMemberActivityDaily,
  organizationSearchIntegrationDaily,
  organizationSearchMcpInvocation,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { recordSearchOpen } from '@/lib/knowledge/application/search-activity'
import { recordOrganizationSearchMcpActivity } from '@/lib/knowledge/mcp/activity'
import {
  flushMemberActivity,
  type MemberActivitySurface,
  recordMemberActivity,
  recordSearchActivity,
  recordSearchIntegrationActivity,
  type SearchIntegrationEvent,
} from '@/lib/organizations/member-activity/record'
import {
  ADOPTION_HISTORY_RETENTION_DAYS,
  sweepActivityHistory,
} from '@/lib/organizations/member-activity/retention'
import type { LiveSearchProviderId } from '@/lib/sim-search/live/provider-catalog'

vi.mock('@/lib/knowledge/access/availability', () => ({
  requireOrganizationSearchAvailable: vi.fn(),
}))

const DAY_MS = 86_400_000
const organizationId = generateId()
const otherOrganizationId = generateId()
const memberUserId = generateId()
const outsiderUserId = generateId()
const organizationWorkspaceId = generateId()
const personalWorkspaceId = generateId()
const organizationProjectId = generateId()
const personalProjectId = generateId()
const organizations = [organizationId, otherOrganizationId]
const users = [memberUserId, outsiderUserId]

const orgScope = { kind: 'organization', organizationId } as const

function use(
  surface: MemberActivitySurface,
  userId = memberUserId,
  scope:
    | { kind: 'organization'; organizationId: string }
    | { kind: 'workspace'; workspaceId: string } = orgScope
) {
  recordMemberActivity({ userId, surface, scope })
}

async function counts(orgId = organizationId) {
  await flushMemberActivity()
  return Object.fromEntries((await rowsFor(orgId)).map((row) => [row.surface, row.eventCount]))
}

function rowsFor(orgId: string) {
  return db
    .select()
    .from(organizationMemberActivityDaily)
    .where(eq(organizationMemberActivityDaily.organizationId, orgId))
}

function reach(
  surface: MemberActivitySurface,
  connectorType: LiveSearchProviderId,
  event: SearchIntegrationEvent,
  userId = memberUserId,
  scope:
    | { kind: 'organization'; organizationId: string }
    | { kind: 'workspace'; workspaceId: string } = orgScope
) {
  recordSearchIntegrationActivity({ userId, surface, scope, connectorType, event })
}

function integrationRowsFor(orgId: string) {
  return db
    .select()
    .from(organizationSearchIntegrationDaily)
    .where(eq(organizationSearchIntegrationDaily.organizationId, orgId))
}

/** Each `surface:integration` row's nonzero counts, after a flush. */
async function integrationCounts(orgId = organizationId) {
  await flushMemberActivity()
  return Object.fromEntries(
    (await integrationRowsFor(orgId)).map(
      ({ organizationId: _, day: __, userId: ___, surface, connectorType, ...counts }) => [
        `${surface}:${connectorType}`,
        Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0)),
      ]
    )
  )
}

describe('organization member activity history', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      users.map((id) => ({
        id,
        name: 'Activity fixture',
        email: `${id}@member-activity.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(organization)
      .values(organizations.map((id) => ({ id, name: 'Activity fixture', slug: `activity-${id}` })))
    await db.insert(member).values([
      { id: generateId(), userId: memberUserId, organizationId, role: 'member' },
      {
        id: generateId(),
        userId: outsiderUserId,
        organizationId: otherOrganizationId,
        role: 'member',
      },
    ])
    await db.insert(project).values([
      { id: organizationProjectId, name: 'Activity', ownerId: memberUserId, organizationId },
      { id: personalProjectId, name: 'Activity', ownerId: memberUserId },
    ])
    await db.insert(workspace).values([
      {
        id: organizationWorkspaceId,
        projectId: organizationProjectId,
        name: 'Organization workspace',
        ownerId: memberUserId,
        billedAccountUserId: memberUserId,
        organizationId,
        workspaceMode: 'organization',
      },
      {
        id: personalWorkspaceId,
        projectId: personalProjectId,
        name: 'Personal workspace',
        ownerId: memberUserId,
        billedAccountUserId: memberUserId,
      },
    ])
  })

  beforeEach(async () => {
    await db
      .delete(organizationMemberActivityDaily)
      .where(inArray(organizationMemberActivityDaily.organizationId, organizations))
    await db
      .delete(organizationSearchIntegrationDaily)
      .where(inArray(organizationSearchIntegrationDaily.organizationId, organizations))
    await db
      .delete(organizationSearchMcpInvocation)
      .where(inArray(organizationSearchMcpInvocation.organizationId, organizations))
  })

  afterAll(async () => {
    await db
      .delete(workspace)
      .where(inArray(workspace.id, [organizationWorkspaceId, personalWorkspaceId]))
    await db.delete(project).where(inArray(project.id, [organizationProjectId, personalProjectId]))
    await db.delete(organization).where(inArray(organization.id, organizations))
    await db.delete(user).where(inArray(user.id, users))
  })

  it('counts each use by a member on the UTC day, per surface', async () => {
    use('assistant')
    use('assistant')
    use('search_mcp')
    await flushMemberActivity()

    const rows = await rowsFor(organizationId)
    const [{ today }] = await db.execute<{ today: string }>(
      sql`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`
    )
    expect(
      Object.fromEntries(rows.map((row) => [row.surface, [row.userId, row.eventCount, row.day]]))
    ).toEqual({
      assistant: [memberUserId, 2, today],
      search_mcp: [memberUserId, 1, today],
    })
  })

  it('never counts a person toward an organization they do not belong to', async () => {
    use('slack', outsiderUserId)
    use('workflows', outsiderUserId, { kind: 'workspace', workspaceId: organizationWorkspaceId })

    expect(await counts()).toEqual({})
    expect(await counts(otherOrganizationId)).toEqual({})
  })

  it("counts workspace use toward the workspace's organization, and nothing for a workspace without one", async () => {
    use('agent', memberUserId, { kind: 'workspace', workspaceId: organizationWorkspaceId })
    use('agent', memberUserId, { kind: 'workspace', workspaceId: personalWorkspaceId })

    expect(await counts()).toEqual({ agent: 1 })
  })

  it('adds up uses across flushes, and an organization and its workspace into one row', async () => {
    use('agent')
    use('agent', memberUserId, { kind: 'workspace', workspaceId: organizationWorkspaceId })
    expect(await counts()).toEqual({ agent: 2 })
    use('agent')
    expect(await counts()).toEqual({ agent: 3 })
  })

  it('waits for a flush already writing, and loses no count when flushes overlap', async () => {
    for (let index = 0; index < 10; index++) use('search')
    const timerFlush = flushMemberActivity()
    expect(await counts()).toEqual({ search: 10 })
    for (let index = 0; index < 10; index++) use('search')
    await Promise.all([timerFlush, flushMemberActivity(), flushMemberActivity()])
    expect(await counts()).toEqual({ search: 20 })
  })

  it('swallows a write the database refuses, and still writes the other table', async () => {
    use('unknown' as MemberActivitySurface)
    reach('search', 'jira', { kind: 'open' })
    await expect(flushMemberActivity()).resolves.toBeUndefined()
    expect(await rowsFor(organizationId)).toEqual([])
    expect(await integrationCounts()).toEqual({ 'search:jira': { opens: 1 } })

    use('search')
    reach('unknown' as MemberActivitySurface, 'jira', { kind: 'open' })
    expect(await integrationCounts()).toEqual({ 'search:jira': { opens: 1 } })
    expect(await counts()).toEqual({ search: 1 })
  })

  it('counts each integration a search reached by its outcome, and opens, per surface', async () => {
    reach('agent', 'google_drive', { kind: 'search', outcome: 'ok' })
    reach('agent', 'google_drive', { kind: 'search', outcome: 'ok' })
    reach('agent', 'google_drive', { kind: 'search', outcome: 'timeout' })
    reach('agent', 'jira', { kind: 'open' })
    reach('search_mcp', 'google_drive', { kind: 'search', outcome: 'partial' })
    reach('slack', 'slack', { kind: 'search', outcome: 'reconnect' })
    reach('slack', 'slack', { kind: 'search', outcome: 'rate_limited' })
    reach('slack', 'slack', { kind: 'search', outcome: 'unavailable' })

    expect(await integrationCounts()).toEqual({
      'agent:google_drive': { searchesOk: 2, searchesTimeout: 1 },
      'agent:jira': { opens: 1 },
      'search_mcp:google_drive': { searchesPartial: 1 },
      'slack:slack': { searchesReconnect: 1, searchesRateLimited: 1, searchesUnavailable: 1 },
    })
    const [{ today }] = await db.execute<{ today: string }>(
      sql`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`
    )
    const rows = await integrationRowsFor(organizationId)
    expect(new Set(rows.map((row) => [row.userId, row.day].join()))).toEqual(
      new Set([[memberUserId, today].join()])
    )
  })

  it('counts integrations under the same membership rule, summed across flushes and scopes', async () => {
    reach('agent', 'notion', { kind: 'open' }, outsiderUserId)
    reach('agent', 'notion', { kind: 'open' }, outsiderUserId, {
      kind: 'workspace',
      workspaceId: organizationWorkspaceId,
    })
    reach('agent', 'notion', { kind: 'open' }, memberUserId, {
      kind: 'workspace',
      workspaceId: personalWorkspaceId,
    })
    expect(await integrationCounts()).toEqual({})
    expect(await integrationCounts(otherOrganizationId)).toEqual({})

    reach('agent', 'notion', { kind: 'open' })
    reach('agent', 'notion', { kind: 'open' }, memberUserId, {
      kind: 'workspace',
      workspaceId: organizationWorkspaceId,
    })
    expect(await integrationCounts()).toEqual({ 'agent:notion': { opens: 2 } })
    reach('agent', 'notion', { kind: 'search', outcome: 'ok' })
    expect(await integrationCounts()).toEqual({ 'agent:notion': { opens: 2, searchesOk: 1 } })
  })

  it('counts a Search MCP call by a person unless it was rate limited', async () => {
    const call = (outcome: 'success' | 'rate_limited', userId: string | null = memberUserId) =>
      recordOrganizationSearchMcpActivity({
        organizationId,
        userId,
        authKind: 'personal_api_key',
        oauthClientId: null,
        clientName: null,
        toolName: 'search',
        outcome,
        durationMs: 5,
        createdAt: new Date(),
      })
    await call('rate_limited')
    await call('success', null)
    expect(await counts()).toEqual({})
    await call('success')
    expect(await counts()).toEqual({ search_mcp: 1 })
  })

  it('counts a Search page query and its integrations once a minute', async () => {
    const integrations = new Map([
      ['google_drive', 'ok'],
      ['jira', 'timeout'],
    ] as const)
    const search = (query: string) =>
      recordSearchActivity({
        surface: 'search',
        userId: memberUserId,
        scope: orgScope,
        search: [query, {}],
        integrations,
      })
    const query = `release notes ${generateId()}`
    await search(query)
    await search(query)
    expect(await counts()).toEqual({ search: 1 })
    expect(await integrationCounts()).toEqual({
      'search:google_drive': { searchesOk: 1 },
      'search:jira': { searchesTimeout: 1 },
    })
    await search(`${query} again`)
    expect(await counts()).toEqual({ search: 2 })
    expect(await integrationCounts()).toEqual({
      'search:google_drive': { searchesOk: 2 },
      'search:jira': { searchesTimeout: 2 },
    })
  })

  it("counts another surface's searches toward integrations only, and a search with no surface not at all", async () => {
    const search = (surface: MemberActivitySurface | undefined) =>
      recordSearchActivity({
        surface,
        userId: memberUserId,
        scope: orgScope,
        search: ['same query', {}],
        integrations: new Map([['slack', 'partial']]),
      })
    await search(undefined)
    expect(await integrationCounts()).toEqual({})

    await search('assistant')
    await search('assistant')
    await search('search_mcp')
    expect(await counts()).toEqual({})
    expect(await integrationCounts()).toEqual({
      'assistant:slack': { searchesPartial: 2 },
      'search_mcp:slack': { searchesPartial: 1 },
    })
  })

  it('counts a result a member opens toward its integration, and refuses anyone outside', async () => {
    const open = (userId: string) =>
      recordSearchOpen.execute({
        principal: createSessionPrincipal({ userId }),
        input: { organizationId, connectorType: 'confluence', surface: 'assistant' },
      })
    await expect(open(memberUserId)).resolves.toEqual({ success: true })
    await expect(open(outsiderUserId)).rejects.toBeInstanceOf(OrganizationMembershipNotFoundError)
    expect(await integrationCounts()).toEqual({ 'assistant:confluence': { opens: 1 } })
  })

  it('sweeps only history past its retention', async () => {
    const now = new Date()
    const dayAgo = (days: number) => new Date(now.getTime() - days * DAY_MS)
    const dayString = (days: number) => dayAgo(days).toISOString().slice(0, 10)
    await insertAged(dayAgo, dayString)

    const result = await sweepActivityHistory(now)

    expect(result).toMatchObject({
      memberActivityDays: 1,
      searchIntegrationDays: 1,
      searchMcpInvocations: 1,
      finished: true,
    })
    expect((await rowsFor(organizationId)).map((row) => row.day)).toEqual([
      dayString(ADOPTION_HISTORY_RETENTION_DAYS - 1),
    ])
    expect((await integrationRowsFor(organizationId)).map((row) => row.day)).toEqual([
      dayString(ADOPTION_HISTORY_RETENTION_DAYS - 1),
    ])
    expect(await invocationAges(now)).toEqual([ADOPTION_HISTORY_RETENTION_DAYS - 1])
  })

  it('keeps sweeping the other tables when one batch times out on a held row', async () => {
    const now = new Date()
    const dayAgo = (days: number) => new Date(now.getTime() - days * DAY_MS)
    const dayString = (days: number) => dayAgo(days).toISOString().slice(0, 10)
    await insertAged(dayAgo, dayString)

    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT 1 FROM ${organizationMemberActivityDaily}
        WHERE organization_id = ${organizationId}
          AND day = ${dayString(ADOPTION_HISTORY_RETENTION_DAYS + 1)}::date
        FOR UPDATE`)
      // The sweep runs on its own cleanup connection while this one holds the row.
      return runOutsideTransactionContext(() => sweepActivityHistory(now))
    })

    expect(result.finished).toBe(false)
    expect((await rowsFor(organizationId)).map((row) => row.day).sort()).toEqual(
      [
        dayString(ADOPTION_HISTORY_RETENTION_DAYS + 1),
        dayString(ADOPTION_HISTORY_RETENTION_DAYS - 1),
      ].sort()
    )
    expect((await integrationRowsFor(organizationId)).map((row) => row.day)).toEqual([
      dayString(ADOPTION_HISTORY_RETENTION_DAYS - 1),
    ])
    expect(await invocationAges(now)).toEqual([ADOPTION_HISTORY_RETENTION_DAYS - 1])
  }, 60_000)
})

/** One row a day inside and one a day outside retention, in every table. */
async function insertAged(dayAgo: (days: number) => Date, dayString: (days: number) => string) {
  const ages = [ADOPTION_HISTORY_RETENTION_DAYS - 1, ADOPTION_HISTORY_RETENTION_DAYS + 1]
  await db.insert(organizationMemberActivityDaily).values(
    ages.map((days) => ({
      organizationId,
      userId: memberUserId,
      day: dayString(days),
      surface: 'assistant' as const,
      eventCount: 1,
      firstAt: dayAgo(days),
      lastAt: dayAgo(days),
    }))
  )
  await db.insert(organizationSearchIntegrationDaily).values(
    ages.map((days) => ({
      organizationId,
      userId: memberUserId,
      day: dayString(days),
      surface: 'search' as const,
      connectorType: 'jira',
      searchesOk: 1,
    }))
  )
  await db.insert(organizationSearchMcpInvocation).values(
    ages.map((days) => ({
      id: generateId(),
      organizationId,
      userId: memberUserId,
      authKind: 'personal_api_key' as const,
      toolName: 'search' as const,
      outcome: 'success' as const,
      durationMs: 10,
      createdAt: dayAgo(days),
    }))
  )
}

/** The fixture organization's Search MCP rows left, as whole days before `now`. */
async function invocationAges(now: Date) {
  const rows = await db
    .select({ createdAt: organizationSearchMcpInvocation.createdAt })
    .from(organizationSearchMcpInvocation)
    .where(eq(organizationSearchMcpInvocation.organizationId, organizationId))
  return rows.map((row) => Math.round((now.getTime() - row.createdAt.getTime()) / DAY_MS))
}
