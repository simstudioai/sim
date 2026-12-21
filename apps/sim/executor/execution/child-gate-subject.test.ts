import {
  createSerializedBlock,
  createSerializedWorkflow,
} from '@sim/testing/factories/serialized-block.factory'
import { describe, expect, it } from 'vitest'
import { Executor } from '@/executor'
import { BlockType } from '@/executor/constants'

/** A called workflow's own run, built by the real engine as a Workflow block builds it (SIM-1785). */
function runChild(inheritedGovernedSubject?: {
  capabilityGovernedUserId: string | null
  capabilityGovernedHoldsGrants: boolean
}) {
  return new Executor({
    workflow: createSerializedWorkflow([
      createSerializedBlock({ id: 'Start', name: 'Start', type: BlockType.STARTER }),
    ]),
    contextExtensions: {
      isChildExecution: true,
      executionId: 'child-execution',
      workspaceId: 'workspace-1',
      userId: 'billed-account',
      principal: {
        kind: 'system',
        serviceId: 'table',
        workspaceId: 'workspace-1',
        workflowId: 'w',
      },
      ...(inheritedGovernedSubject ? { inheritedGovernedSubject } : {}),
    },
  }).execute('child-workflow')
}

describe('a called workflow’s gate subject', () => {
  it('is the person its invoking run gates on, with their grants', async () => {
    const result = await runChild({
      capabilityGovernedUserId: 'editing-member',
      capabilityGovernedHoldsGrants: true,
    })

    expect(result.metadata).toMatchObject({
      capabilityGovernedUserId: 'editing-member',
      capabilityGovernedHoldsGrants: true,
    })
  })

  it('stays undeclared when the invoking run declared none', async () => {
    const result = await runChild()

    expect(result.metadata?.capabilityGovernedUserId).toBeUndefined()
  })
})
