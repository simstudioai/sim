/**
 * Tests for schedule deploy utilities
 */
import { dbChainMockFns, flattenMockConditions, resetDbChainMock, schemaMock } from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockGetProtectedDeploymentVersionId, mockIsDeploymentOperationCurrent } = vi.hoisted(
  () => ({
    mockGetProtectedDeploymentVersionId: vi.fn(),
    mockIsDeploymentOperationCurrent: vi.fn(),
  })
)

vi.mock('@/lib/webhooks/deploy', () => ({
  cleanupWebhooksForWorkflow: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/workflows/persistence/deployment-operations', () => ({
  getProtectedDeploymentVersionId: mockGetProtectedDeploymentVersionId,
  isDeploymentOperationCurrent: mockIsDeploymentOperationCurrent,
  setDeploymentTxTimeouts: vi.fn(),
}))

import { createSchedulesForDeploy, deleteInactiveDeploymentSchedules } from './deploy'
import type { BlockState } from './utils'
import { findScheduleBlocks } from './validation'

describe('findScheduleBlocks', () => {
  it('should exclude disabled schedule blocks', () => {
    const blocks: Record<string, BlockState> = {
      'block-1': { id: 'block-1', type: 'schedule', enabled: true, subBlocks: {} } as BlockState,
      'block-2': { id: 'block-2', type: 'schedule', enabled: false, subBlocks: {} } as BlockState,
      'block-3': { id: 'block-3', type: 'schedule', subBlocks: {} } as BlockState,
    }

    const result = findScheduleBlocks(blocks)

    expect(result.map((b) => b.id)).toEqual(['block-1', 'block-3'])
  })
})

describe('createSchedulesForDeploy', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('should return error for invalid schedule block', async () => {
    const blocks: Record<string, BlockState> = {
      'block-1': {
        id: 'block-1',
        type: 'schedule',
        subBlocks: {
          scheduleType: { value: 'daily' },
          dailyTime: { value: '' },
        },
      } as BlockState,
    }

    const result = await createSchedulesForDeploy('workflow-1', blocks)

    expect(result.success).toBe(false)
    expect(result.error).toBe('Time is required for daily schedules')
    expect(dbChainMockFns.transaction).not.toHaveBeenCalled()
  })
})

describe('deleteInactiveDeploymentSchedules', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockIsDeploymentOperationCurrent.mockResolvedValue(true)
    mockGetProtectedDeploymentVersionId.mockResolvedValue(null)
  })

  it('deletes every schedule owned by an inactive version in one statement', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'schedule-1' }, { id: 'schedule-2' }])

    await expect(deleteInactiveDeploymentSchedules({ workflowId: 'workflow-1' })).resolves.toEqual({
      status: 'deleted',
      count: 2,
    })

    expect(dbChainMockFns.delete).toHaveBeenCalledTimes(1)
    const conditions = flattenMockConditions(dbChainMockFns.where.mock.calls.at(-1)?.[0])
    expect(conditions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'inArray',
          column: schemaMock.workflowSchedule.deploymentVersionId,
        }),
        expect.objectContaining({ type: 'isNull', column: schemaMock.workflowSchedule.archivedAt }),
      ])
    )
    expect(conditions).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'ne' })])
    )
  })

  it('shields the version an in-flight operation is preparing', async () => {
    mockGetProtectedDeploymentVersionId.mockResolvedValue('version-3')

    await deleteInactiveDeploymentSchedules({ workflowId: 'workflow-1' })

    const conditions = flattenMockConditions(dbChainMockFns.where.mock.calls.at(-1)?.[0])
    expect(conditions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'ne',
          left: schemaMock.workflowSchedule.deploymentVersionId,
          right: 'version-3',
        }),
      ])
    )
  })

  it('deletes nothing once a newer operation owns the workflow', async () => {
    mockIsDeploymentOperationCurrent.mockResolvedValue(false)

    await expect(
      deleteInactiveDeploymentSchedules({
        workflowId: 'workflow-1',
        operationFence: { workflowId: 'workflow-1', operationId: 'operation-1', generation: 2 },
      })
    ).resolves.toEqual({ status: 'superseded' })

    expect(dbChainMockFns.delete).not.toHaveBeenCalled()
  })
})
