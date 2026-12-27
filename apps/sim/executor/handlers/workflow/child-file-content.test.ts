/**
 * A workflow called through a Workflow block runs on the real engine here: the handler builds the
 * child executor, the child's block executor hydrates file outputs, and its reference resolver
 * hands them to the next block. Only the child's stored definition, the code sandbox, and the
 * file store are replaced.
 */
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createSerializedBlock } from '@sim/testing/factories/serialized-block.factory'
import { authInternalMock } from '@sim/testing/mocks/auth-internal.mock'
import {
  internalWorkflowsReadDefinitionMock,
  internalWorkflowsReadDefinitionMockFns,
} from '@sim/testing/mocks/internal-workflows-read-definition.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FunctionBlock } from '@/blocks/blocks/function'
import { StartTriggerBlock } from '@/blocks/blocks/start_trigger'
import { getBlock } from '@/blocks/registry'
import { BlockType } from '@/executor/constants'
import { WorkflowBlockHandler } from '@/executor/handlers/workflow/handler'
import type { ExecutionContext } from '@/executor/types'
import type { SerializedBlock } from '@/serializer/types'

const FILE_BYTES = 'forty-two bytes of a file the child read!\n'
const FILE_BASE64 = Buffer.from(FILE_BYTES).toString('base64')
const childFile = {
  id: 'file-1',
  name: 'report.txt',
  key: 'workspace/workspace-1/report.txt',
  url: '/api/files/serve/workspace%2Fworkspace-1%2Freport.txt',
  size: Buffer.byteLength(FILE_BYTES),
  type: 'text/plain',
  context: 'workspace',
}

vi.mock('@/tools', () => toolsMock)
vi.mock('@/lib/auth/internal', () => authInternalMock)
vi.mock('@/lib/internal/workflows/read-definition', () => internalWorkflowsReadDefinitionMock)
vi.mock('@/lib/logs/execution/snapshot/service', () => ({
  snapshotService: {
    resolveSnapshot: async () => ({
      id: 'snapshot-1',
      workflowId: 'child-workflow',
      stateHash: 'h',
    }),
  },
}))
/** The file store: access is granted, and a read returns the stored bytes. */
vi.mock(import('@/lib/execution/payloads/materialization.server'), async (importOriginal) => ({
  ...(await importOriginal()),
  assertUserFileContentAccess: async () => {},
  readUserFileContentWithContributors: async () => ({ content: FILE_BASE64 }),
}))

function childBlock(id: string, type: string, name: string, values: Record<string, string>) {
  return {
    id,
    type,
    name,
    enabled: true,
    position: { x: 0, y: 0 },
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(values).map(([subBlockId, value]) => [
        subBlockId,
        { id: subBlockId, type: 'code', value },
      ])
    ),
  }
}

const callChild = createSerializedBlock({
  id: 'call-child',
  type: BlockType.WORKFLOW,
  name: 'Call Child',
}) as SerializedBlock

function invokingRun(fileContent: Partial<ExecutionContext>): ExecutionContext {
  const principal = createSessionPrincipal({ userId: 'user-1' })
  return {
    workflowId: 'parent-workflow',
    workspaceId: 'workspace-1',
    executionId: 'parent-execution',
    userId: 'user-1',
    principal,
    executorDelegationOrigin: {
      subjectUserId: 'user-1',
      workflowId: 'parent-workflow',
      executionId: 'parent-execution',
      principal,
      currentWorkflow: { workflowId: 'parent-workflow', mode: 'draft' },
    },
    blockStates: new Map(),
    blockLogs: [],
    metadata: { duration: 0, principal },
    environmentVariables: {},
    decisions: { router: new Map(), condition: new Map() },
    loopExecutions: new Map(),
    executedBlocks: new Set(),
    activeExecutionPath: new Set(),
    completedLoops: new Set(),
    workflow: { version: '1.0', blocks: [], connections: [], loops: {} },
    ...fileContent,
  } as ExecutionContext
}

/** What the child's second block handed its sandbox, as text. */
async function whatUseReceived(fileContent: Partial<ExecutionContext>): Promise<string> {
  const sandboxCalls: unknown[] = []
  toolsMockFns.mockExecuteTool.mockImplementation(async (_toolId: string, params: unknown) => {
    sandboxCalls.push(params)
    return { success: true, output: { result: sandboxCalls.length === 1 ? childFile : 'done' } }
  })

  await new WorkflowBlockHandler().execute(invokingRun(fileContent), callChild, {
    workflowId: 'child-workflow',
  })

  expect(sandboxCalls).toHaveLength(2)
  return JSON.stringify(sandboxCalls[1])
}

describe("a called workflow's file content", () => {
  beforeAll(() => {
    const configs: Record<string, unknown> = {
      start_trigger: StartTriggerBlock,
      function: FunctionBlock,
    }
    vi.mocked(getBlock).mockImplementation(((type: string) => configs[type]) as typeof getBlock)
  })

  beforeEach(() => {
    toolsMockFns.mockExecuteTool.mockReset()
    internalWorkflowsReadDefinitionMockFns.mockReadWorkflowDefinitionAsExecutor.mockResolvedValue({
      workflow: { id: 'child-workflow', name: 'Read Report', workspaceId: 'workspace-1' },
      workspaceId: 'workspace-1',
      state: {
        blocks: {
          start: childBlock('start', 'start_trigger', 'Start', {}),
          read: childBlock('read', 'function', 'Read', { code: 'return file' }),
          use: childBlock('use', 'function', 'Use', { code: 'return <read.result>' }),
        },
        edges: [
          { id: 'start-read', source: 'start', target: 'read' },
          { id: 'read-use', source: 'read', target: 'use' },
        ],
        loops: {},
        parallels: {},
      },
    })
  })

  it("reaches the child's next block when the invoking run includes file content", async () => {
    const received = await whatUseReceived({ includeFileBase64: true, base64MaxBytes: 5_000_000 })

    expect(received).toContain(childFile.key)
    expect(received).toContain(FILE_BASE64)
  })

  it("stays out of the child when the file is over the invoking run's size limit", async () => {
    const received = await whatUseReceived({
      includeFileBase64: true,
      base64MaxBytes: childFile.size - 1,
    })

    expect(received).toContain(childFile.key)
    expect(received).not.toContain(FILE_BASE64)
  })

  it('stays out of the child when the invoking run leaves file content out', async () => {
    // Turning it on for every child would load each file's bytes on webhook-started runs too.
    const received = await whatUseReceived({ includeFileBase64: false })

    expect(received).toContain(childFile.key)
    expect(received).not.toContain(FILE_BASE64)
  })
})
