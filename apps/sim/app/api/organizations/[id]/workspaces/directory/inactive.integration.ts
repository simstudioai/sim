/**
 * The Workspaces page's Inactive group against real PostgreSQL, through the directory route: which
 * workspaces count as unused for 90 days, which are left out, and what each row shows.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  permissions,
  project,
  user,
  workflow,
  workflowActivityHourly,
  workspace,
  workspaceVisit,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: state.userId }, session: { id: 'session-fixture' } }),
}))

import { GET as listDirectory } from '@/app/api/organizations/[id]/workspaces/directory/route'

const DAY_MS = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS)

const organizationId = generateId()
const ownerId = generateId()
/** An organization admin with no explicit grant on any workspace. */
const adminId = generateId()
const memberId = generateId()
const openedMemberId = generateId()
const leaverId = generateId()
const collaboratorId = generateId()
/** A member with no explicit grant on their member workspace, whose own visit still counts. */
const ungrantedMemberId = generateId()
const userIds = [
  ownerId,
  adminId,
  memberId,
  openedMemberId,
  leaverId,
  collaboratorId,
  ungrantedMemberId,
]

interface Scenario {
  name: string
  createdAt?: Date
  memberUserId?: string
  retiredAt?: Date
  archivedAt?: Date
  storageUsedBytes?: number
  /** The workspace's own last-run stamp. */
  lastRunAt?: Date
}

const scenarios = {
  idle: { name: 'Idle', storageUsedBytes: 4096, lastRunAt: daysAgo(105) },
  visited89: { name: 'Visited 89 days ago' },
  visited91: { name: 'Visited 91 days ago', lastRunAt: daysAgo(92) },
  /** Its workflow was deleted and its rollup erased by log retention; only its own stamp is left. */
  stampedRun: { name: 'Stamped a run 10 days ago', lastRunAt: daysAgo(10) },
  ran89: { name: 'Ran 89 days ago' },
  ran91: { name: 'Ran 91 days ago' },
  archivedWorkflowRan: { name: 'Archived workflow ran recently' },
  rolledUp89: { name: 'Rolled up 89 days ago' },
  rolledUp91: { name: 'Rolled up 91 days ago' },
  rolledUpEmpty: { name: 'Rolled up with no runs' },
  /** Rolled up in the hour the cutoff falls in, which can hold runs after the cutoff. */
  rolledUpCutoffHour: { name: 'Rolled up in the cutoff hour' },
  adminGlance: { name: 'Only an admin looked' },
  recent: { name: 'Created 89 days ago', createdAt: daysAgo(89) },
  archived: { name: 'Archived', archivedAt: daysAgo(5) },
  retired: { name: 'Retired', memberUserId: leaverId, retiredAt: daysAgo(120) },
  neverOpened: { name: 'Member never opened', memberUserId: memberId },
  memberOpened: { name: 'Member opened long ago', memberUserId: openedMemberId },
  memberVisitedRecently: { name: 'Member visited recently', memberUserId: ungrantedMemberId },
} satisfies Record<string, Scenario>
type ScenarioKey = keyof typeof scenarios
const ids = Object.fromEntries(Object.keys(scenarios).map((key) => [key, generateId()])) as Record<
  ScenarioKey,
  string
>
const workspaceIds = Object.values(ids)

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => Promise<Response>

async function inactive() {
  state.userId = ownerId
  const url = new URL(
    `http://localhost:3000/api/organizations/${organizationId}/workspaces/directory`
  )
  url.searchParams.set('group', 'inactive')
  url.searchParams.set('limit', '100')
  const response = await (listDirectory as Handler)(new NextRequest(url), {
    params: Promise.resolve({ id: organizationId }),
  })
  return { status: response.status, body: await response.json() }
}

async function inactiveNames(): Promise<string[]> {
  const { body } = await inactive()
  return body.workspaces.map(({ name }: { name: string }) => name).sort()
}

function visit(key: ScenarioKey, userId: string, visitedAt: Date) {
  return { workspaceId: ids[key], userId, visitedAt }
}

function workflowRow(key: ScenarioKey, fields: Partial<typeof workflow.$inferInsert> = {}) {
  const now = new Date()
  return {
    id: generateId(),
    userId: ownerId,
    workspaceId: ids[key],
    name: `Workflow ${generateId()}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    ...fields,
  }
}

function rollupCell(key: ScenarioKey, bucketStart: Date, runs: number) {
  bucketStart.setUTCMinutes(0, 0, 0)
  return {
    workspaceId: ids[key],
    bucketStart,
    workflowId: '',
    trigger: 'schedule',
    runs,
    completed: runs,
    failed: 0,
    cancelled: 0,
    inFlight: 0,
    durationSumMs: 0,
    durationCount: 0,
  }
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id, index) => ({
      id,
      name: `Inactive person ${index}`,
      email: `${id}@inactive-workspaces.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'Inactive workspaces',
    slug: organizationId,
    memberWorkspacesEnabled: true,
  })
  await db.insert(member).values(
    [
      { userId: ownerId, role: 'owner' },
      { userId: adminId, role: 'admin' },
      { userId: memberId, role: 'member' },
      { userId: openedMemberId, role: 'member' },
      { userId: collaboratorId, role: 'member' },
      { userId: ungrantedMemberId, role: 'member' },
    ].map((row) => ({ id: generateId(), organizationId, ...row }))
  )
  await db
    .insert(project)
    .values(workspaceIds.map((id) => ({ id, name: 'Inactive', ownerId, organizationId })))
  await db.insert(workspace).values(
    (Object.entries(scenarios) as [ScenarioKey, Scenario][]).map(([key, scenario]) => ({
      id: ids[key],
      name: scenario.name,
      /** A member workspace's owner row can differ from its member, who is who it belongs to. */
      ownerId,
      memberUserId: scenario.memberUserId,
      retiredAt: scenario.retiredAt,
      archivedAt: scenario.archivedAt,
      storageUsedBytes: scenario.storageUsedBytes ?? 0,
      lastRunAt: scenario.lastRunAt,
      projectId: ids[key],
      organizationId,
      billedAccountUserId: ownerId,
      workspaceMode: 'organization' as const,
      createdAt: scenario.createdAt ?? daysAgo(200),
    }))
  )
  await db.insert(permissions).values([
    ...(Object.entries(scenarios) as [ScenarioKey, Scenario][])
      .filter(([key]) => key !== 'memberVisitedRecently')
      .map(([key, scenario]) => ({
        id: generateId(),
        userId: scenario.memberUserId ?? ownerId,
        entityType: 'workspace',
        entityId: ids[key],
        permissionType: 'admin' as const,
      })),
    {
      id: generateId(),
      userId: collaboratorId,
      entityType: 'workspace',
      entityId: ids.idle,
      permissionType: 'write' as const,
    },
  ])
  await db.insert(workspaceVisit).values([
    visit('idle', ownerId, daysAgo(150)),
    visit('idle', collaboratorId, daysAgo(140)),
    /** An admin's look without an explicit grant is newer, and does not count. */
    visit('idle', adminId, daysAgo(2)),
    visit('visited89', ownerId, daysAgo(89)),
    visit('visited91', ownerId, daysAgo(91)),
    visit('adminGlance', adminId, daysAgo(5)),
    visit('neverOpened', adminId, daysAgo(150)),
    visit('memberOpened', openedMemberId, daysAgo(120)),
    visit('memberVisitedRecently', ungrantedMemberId, daysAgo(10)),
    visit('retired', leaverId, daysAgo(150)),
  ])
  await db
    .insert(workflow)
    .values([
      workflowRow('idle', { isDeployed: true, lastRunAt: daysAgo(120) }),
      workflowRow('idle', { isDeployed: true, archivedAt: daysAgo(150), lastRunAt: daysAgo(160) }),
      workflowRow('idle'),
      workflowRow('ran89', { lastRunAt: daysAgo(89) }),
      workflowRow('ran91', { lastRunAt: daysAgo(91) }),
      workflowRow('archivedWorkflowRan', { archivedAt: daysAgo(3), lastRunAt: daysAgo(10) }),
    ])
  await db
    .insert(workflowActivityHourly)
    .values([
      rollupCell('idle', daysAgo(100), 3),
      rollupCell('rolledUp89', daysAgo(89), 1),
      rollupCell('rolledUp91', daysAgo(91), 1),
      rollupCell('rolledUpEmpty', daysAgo(10), 0),
      rollupCell('rolledUpCutoffHour', daysAgo(90), 1),
    ])
}, 60_000)

afterAll(async () => {
  await db
    .delete(workflowActivityHourly)
    .where(inArray(workflowActivityHourly.workspaceId, workspaceIds))
  await db.delete(workspace).where(inArray(workspace.id, workspaceIds))
  await db.delete(project).where(inArray(project.id, workspaceIds))
  await db.delete(member).where(eq(member.organizationId, organizationId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, userIds))
}, 60_000)

describe('inactive workspaces in the organization directory', () => {
  it('lists exactly the workspaces with no counted visit and no run in 90 days', async () => {
    expect(await inactiveNames()).toEqual(
      [
        scenarios.idle,
        scenarios.visited91,
        scenarios.ran91,
        scenarios.rolledUp91,
        scenarios.rolledUpEmpty,
        scenarios.adminGlance,
        scenarios.memberOpened,
      ]
        .map(({ name }) => name)
        .sort()
    )
  })

  it('keeps a workspace visited or run within 90 days out of the list, down to 89 days ago', async () => {
    const names = await inactiveNames()
    expect(names).not.toContain(scenarios.visited89.name)
    expect(names).not.toContain(scenarios.ran89.name)
    expect(names).not.toContain(scenarios.rolledUp89.name)
    expect(names).not.toContain(scenarios.archivedWorkflowRan.name)
    expect(names).not.toContain(scenarios.memberVisitedRecently.name)
    expect(names).not.toContain(scenarios.stampedRun.name)
    expect(names).not.toContain(scenarios.rolledUpCutoffHour.name)
  })

  it('leaves out archived, retired, recently created, and never-opened member workspaces', async () => {
    const names = await inactiveNames()
    expect(names).not.toContain(scenarios.archived.name)
    expect(names).not.toContain(scenarios.retired.name)
    expect(names).not.toContain(scenarios.recent.name)
    expect(names).not.toContain(scenarios.neverOpened.name)
  })

  it('shows the owner, kind, last visit, last run, members, storage and deployments', async () => {
    const { body } = await inactive()
    const byId = new Map(body.workspaces.map((row: { id: string }) => [row.id, row] as const))
    const lastRolledUpHour = daysAgo(100)
    lastRolledUpHour.setUTCMinutes(0, 0, 0)
    expect(byId.get(ids.idle)).toMatchObject({
      kind: 'team',
      activity: {
        owner: { userId: ownerId, name: 'Inactive person 0' },
        memberCount: 2,
        storageBytes: 4096,
        deployedWorkflowCount: 1,
      },
    })
    const idle = byId.get(ids.idle) as {
      activity: { lastVisitAt: string; lastRunAt: string }
    }
    /** The collaborator's visit, not the admin's newer one. */
    expect(Date.now() - Date.parse(idle.activity.lastVisitAt)).toBeGreaterThan(139 * DAY_MS)
    expect(Date.now() - Date.parse(idle.activity.lastVisitAt)).toBeLessThan(141 * DAY_MS)
    /** The rollup's hour beats the older `last_run_at` and workspace stamp. */
    expect(idle.activity.lastRunAt).toBe(lastRolledUpHour.toISOString())

    expect(byId.get(ids.memberOpened)).toMatchObject({
      kind: 'member',
      activity: { owner: { userId: openedMemberId }, memberCount: 1, deployedWorkflowCount: 0 },
    })
    expect(byId.get(ids.adminGlance)).toMatchObject({
      activity: { lastVisitAt: null, lastRunAt: null },
    })
    const visited91 = byId.get(ids.visited91) as { activity: { lastRunAt: string } }
    /** The workspace's own stamp, with no workflow or rollup behind it. */
    expect(visited91.activity.lastRunAt).toBe(scenarios.visited91.lastRunAt.toISOString())
    const ran91 = byId.get(ids.ran91) as { activity: { lastRunAt: string } }
    expect(Date.now() - Date.parse(ran91.activity.lastRunAt)).toBeGreaterThan(90 * DAY_MS)
  })
})
