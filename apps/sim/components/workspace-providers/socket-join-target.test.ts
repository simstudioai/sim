import { describe, expect, it } from 'vitest'
import {
  isSocketWorkflowVisible,
  releaseWorkflowRequest,
  type WorkflowRequest,
} from '@/components/workspace-providers/socket-join-target'

const request = (token: string, workflowId: string): WorkflowRequest => ({ token, workflowId })

describe('socket join target helpers', () => {
  it('rejects mismatched workflow visibility', () => {
    expect(
      isSocketWorkflowVisible({
        workflowId: 'workflow-other',
        requestedWorkflowId: 'workflow-requested',
      })
    ).toBe(false)
  })

  it('treats no requested room as nothing visible', () => {
    expect(isSocketWorkflowVisible({ workflowId: null, requestedWorkflowId: null })).toBe(false)
  })

  it('keeps the newer mount of a workflow on top when the older mount of it unmounts', () => {
    expect(
      releaseWorkflowRequest(
        [request('t1', 'workflow-a'), request('t2', 'workflow-b'), request('t3', 'workflow-a')],
        't1'
      )
    ).toEqual([request('t2', 'workflow-b'), request('t3', 'workflow-a')])
  })
})
