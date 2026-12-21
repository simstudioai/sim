import { workflowExecutionSnapshots } from '@sim/db/schema'
import { createBlock } from '@sim/testing/factories/block.factory'
import { createEdge } from '@sim/testing/factories/edge.factory'
import { createExecutionContext } from '@sim/testing/factories/execution.factory'
import { createWorkspaceApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import {
  createSerializedBlock,
  createSerializedWorkflow,
} from '@sim/testing/factories/serialized-block.factory'
import { createWorkflowState } from '@sim/testing/factories/workflow.factory'
import { queueTableRows, resetDbChainMock } from '@sim/testing/mocks/database.mock'
import {
  internalWorkflowsReadDefinitionMock,
  internalWorkflowsReadDefinitionMockFns,
} from '@sim/testing/mocks/internal-workflows-read-definition.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { getUserPermissionConfig } from '@/lib/permission-groups/resolve.server'
import { getBlock } from '@/blocks/registry'
import { Executor } from '@/executor'
import { BlockType } from '@/executor/constants'
import type { ContextExtensions } from '@/executor/execution/types'
import type { ExecutionContext, ExecutorDelegationOrigin } from '@/executor/types'
import { executeTool } from '@/tools'
import { tools } from '@/tools/registry'
import { workflowExecutorTool } from '@/tools/workflow/executor'

vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/internal/workflows/read-definition', () => internalWorkflowsReadDefinitionMock)

const { mockGetUserPermissionConfig } = permissionGroupsResolveMockFns
const { mockReadWorkflowDefinitionAsExecutor } = internalWorkflowsReadDefinitionMockFns

/**
 * A table cell dispatched by a workspace API key: the run's actor is the
 * workspace's billing owner, and the person its group gates apply to is the
 * member who asked.
 */
const WORKSPACE_ID = 'workspace-1'
const BILLING_OWNER = 'workspace-billing-owner'
const REQUESTING_MEMBER = 'requesting-member'

/** A group that lets a workflow call other workflows and nothing else. */
const CALLS_ONLY = { allowedIntegrations: [BlockType.WORKFLOW_INPUT] }

/** The person a run gates on, and whether their access grants count. */
type GovernedSubject = NonNullable<ContextExtensions['inheritedGovernedSubject']>

const DENIED = `Integration "${BlockType.RESPONSE}" is not allowed based on your permission group settings`

/** Just enough of each block's config for the Serializer to load a called workflow. */
const BLOCK_CONFIGS: Record<string, unknown> = {
  [BlockType.STARTER]: { subBlocks: [], tools: { access: [] } },
  [BlockType.WORKFLOW_INPUT]: {
    subBlocks: [{ id: 'workflowId' }],
    tools: { access: ['workflow_executor'] },
  },
  [BlockType.RESPONSE]: { subBlocks: [], tools: { access: [] } },
}

/** A stored workflow `Start → block`, in the shape a workflow read returns. */
function storedWorkflow(workflowId: string, block: ReturnType<typeof createBlock>) {
  return {
    workflow: { id: workflowId, name: workflowId, variables: {} },
    workspaceId: WORKSPACE_ID,
    state: createWorkflowState({
      blocks: { start: createBlock({ id: 'start', type: BlockType.STARTER }), [block.id]: block },
      edges: [createEdge({ source: 'start', target: block.id })],
    }),
  }
}

/** The called workflows: `child` replies; `middle` calls `child`. */
const STORED: Record<string, ReturnType<typeof storedWorkflow>> = {
  child: storedWorkflow('child', createBlock({ id: 'reply', type: BlockType.RESPONSE })),
  middle: storedWorkflow(
    'middle',
    createBlock({
      id: 'call',
      type: BlockType.WORKFLOW_INPUT,
      subBlocks: { workflowId: { id: 'workflowId', value: 'child' } },
    })
  ),
}

const principal = createWorkspaceApiKeyPrincipal({ workspaceId: WORKSPACE_ID })
const delegationOrigin: ExecutorDelegationOrigin = {
  workflowId: 'parent',
  executionId: 'parent-execution',
  principal,
  currentWorkflow: { workflowId: 'parent', mode: 'draft' },
}

/**
 * Runs `Start → Workflow block` calling `calledWorkflowId` through the real
 * engine, handlers and permission gates, as a table cell's run that declares
 * its governed person.
 */
function runCallingWorkflow(calledWorkflowId: string, subject: GovernedSubject) {
  return new Executor({
    workflow: createSerializedWorkflow(
      [
        createSerializedBlock({ id: 'start', type: BlockType.STARTER }),
        createSerializedBlock({
          id: 'call',
          type: BlockType.WORKFLOW_INPUT,
          params: { workflowId: calledWorkflowId },
        }),
      ],
      [{ source: 'start', target: 'call' }]
    ),
    contextExtensions: {
      workspaceId: WORKSPACE_ID,
      executionId: 'parent-execution',
      userId: BILLING_OWNER,
      principal,
      executorDelegationOrigin: delegationOrigin,
      metadata: {
        requestId: 'request-1',
        executionId: 'parent-execution',
        workflowId: 'parent',
        workspaceId: WORKSPACE_ID,
        userId: BILLING_OWNER,
        ...subject,
        principal,
        triggerType: 'table',
        useDraftState: true,
        startTime: new Date().toISOString(),
      },
    },
  }).execute('parent')
}

/** Runs `child` as an Agent block's workflow tool, from the same table cell's run. */
async function runAgentWorkflowTool(subject: GovernedSubject) {
  const ctx = createExecutionContext({ workflowId: 'parent', executionId: 'parent-execution' })
  const result = await executeTool(
    'workflow_executor',
    { workflowId: 'child', inputMapping: {} },
    {
      executionContext: {
        ...ctx,
        workspaceId: WORKSPACE_ID,
        userId: BILLING_OWNER,
        principal,
        executorDelegationOrigin: delegationOrigin,
        metadata: { ...ctx.metadata, ...subject, principal },
      } as unknown as ExecutionContext,
    }
  )
  if (!result.success) throw new Error(result.error)
  return result
}

/** Gives one person a group; everyone else has none. */
function giveGroup(userId: string, config: Record<string, unknown>) {
  mockGetUserPermissionConfig.mockImplementation(async (subject: unknown) =>
    subject === userId ? config : null
  )
}

beforeAll(() => {
  ;(getBlock as Mock).mockImplementation((type: string) => BLOCK_CONFIGS[type])
  ;(tools as Record<string, unknown>).workflow_executor = workflowExecutorTool
})

beforeEach(() => {
  resetDbChainMock()
  mockGetUserPermissionConfig.mockReset()
  mockReadWorkflowDefinitionAsExecutor.mockImplementation(async ({ workflowId }) => {
    // Every called workflow's snapshot is already stored, so its run finds the row.
    queueTableRows(workflowExecutionSnapshots, [{ id: `snapshot-${workflowId}` }])
    return STORED[workflowId]
  })
})

/**
 * A called workflow used to lose the run's governed person and gate on the
 * run's actor, who for a table cell can be the workspace's billing owner.
 */
describe.each([
  ['a workflow the run calls', (subject: GovernedSubject) => runCallingWorkflow('child', subject)],
  [
    'a workflow called by one the run calls',
    (subject: GovernedSubject) => runCallingWorkflow('middle', subject),
  ],
  ['a workflow an Agent calls as a tool', runAgentWorkflowTool],
])('%s', (_path, run) => {
  it('applies the governed person’s group, not the actor’s', async () => {
    giveGroup(REQUESTING_MEMBER, CALLS_ONLY)

    await expect(run({ capabilityGovernedUserId: REQUESTING_MEMBER })).rejects.toThrow(DENIED)
  })

  it('counts the governed person’s grants when the run counts them', async () => {
    // Their group allows only calls; a grant of theirs adds the reply block.
    vi.mocked(getUserPermissionConfig).mockImplementation(async (subject, _workspaceId, options) =>
      subject === REQUESTING_MEMBER
        ? {
            ...DEFAULT_PERMISSION_GROUP_CONFIG,
            allowedIntegrations: [
              BlockType.WORKFLOW_INPUT,
              ...(options.grants ? [BlockType.RESPONSE] : []),
            ],
          }
        : null
    )

    await expect(
      run({ capabilityGovernedUserId: REQUESTING_MEMBER, capabilityGovernedHoldsGrants: true })
    ).resolves.toMatchObject({ success: true })
  })

  it('applies no group when the run has no governed person', async () => {
    giveGroup(BILLING_OWNER, CALLS_ONLY)

    await expect(run({ capabilityGovernedUserId: null })).resolves.toMatchObject({
      success: true,
    })
  })
})
