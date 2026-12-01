import {
  createPersonalApiKeyPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import {
  workflowContextMock,
  workflowContextMockFns,
} from '@sim/testing/mocks/workflow-context.mock'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  executeService: vi.fn(),
  loadSourceState: vi.fn(),
  resolveOptions: vi.fn(),
  validateInput: vi.fn(),
}))

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@sim/workflow-persistence/subblocks', () => ({
  mergeSubblockStateWithValues: vi.fn((blocks) => blocks),
}))

vi.mock('@/lib/workflows/application/context', () => workflowContextMock)

vi.mock('@/lib/workflows/executor/execute-service', () => ({
  executeWorkflowService: mocks.executeService,
}))

vi.mock('@/lib/workflows/executor/execution-state', () => ({
  getExecutionStateForWorkflow: mocks.loadSourceState,
}))

vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

vi.mock('@/lib/workflows/triggers/run-options', () => ({
  resolveTriggerRunOptions: mocks.resolveOptions,
  validateTriggerInput: mocks.validateInput,
}))

import {
  executeManualWorkflowFromBlockOperation,
  executeManualWorkflowOperation,
} from '@/lib/workflows/application/execute-manual-workflow'

const mockLoadManualState = workflowsPersistenceUtilsMockFns.mockLoadWorkflowFromNormalizedTables

const mockPermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission
const mockResolveContext = workflowContextMockFns.mockResolveActiveWorkflowApplicationContext

const principal = createPersonalApiKeyPrincipal({ keyId: 'personal-key-1' })

const context = {
  workflowId: 'workflow-1',
  workflow: {
    id: 'workflow-1',
    userId: 'owner-1',
    workspaceId: 'workspace-1',
    variables: {},
  },
  workspaceId: 'workspace-1',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'billing-owner-1',
}

const baseInput = {
  workflowId: 'workflow-1',
  requestId: 'request-1',
  input: { event: 'created' },
  mode: 'sync' as const,
  requestHeaders: new Headers(),
}

const triggerOption = {
  triggerBlockId: 'trigger-1',
  blockName: 'Slack Trigger',
  triggerType: 'slack_webhook',
  mockPayload: { event: 'mock' },
}

describe('manual workflow execution application operations', () => {
  beforeEach(() => {
    mockResolveContext.mockResolvedValue(context)
    mockPermission.mockResolvedValue('write')
    mockLoadManualState.mockResolvedValue({
      blocks: { 'trigger-1': {}, 'agent-1': {} },
      edges: [],
    })
    mocks.resolveOptions.mockReturnValue([triggerOption])
    mocks.validateInput.mockReturnValue({ ok: true })
    mocks.executeService.mockResolvedValue({
      ok: true,
      executionId: 'run-1',
      workflowId: 'workflow-1',
      status: 'completed',
      aborted: null,
      output: {},
      error: null,
      hasResponseBlock: false,
    })
  })

  it('runs saved draft state as a scoped Copilot actor without substituting the owner', async () => {
    const delegated = {
      kind: 'delegated' as const,
      serviceId: 'copilot' as const,
      subjectUserId: 'copilot-actor',
      workspaceId: context.workspaceId,
      audience: 'sim:workflows',
      delegationId: 'cli-call',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    }
    await executeManualWorkflowOperation.execute({
      principal: delegated,
      input: { ...baseInput, sample: false, triggerBlockId: 'trigger-1' },
    })
    expect(mocks.executeService).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: delegated,
        userId: 'copilot-actor',
        workflowId: context.workflowId,
        useDraftState: true,
        triggerBlockId: 'trigger-1',
      })
    )
    const sourceSnapshot = {
      blockStates: {},
      executedBlocks: [],
      blockLogs: [],
      decisions: {},
      completedLoops: [],
      activeExecutionPath: [],
    }
    mocks.loadSourceState.mockResolvedValue(sourceSnapshot)
    await executeManualWorkflowFromBlockOperation.execute({
      principal: delegated,
      input: { ...baseInput, blockId: 'agent-1', sourceRunId: 'source-run' },
    })
    expect(mocks.executeService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        principal: delegated,
        userId: 'copilot-actor',
        runFromBlock: { startBlockId: 'agent-1', sourceSnapshot, sourceExecutionId: 'source-run' },
      })
    )
  })

  it('rejects wrong workspace, audience, expired delegation, and non-Copilot service', async () => {
    const base = {
      kind: 'delegated',
      serviceId: 'copilot',
      subjectUserId: 'actor',
      workspaceId: context.workspaceId,
      audience: 'sim:workflows',
      delegationId: 'call',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    } as const
    for (const principal of [
      { ...base, workspaceId: 'foreign' },
      { ...base, audience: 'sim:settings' },
      { ...base, expiresAt: new Date(0) },
      { ...base, serviceId: 'executor' },
    ]) {
      await expect(
        executeManualWorkflowOperation.execute({
          principal: principal as never,
          input: { ...baseInput, sample: false },
        })
      ).rejects.toThrow()
      await expect(
        executeManualWorkflowFromBlockOperation.execute({
          principal: principal as never,
          input: { ...baseInput, blockId: 'agent-1', sourceRunId: 'source-run' },
        })
      ).rejects.toThrow()
    }
    expect(mocks.executeService).not.toHaveBeenCalled()
    expect(mockLoadManualState).not.toHaveBeenCalled()
  })

  it('requires current write access for delegated manual execution', async () => {
    const principal = {
      kind: 'delegated',
      serviceId: 'copilot',
      subjectUserId: 'actor',
      workspaceId: context.workspaceId,
      audience: 'sim:workflows',
      delegationId: 'call',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    } as const
    mockPermission.mockResolvedValue('read')
    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false },
      })
    ).rejects.toThrow()
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('still refuses workspace API keys for manual block entry', async () => {
    await expect(
      executeManualWorkflowFromBlockOperation.execute({
        principal: createWorkspaceApiKeyPrincipal({
          workspaceId: context.workspaceId,
          keyId: 'workspace-key',
        }) as never,
        input: { ...baseInput, blockId: 'agent-1', sourceRunId: 'source-run' },
      })
    ).rejects.toThrow()
    expect(mockResolveContext).not.toHaveBeenCalled()
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('requires an explicit block id when the workflow has multiple runnable triggers', async () => {
    mocks.resolveOptions.mockReturnValue([
      triggerOption,
      { ...triggerOption, triggerBlockId: 'trigger-2', blockName: 'API Trigger' },
    ])

    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, triggerBlockId: undefined, sample: false },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('enters through a trigger named by its display name or reference key, not only its id', async () => {
    mocks.resolveOptions.mockReturnValue([
      triggerOption,
      { ...triggerOption, triggerBlockId: 'trigger-2', blockName: 'Nightly Digest' },
    ])

    for (const selector of ['Nightly Digest', 'nightlydigest']) {
      await executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, triggerBlockId: selector, sample: false },
      })
      expect(mocks.executeService).toHaveBeenLastCalledWith(
        expect.objectContaining({ triggerBlockId: 'trigger-2' })
      )
    }
  })

  it('refuses a trigger selector naming no runnable trigger, listing the triggers', async () => {
    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, triggerBlockId: 'Nightly', sample: false },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('Valid triggers: trigger-1 (Slack Trigger)'),
    })
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('rejects input combined with the sample payload before loading saved state', async () => {
    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: true },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(mockLoadManualState).not.toHaveBeenCalled()
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('fails before execution when trigger input is invalid', async () => {
    mocks.validateInput.mockReturnValueOnce({ ok: false, error: 'event payload is required' })

    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, input: undefined, sample: false },
      })
    ).rejects.toMatchObject({ code: 'validation', message: 'event payload is required' })
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('resolves the exact same-workflow source snapshot for a block entry', async () => {
    const sourceSnapshot = {
      blockStates: {},
      executedBlocks: [],
      blockLogs: [],
      decisions: {},
      completedLoops: [],
      activeExecutionPath: [],
    }
    mocks.loadSourceState.mockResolvedValueOnce(sourceSnapshot)

    await executeManualWorkflowFromBlockOperation.execute({
      principal,
      input: { ...baseInput, blockId: 'agent-1', sourceRunId: 'source-run-1' },
    })

    expect(mocks.executeService).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerType: 'manual',
        useDraftState: true,
        runFromBlock: {
          startBlockId: 'agent-1',
          sourceSnapshot,
          sourceExecutionId: 'source-run-1',
        },
      })
    )
  })

  it('rejects a block that is not in the current saved workflow before reading source state', async () => {
    await expect(
      executeManualWorkflowFromBlockOperation.execute({
        principal,
        input: { ...baseInput, blockId: 'missing', sourceRunId: 'source-run-1' },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(mocks.loadSourceState).not.toHaveBeenCalled()
  })

  it('rejects a stop block missing from the saved workflow before anything runs', async () => {
    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false, stopAfterBlockId: 'missing' },
      })
    ).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('not a block') })
    await expect(
      executeManualWorkflowFromBlockOperation.execute({
        principal,
        input: {
          ...baseInput,
          blockId: 'agent-1',
          sourceRunId: 'source-run-1',
          stopAfterBlockId: 'missing',
        },
      })
    ).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('not a block') })
    expect(mocks.loadSourceState).not.toHaveBeenCalled()
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('rejects a stop block nested in a loop or parallel, which the engine cannot stop on', async () => {
    mockLoadManualState.mockResolvedValue({
      blocks: {
        'trigger-1': {},
        'loop-1': { type: 'loop' },
        'agent-1': { data: { parentId: 'loop-1' } },
      },
      edges: [],
    })

    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false, stopAfterBlockId: 'agent-1' },
      })
    ).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('inside loop') })
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('rejects a stop block the run cannot reach from its entry, which would run everything', async () => {
    mockLoadManualState.mockResolvedValue({
      blocks: { 'trigger-1': {}, 'agent-1': {}, 'agent-2': {}, unconnected: {} },
      edges: [
        { source: 'trigger-1', target: 'agent-1' },
        { source: 'agent-1', target: 'agent-2' },
      ],
    })

    await expect(
      executeManualWorkflowFromBlockOperation.execute({
        principal,
        input: {
          ...baseInput,
          blockId: 'agent-2',
          sourceRunId: 'source-run-1',
          stopAfterBlockId: 'agent-1',
        },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('not reachable'),
    })
    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false, stopAfterBlockId: 'unconnected' },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('not reachable'),
    })
    expect(mocks.loadSourceState).not.toHaveBeenCalled()
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('rejects a disabled stop block, or one reached only through a disabled block', async () => {
    mockLoadManualState.mockResolvedValue({
      blocks: {
        'trigger-1': {},
        'agent-1': { enabled: false },
        'agent-2': {},
      },
      edges: [
        { source: 'trigger-1', target: 'agent-1' },
        { source: 'agent-1', target: 'agent-2' },
      ],
    })

    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false, stopAfterBlockId: 'agent-1' },
      })
    ).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('is disabled') })
    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false, stopAfterBlockId: 'agent-2' },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('not reachable'),
    })
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('resolves a stop or entry block named by its display name or reference key', async () => {
    mockLoadManualState.mockResolvedValue({
      blocks: {
        'trigger-1': { name: 'Lead in' },
        'agent-1': { name: 'Score lead' },
        'agent-2': { name: 'Reply' },
      },
      edges: [
        { source: 'trigger-1', target: 'agent-1' },
        { source: 'agent-1', target: 'agent-2' },
      ],
    })
    mocks.loadSourceState.mockResolvedValue({ blockStates: {} })

    await executeManualWorkflowOperation.execute({
      principal,
      input: { ...baseInput, sample: false, stopAfterBlockId: 'Score lead' },
    })
    expect(mocks.executeService).toHaveBeenLastCalledWith(
      expect.objectContaining({ stopAfterBlockId: 'agent-1' })
    )

    await executeManualWorkflowFromBlockOperation.execute({
      principal,
      input: {
        ...baseInput,
        blockId: 'scorelead',
        sourceRunId: 'source-run-1',
        stopAfterBlockId: 'reply',
      },
    })
    expect(mocks.executeService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stopAfterBlockId: 'agent-2',
        runFromBlock: expect.objectContaining({ startBlockId: 'agent-1' }),
      })
    )
  })

  it('refuses a block selector naming no block or several, listing the candidates', async () => {
    mockLoadManualState.mockResolvedValue({
      blocks: {
        'trigger-1': { name: 'Start' },
        'agent-1': { name: 'Score lead' },
        'agent-2': { name: 'Score  Lead' },
      },
      edges: [{ source: 'trigger-1', target: 'agent-1' }],
    })

    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false, stopAfterBlockId: 'scorer' },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('"Score lead" (agent-1)'),
    })
    await expect(
      executeManualWorkflowFromBlockOperation.execute({
        principal,
        input: { ...baseInput, blockId: 'scorelead', sourceRunId: 'source-run-1' },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('names 2 blocks'),
    })
    expect(mocks.loadSourceState).not.toHaveBeenCalled()
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('rejects a stop block named by an inherited object key', async () => {
    await expect(
      executeManualWorkflowOperation.execute({
        principal,
        input: { ...baseInput, sample: false, stopAfterBlockId: 'toString' },
      })
    ).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('not a block') })
    expect(mocks.executeService).not.toHaveBeenCalled()
  })

  it('rejects a source run without persisted state for this workflow', async () => {
    mocks.loadSourceState.mockResolvedValueOnce(null)

    await expect(
      executeManualWorkflowFromBlockOperation.execute({
        principal,
        input: { ...baseInput, blockId: 'agent-1', sourceRunId: 'source-run-1' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.executeService).not.toHaveBeenCalled()
  })
})
