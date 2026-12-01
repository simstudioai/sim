/**
 * Organization adoption history against real PostgreSQL: which organization a person's use is
 * counted for, that concurrent uses lose no count, that a failed write stays silent, and that the
 * retention sweep removes only rows past their age.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationMemberActivityDaily,
  organizationSearchMcpInvocation,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  type MemberActivitySurface,
  recordMemberActivity,
} from '@/lib/organizations/member-activity/record'
import {
  MEMBER_ACTIVITY_RETENTION_DAYS,
  SEARCH_MCP_INVOCATION_RETENTION_DAYS,
  sweepActivityHistory,
} from '@/lib/organizations/member-activity/retention'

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

function rowsFor(orgId: string) {
  return db
    .select()
    .from(organizationMemberActivityDaily)
    .where(eq(organizationMemberActivityDaily.organizationId, orgId))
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

  it('counts each use by a member on the day, per surface', async () => {
    await recordMemberActivity({
      userId: memberUserId,
      scope: { kind: 'organization', organizationId },
      surface: 'assistant',
    })
    await recordMemberActivity({
      userId: memberUserId,
      scope: { kind: 'organization', organizationId },
      surface: 'assistant',
    })
    await recordMemberActivity({
      userId: memberUserId,
      scope: { kind: 'organization', organizationId },
      surface: 'search_mcp',
    })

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
    await recordMemberActivity({
      userId: outsiderUserId,
      scope: { kind: 'organization', organizationId },
      surface: 'slack',
    })
    await recordMemberActivity({
      userId: outsiderUserId,
      scope: { kind: 'workspace', workspaceId: organizationWorkspaceId },
      surface: 'workflows',
    })

    expect(await rowsFor(organizationId)).toEqual([])
    expect(await rowsFor(otherOrganizationId)).toEqual([])
  })

  it("counts workspace use toward the workspace's organization, and nothing for a workspace without one", async () => {
    await recordMemberActivity({
      userId: memberUserId,
      scope: { kind: 'workspace', workspaceId: organizationWorkspaceId },
      surface: 'agent',
    })
    await recordMemberActivity({
      userId: memberUserId,
      scope: { kind: 'workspace', workspaceId: personalWorkspaceId },
      surface: 'agent',
    })

    const rows = await rowsFor(organizationId)
    expect(rows.map((row) => [row.surface, row.eventCount])).toEqual([['agent', 1]])
  })

  it('loses no count when uses arrive at once', async () => {
    await Promise.all(
      Array.from({ length: 20 }, () =>
        recordMemberActivity({
          userId: memberUserId,
          scope: { kind: 'organization', organizationId },
          surface: 'search',
        })
      )
    )

    const rows = await rowsFor(organizationId)
    expect(rows.map((row) => row.eventCount)).toEqual([20])
  })

  it('swallows a write the database refuses', async () => {
    await expect(
      recordMemberActivity({
        userId: memberUserId,
        scope: { kind: 'organization', organizationId },
        surface: 'unknown' as MemberActivitySurface,
      })
    ).resolves.toBeUndefined()
    expect(await rowsFor(organizationId)).toEqual([])
  })

  it('sweeps only history past its retention', async () => {
    const now = new Date()
    const dayAgo = (days: number) => new Date(now.getTime() - days * DAY_MS)
    const dayString = (days: number) => dayAgo(days).toISOString().slice(0, 10)
    await db.insert(organizationMemberActivityDaily).values(
      [MEMBER_ACTIVITY_RETENTION_DAYS - 1, MEMBER_ACTIVITY_RETENTION_DAYS + 1].map((days) => ({
        organizationId,
        userId: memberUserId,
        day: dayString(days),
        surface: 'assistant' as const,
        eventCount: 1,
        firstAt: dayAgo(days),
        lastAt: dayAgo(days),
      }))
    )
    await db.insert(organizationSearchMcpInvocation).values(
      [SEARCH_MCP_INVOCATION_RETENTION_DAYS - 1, SEARCH_MCP_INVOCATION_RETENTION_DAYS + 1].map(
        (days) => ({
          id: generateId(),
          organizationId,
          userId: memberUserId,
          authKind: 'personal_api_key' as const,
          toolName: 'search' as const,
          outcome: 'success' as const,
          durationMs: 10,
          createdAt: dayAgo(days),
        })
      )
    )

    await sweepActivityHistory(now)

    expect((await rowsFor(organizationId)).map((row) => row.day)).toEqual([
      dayString(MEMBER_ACTIVITY_RETENTION_DAYS - 1),
    ])
    const invocations = await db
      .select({ createdAt: organizationSearchMcpInvocation.createdAt })
      .from(organizationSearchMcpInvocation)
      .where(eq(organizationSearchMcpInvocation.organizationId, organizationId))
    expect(invocations.map((row) => row.createdAt.getTime())).toEqual([
      dayAgo(SEARCH_MCP_INVOCATION_RETENTION_DAYS - 1).getTime(),
    ])
  })
})
