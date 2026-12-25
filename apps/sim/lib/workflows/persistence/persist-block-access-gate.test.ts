/**
 * The gate lives on the shared write rather than at each door, so this is where
 * it is proved: `saveWorkflowToNormalizedTables` is the one primitive every
 * normalized-table write funnels through, and the assertions below are about
 * the primitive, not about any caller that happens to reach it.
 */
import {
  dbChainMock,
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  resetDbChainMock,
  resetPermissionGroupScopeMock,
} from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson, NO_PERSON } from '@/lib/permission-groups/governed-subject'

const mocks = vi.hoisted(() => ({
  saveRaw: vi.fn(),
  lock: vi.fn(),
}))

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@sim/workflow-persistence/save', () => ({
  saveWorkflowToNormalizedTables: mocks.saveRaw,
}))

import { OrchestrationError } from '@/lib/core/orchestration/types'
import { saveWorkflowToNormalizedTables } from '@/lib/workflows/persistence/utils'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

function stateWith(type: string): WorkflowState {
  return {
    blocks: {
      'block-1': {
        id: 'block-1',
        type,
        name: 'Block',
        position: { x: 0, y: 0 },
        subBlocks: {},
        outputs: {},
        enabled: true,
      },
    },
    edges: [],
    loops: {},
    parallels: {},
  } as unknown as WorkflowState
}

const GOVERNED = { workspaceId: 'workspace-1', subject: authenticatedPerson('user-1') }

describe('saveWorkflowToNormalizedTables permission-group gate', () => {
  beforeEach(() => {
    resetDbChainMock()
    resetPermissionGroupScopeMock()
    mocks.saveRaw.mockResolvedValue({ success: true })
  })

  it('refuses a block type the governed subject’s allowlist withholds, before any write', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      allowedIntegrations: ['slack'],
    })

    await expect(
      saveWorkflowToNormalizedTables('workflow-1', stateWith('gmail'), GOVERNED)
    ).rejects.toMatchObject({
      name: 'OrchestrationError',
      code: 'forbidden',
      message: expect.stringContaining('gmail'),
    })
    expect(mocks.saveRaw).not.toHaveBeenCalled()
  })

  /**
   * A platform write (a run, a revert, a fork copy) passes no workspace, and no group governs it.
   * An authoring write with no person, such as a workspace API key, follows the workspace's group
   * alone.
   */
  it.each([
    ['writes for a platform caller', null, true],
    ['refuses an authoring write with no person', 'workspace-1', false],
  ] as const)(
    '%s when the workspace withholds the block type',
    async (_label, workspaceId, writes) => {
      permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
        allowedIntegrations: ['slack'],
      })

      const saved = saveWorkflowToNormalizedTables(
        'workflow-1',
        stateWith('gmail'),
        { workspaceId, subject: NO_PERSON },
        dbChainMock.db
      )

      if (writes) {
        await expect(saved).resolves.toMatchObject({ success: true })
        expect(mocks.saveRaw).toHaveBeenCalled()
        expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).not.toHaveBeenCalled()
      } else {
        await expect(saved).rejects.toMatchObject({ code: 'forbidden' })
        expect(mocks.saveRaw).not.toHaveBeenCalled()
        expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).toHaveBeenCalledWith(
          NO_PERSON,
          'workspace-1',
          undefined
        )
      }
    }
  )

  /**
   * The refusal must not be folded into the `{ success: false }` union: every
   * caller renders that as a 500, and this one is a 403.
   */
  it('throws the refusal rather than returning it, on the external-transaction path too', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      allowedIntegrations: ['slack'],
    })

    const thrown = await saveWorkflowToNormalizedTables(
      'workflow-1',
      stateWith('gmail'),
      GOVERNED,
      dbChainMock.db
    ).catch((error: unknown) => error)

    expect(thrown).toBeInstanceOf(OrchestrationError)
    expect(mocks.saveRaw).not.toHaveBeenCalled()
  })
})
