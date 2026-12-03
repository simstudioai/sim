import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockNotifyDeprecatedModelUsed } = vi.hoisted(() => ({
  mockNotifyDeprecatedModelUsed: vi.fn(),
}))

vi.mock('@/lib/workflows/notifications/deprecated-model', () => ({
  notifyDeprecatedModelUsed: (...args: unknown[]) => mockNotifyDeprecatedModelUsed(...args),
}))

import type { ExecutionContext } from '@/executor/types'
import { noticeDeprecatedModel } from '@/executor/utils/deprecated-model-notice'

const DEPRECATED_MODEL = 'claude-sonnet-4-0'

describe('noticeDeprecatedModel', () => {
  beforeEach(() => {
    mockNotifyDeprecatedModelUsed.mockReset().mockResolvedValue(undefined)
  })

  it('notifies when a live run calls a deprecated model', () => {
    noticeDeprecatedModel({ workflowId: 'wf-1' } as ExecutionContext, DEPRECATED_MODEL)

    expect(mockNotifyDeprecatedModelUsed).toHaveBeenCalledWith({
      workflowId: 'wf-1',
      model: DEPRECATED_MODEL,
    })
  })

  it('stays silent for a dry run or workflow test', () => {
    noticeDeprecatedModel(
      { workflowId: 'wf-1', sideEffects: {} } as ExecutionContext,
      DEPRECATED_MODEL
    )

    expect(mockNotifyDeprecatedModelUsed).not.toHaveBeenCalled()
  })

  it('stays silent for a current model', () => {
    noticeDeprecatedModel({ workflowId: 'wf-1' } as ExecutionContext, 'claude-sonnet-5-5')

    expect(mockNotifyDeprecatedModelUsed).not.toHaveBeenCalled()
  })
})
