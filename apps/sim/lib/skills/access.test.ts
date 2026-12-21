import { dbChainMockFns } from '@sim/testing/mocks/database.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { dbState, makeChain } = vi.hoisted(() => {
  const state = { results: [] as unknown[][] }
  const chainFactory = () => {
    const resolve = () => Promise.resolve(state.results.shift() ?? [])
    const chain: any = {}
    chain.from = vi.fn(() => chain)
    chain.innerJoin = vi.fn(() => chain)
    chain.where = vi.fn(() => chain)
    chain.set = vi.fn(() => chain)
    chain.limit = vi.fn(() => resolve())
    chain.returning = vi.fn(() => resolve())
    chain.then = (onFulfilled: any, onRejected: any) => resolve().then(onFulfilled, onRejected)
    return chain
  }
  return { dbState: state, makeChain: chainFactory }
})

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

import {
  getEditableSkillIds,
  getSkillActorContext,
  removeWorkspaceSkillMembershipsTx,
} from '@/lib/skills/access'

const { mockCheckWorkspaceAccess } = permissionsMockFns
const dbMock = { select: dbChainMockFns.select, update: dbChainMockFns.update }
dbMock.select.mockImplementation(() => makeChain())
dbMock.update.mockImplementation(() => makeChain())

const wsAdmin = { hasAccess: true, canWrite: true, canAdmin: true, workspace: { id: 'ws' } }
const wsWrite = { hasAccess: true, canWrite: true, canAdmin: false, workspace: { id: 'ws' } }
const wsRead = { hasAccess: true, canWrite: false, canAdmin: false, workspace: { id: 'ws' } }
const wsNone = { hasAccess: false, canWrite: false, canAdmin: false, workspace: null }

beforeEach(() => {
  dbState.results = []
})

describe('getSkillActorContext', () => {
  it('grants edit access from an explicit editor row', async () => {
    dbState.results = [[{ id: 's1', workspaceId: 'ws' }], [{ id: 'row-1' }]]
    mockCheckWorkspaceAccess.mockResolvedValue(wsRead)

    const ctx = await getSkillActorContext('s1', 'user1')

    expect(ctx.hasWorkspaceAccess).toBe(true)
    expect(ctx.canEdit).toBe(true)
  })

  it('derives edit access from workspace admin without any rows', async () => {
    dbState.results = [[{ id: 's1', workspaceId: 'ws' }], []]
    mockCheckWorkspaceAccess.mockResolvedValue(wsAdmin)

    const ctx = await getSkillActorContext('s1', 'admin-user')

    expect(ctx.canEdit).toBe(true)
  })

  it('lets rowless workspace members see but not edit', async () => {
    dbState.results = [[{ id: 's1', workspaceId: 'ws' }], []]
    mockCheckWorkspaceAccess.mockResolvedValue(wsWrite)

    const ctx = await getSkillActorContext('s1', 'writer')

    expect(ctx.hasWorkspaceAccess).toBe(true)
    expect(ctx.canEdit).toBe(false)
  })

  it('denies everything without workspace access, even with an editor row', async () => {
    dbState.results = [[{ id: 's1', workspaceId: 'ws' }], [{ id: 'row-1' }]]
    mockCheckWorkspaceAccess.mockResolvedValue(wsNone)

    const ctx = await getSkillActorContext('s1', 'outsider')

    expect(ctx.hasWorkspaceAccess).toBe(false)
    expect(ctx.canEdit).toBe(false)
  })

  it('returns an empty context when the skill does not exist', async () => {
    dbState.results = [[]]

    const ctx = await getSkillActorContext('missing', 'user1')

    expect(ctx.skill).toBeNull()
    expect(ctx.hasWorkspaceAccess).toBe(false)
    expect(ctx.canEdit).toBe(false)
    expect(mockCheckWorkspaceAccess).not.toHaveBeenCalled()
  })
})

describe('getEditableSkillIds', () => {
  it('collects the editor rows from one workspace-scoped scan', async () => {
    dbState.results = [[{ skillId: 's-mine' }, { skillId: 's-also-mine' }]]
    mockCheckWorkspaceAccess.mockResolvedValue(wsRead)

    const access = await getEditableSkillIds('ws', 'user1')

    expect(access.canAdminWorkspace).toBe(false)
    expect(access.editorSkillIds).toEqual(new Set(['s-mine', 's-also-mine']))
  })

  it('flags workspace admins as editors of everything', async () => {
    dbState.results = [[]]
    mockCheckWorkspaceAccess.mockResolvedValue(wsAdmin)

    const access = await getEditableSkillIds('ws', 'admin-user')

    expect(access.canAdminWorkspace).toBe(true)
  })

  it('grants nothing without workspace access, even with editor rows', async () => {
    dbState.results = [[{ skillId: 's-mine' }]]
    mockCheckWorkspaceAccess.mockResolvedValue(wsNone)

    const access = await getEditableSkillIds('ws', 'outsider')

    expect(access.canAdminWorkspace).toBe(false)
    expect(access.editorSkillIds.size).toBe(0)
  })
})

describe('removeWorkspaceSkillMembershipsTx', () => {
  it('deletes every editor grant for the user in the workspaces and counts them', async () => {
    const { eq } = await import('drizzle-orm')
    dbState.results = [[{ id: 'm1' }, { id: 'm2' }]]
    const tx = { select: vi.fn(() => makeChain()), delete: vi.fn(() => makeChain()) }

    expect(await removeWorkspaceSkillMembershipsTx(tx as never, ['ws'], 'u')).toBe(2)
    expect(tx.delete).toHaveBeenCalledTimes(1)
    // Rows are plain editor grants — the delete has no status filter, so a
    // re-invited user starts with no edit rights until re-added.
    expect(vi.mocked(eq).mock.calls).toContainEqual(['skillMember.userId', 'u'])
    expect(vi.mocked(eq).mock.calls.some(([field]) => field === 'skillMember.status')).toBe(false)
  })
})
