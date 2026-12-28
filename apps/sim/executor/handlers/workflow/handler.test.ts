import { createLogger } from '@sim/logger'
import { encryptionMockFns, environmentUtilsMockFns, resetEnvironmentUtilsMock } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import {
  customBlockOperationsMock,
  customBlockOperationsMockFns,
} from '@sim/testing/mocks/custom-block-operations.mock'
import { encryptionMock } from '@sim/testing/mocks/encryption.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  LoggingSessionMock,
  loggingSessionMock,
  loggingSessionMockFns,
} from '@sim/testing/mocks/logging-session.mock'
import { permissionsMock } from '@sim/testing/mocks/permissions.mock'
import { usersQueriesMock, usersQueriesMockFns } from '@sim/testing/mocks/users-queries.mock'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { afterAll, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { InvalidInternalDelegationBindingError } from '@/lib/auth/internal-delegation'
import {
  DelegatedWorkspaceAuthorizationError,
  NoWorkspaceAccessError,
} from '@/lib/core/application'
import { classifyFailure, logFailureOnce } from '@/lib/core/errors/failure-log'
import { createTimeoutAbortController, getExecutionDeadlineAt } from '@/lib/core/execution-limits'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBlock } from '@/blocks/registry'
import { BlockType } from '@/executor/constants'
import { ChildWorkflowPauseError } from '@/executor/errors/child-pause'
import {
  findMissingRequiredCustomBlockInputs,
  remapCustomBlockInputKeys,
  WorkflowBlockHandler,
} from '@/executor/handlers/workflow/handler'
import type { ExecutionContext } from '@/executor/types'
import {
  ANONYMOUS_SECRET_TRACE_REPLACEMENT,
  ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'
import type { SerializedBlock } from '@/serializer/types'

const CHILD_PAUSE_REFUSAL =
  "Approvals and async waits aren't supported inside a called workflow yet. Move this block into the parent workflow."

/** A pause the Wait and Human handlers did not refuse, as the engine reports it. */
const pausedChildResult = {
  success: true,
  status: 'paused',
  output: {},
  logs: [],
  pausePoints: [{ contextId: 'approve', blockId: 'approve', blockName: 'Approve' }],
}

const mockResolveBillingAttribution = billingAttributionMockFns.mockResolveBillingAttribution
const { mockGetCustomBlockAuthority } = customBlockOperationsMockFns
const { mockGetUserEmailById } = usersQueriesMockFns
const {
  mockSafeStart,
  mockSafeComplete,
  mockSafeCompleteWithError,
  mockSafeCompleteWithCancellation,
  mockSetResolvedSecretTraceRegistry,
  mockSetExecutionDeadlineAt,
  mockProjectTraceSpansForLiveDisplay,
} = loggingSessionMockFns
mockProjectTraceSpansForLiveDisplay.mockReturnValue(undefined as never)
authInternalMockFns.mockGenerateInternalToken.mockResolvedValue('test-token')

const {
  mockExecutorExecute,
  mockResolveSnapshot,
  mockAdmitCustomBlockChildExecution,
  mockTrackInFlightWork,
  mockWaitForInFlightWork,
  mockCleanupExecutionBase64Cache,
  mockBuildTraceSpans,
  mockDispose,
  mockReadWorkflowDefinitionAsExecutor,
  executorOptions,
} = vi.hoisted(() => ({
  mockExecutorExecute: vi.fn(),
  mockResolveSnapshot: vi.fn(),
  mockAdmitCustomBlockChildExecution: vi.fn(),
  mockTrackInFlightWork: vi.fn(),
  mockWaitForInFlightWork: vi.fn(),
  mockCleanupExecutionBase64Cache: vi.fn(),
  mockBuildTraceSpans: vi.fn(),
  mockDispose: vi.fn(),
  mockReadWorkflowDefinitionAsExecutor: vi.fn(),
  executorOptions: [] as Array<Record<string, any>>,
}))

vi.mock('@/lib/logs/execution/logging-session', () => loggingSessionMock)

vi.mock('@/lib/logs/execution/trace-spans/trace-spans', () => ({
  buildTraceSpans: mockBuildTraceSpans,
}))

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

vi.mock('@/lib/execution/in-flight-work', () => ({
  trackInFlightWork: mockTrackInFlightWork,
  waitForInFlightWork: mockWaitForInFlightWork,
}))

vi.mock(import('@/lib/uploads/utils/user-file-base64.server'), async (importOriginal) => ({
  ...(await importOriginal()),
  cleanupExecutionBase64Cache: mockCleanupExecutionBase64Cache,
}))

vi.mock('@/lib/workflows/custom-blocks/child-execution', () => ({
  admitCustomBlockChildExecution: mockAdmitCustomBlockChildExecution,
  buildCustomBlockCorrelation: (params: Record<string, any>) =>
    params.invokerExecutionId
      ? { source: 'custom_block', executionId: params.invokerExecutionId }
      : undefined,
  createChildCancellationSignal: () => ({
    signal: new AbortController().signal,
    dispose: mockDispose,
  }),
}))

vi.mock('@/executor', () => ({
  Executor: class {
    constructor(options: Record<string, any>) {
      executorOptions.push(options)
    }
    execute = mockExecutorExecute
  },
}))

vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)

const mockGetPersonalAndWorkspaceEnv = environmentUtilsMockFns.mockGetPersonalAndWorkspaceEnv

vi.mock('@/lib/workflows/custom-blocks/operations', () => customBlockOperationsMock)

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

vi.mock('@/lib/users/queries', () => usersQueriesMock)

vi.mock('@/lib/internal/workflows/read-definition', () => ({
  readWorkflowDefinitionAsExecutor: mockReadWorkflowDefinitionAsExecutor,
}))

/**
 * Overrides the global registry mock's getBlock so the Serializer can carry the
 * start block's runMetadata param through child deployed-state serialization.
 */
function getBlockOverride(type: string) {
  if (type === 'start_trigger') {
    return {
      name: 'Start',
      description: 'Unified workflow entry point',
      category: 'triggers',
      bgColor: '#34B5FF',
      icon: () => null,
      subBlocks: [
        { id: 'inputFormat', title: 'Inputs', type: 'input-format' },
        { id: 'runMetadata', title: 'Add run metadata', type: 'switch', defaultValue: false },
      ],
      inputs: {},
      outputs: {},
      tools: { access: [] },
      triggers: { enabled: true, available: ['chat', 'manual', 'api'] },
    }
  }
  return {
    name: 'Mock Block',
    description: 'Mock block description',
    icon: () => null,
    subBlocks: [],
    inputs: {},
    outputs: {},
    tools: { access: [] },
  }
}

const mockGetBlock = getBlock as Mock
const defaultGetBlockImpl = mockGetBlock.getMockImplementation()

beforeAll(() => {
  mockGetBlock.mockImplementation(getBlockOverride)
})

afterAll(() => {
  mockGetBlock.mockImplementation(defaultGetBlockImpl as () => unknown)
  resetEnvironmentUtilsMock()
})

vi.mock('@/lib/logs/execution/snapshot/service', () => ({
  snapshotService: { resolveSnapshot: mockResolveSnapshot },
}))

vi.mock('@/lib/auth/internal', () => authInternalMock)

const LEAKED_SQL = 'select "state" from "workflow_deployment_version" where "secret_column" = $1'
const LEAKED_PARAM = 'bound-parameter-value'

const databaseFailure = () =>
  new DrizzleQueryError(
    LEAKED_SQL,
    [LEAKED_PARAM],
    Object.assign(new Error('connection to db-internal-host lost'), { code: '08006' })
  )

/** Every message, stack and own field a surface could read off `error` or anything in its cause chain. */
function readableText(error: unknown): string {
  const links: string[] = []
  for (let link = error; link instanceof Error; link = link.cause) {
    links.push(link.message, link.stack ?? '', JSON.stringify(link))
  }
  return links.join('\n')
}

function expectNoQueryDetails(error: unknown) {
  const text = readableText(error)
  expect(text).not.toContain('secret_column')
  expect(text).not.toContain(LEAKED_PARAM)
  expect(text).not.toContain('db-internal-host')
}

describe('WorkflowBlockHandler', () => {
  let handler: WorkflowBlockHandler
  let mockBlock: SerializedBlock
  let mockContext: ExecutionContext
  let mockFetch: Mock

  beforeEach(() => {
    // Mock window.location.origin for getBaseUrl(); stubGlobal so unstubGlobals cleans it up
    vi.stubGlobal('window', {
      location: {
        origin: 'http://localhost:3000',
      },
    })
    handler = new WorkflowBlockHandler()

    // unstubGlobals removes any module-scope fetch stub before each test, so stub fresh here
    mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)

    mockBlock = {
      id: 'workflow-block-1',
      metadata: { id: BlockType.WORKFLOW, name: 'Test Workflow Block' },
      position: { x: 0, y: 0 },
      config: { tool: BlockType.WORKFLOW, params: {} },
      inputs: { workflowId: 'string' },
      outputs: {},
      enabled: true,
    }

    mockContext = {
      workflowId: 'parent-workflow-id',
      executionId: 'parent-execution-id',
      userId: 'user-1',
      principal: createSessionPrincipal(),
      executorDelegationOrigin: {
        subjectUserId: 'user-1',
        workflowId: 'parent-workflow-id',
        executionId: 'parent-execution-id',
        principal: createSessionPrincipal(),
        currentWorkflow: { workflowId: 'parent-workflow-id', mode: 'draft' },
      },
      blockStates: new Map(),
      blockLogs: [],
      metadata: {
        duration: 0,
        principal: createSessionPrincipal(),
      },
      environmentVariables: {},
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      completedLoops: new Set(),
      workflow: {
        version: '1.0',
        blocks: [],
        connections: [],
        loops: {},
      },
    }
    executorOptions.length = 0
    mockSafeStart.mockResolvedValue(true)
    mockAdmitCustomBlockChildExecution.mockResolvedValue(undefined)
    mockBuildTraceSpans.mockReturnValue({ traceSpans: [], totalDuration: 0 })
    // Setup default fetch mock
    mockFetch.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: {
            name: 'Child Workflow',
            state: {
              blocks: [
                {
                  id: 'starter',
                  metadata: { id: BlockType.STARTER, name: 'Starter' },
                  position: { x: 0, y: 0 },
                  config: { tool: BlockType.STARTER, params: {} },
                  inputs: {},
                  outputs: {},
                  enabled: true,
                },
              ],
              edges: [],
              loops: {},
              parallels: {},
            },
          },
        }),
    })
    mockReadWorkflowDefinitionAsExecutor.mockImplementation(
      async ({ workflowId, state }: { workflowId: string; state: 'draft' | 'deployed' }) => {
        const response = await mockFetch(
          state === 'deployed'
            ? `http://localhost:3000/api/workflows/${workflowId}/deployed`
            : `http://localhost:3000/api/workflows/${workflowId}`
        )
        if (!response.ok) {
          if (response.status === 404) {
            throw new OrchestrationError('not_found', 'Workflow not found')
          }
          throw new Error(`Failed to read workflow: ${response.status} ${response.statusText}`)
        }

        const json = await response.json()
        if (state === 'draft') {
          const data = json.data
          return {
            workflow: {
              id: workflowId,
              name: data?.name,
              workspaceId: data?.workspaceId,
              variables: data?.variables ?? {},
            },
            workspaceId: data?.workspaceId,
            state: data?.state,
          }
        }

        const deployedState = json?.data?.deployedState ?? json?.deployedState ?? null
        if (!deployedState) {
          return {
            workflow: { id: workflowId, name: workflowId, variables: {} },
            workspaceId: undefined,
            state: null,
          }
        }

        const metadataResponse = await mockFetch(
          `http://localhost:3000/api/workflows/${workflowId}`
        )
        if (!metadataResponse.ok) {
          throw new Error(
            `Failed to read workflow metadata: ${metadataResponse.status} ${metadataResponse.statusText}`
          )
        }
        const metadata = (await metadataResponse.json())?.data
        return {
          workflow: {
            id: workflowId,
            name: metadata?.name,
            workspaceId: metadata?.workspaceId,
            variables: metadata?.variables ?? {},
          },
          workspaceId: metadata?.workspaceId,
          state: deployedState,
        }
      }
    )
  })

  describe('execute', () => {
    it('should enforce maximum call chain depth limit', async () => {
      const inputs = { workflowId: 'child-workflow-id' }

      const deepContext = {
        ...mockContext,
        callChain: Array.from({ length: 25 }, (_, i) => `wf-${i}`),
      }

      await expect(handler.execute(deepContext, mockBlock, inputs)).rejects.toThrow(
        'Maximum workflow call chain depth (25) exceeded'
      )
    })
  })

  describe('deployed runs', () => {
    it('names the undeployed child a deployed run cannot call, and says to deploy it', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockResolvedValueOnce({
        workflow: { id: 'child-workflow-id', name: 'Score', variables: {} },
        workspaceId: 'test-workspace-id',
        state: null,
      })

      const failure = await handler
        .execute({ ...mockContext, isDeployedContext: true }, mockBlock, {
          workflowId: 'child-workflow-id',
        })
        .then(
          () => null,
          (error: unknown) => error
        )

      expect(failure).toMatchObject({
        childWorkflowName: 'Score',
        message:
          '"Score" failed: Child workflow "Score" (child-workflow-id) is not deployed. A deployed run calls the deployed version of each child workflow: deploy "Score" (child-workflow-id), then run again.',
      })
      expect(mockExecutorExecute).not.toHaveBeenCalled()
    })

    const runDeployed = () =>
      handler
        .execute({ ...mockContext, isDeployedContext: true }, mockBlock, {
          workflowId: 'child-workflow-id',
        })
        .catch((error: unknown) => error)

    it('says a deleted child was not found, not that it needs deploying', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockRejectedValue(
        new OrchestrationError('not_found', 'Workflow not found')
      )

      expect(await runDeployed()).toMatchObject({
        message: '"child-workflow-id" failed: Child workflow child-workflow-id not found',
      })
    })

    it('says a child that failed to load can be retried, without the database error', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockRejectedValue(databaseFailure())

      const failure = await runDeployed()

      expect(failure).toMatchObject({
        message:
          '"child-workflow-id" failed: Child workflow child-workflow-id couldn\'t be loaded. Try running it again.',
      })
      expectNoQueryDetails(failure)
      const logged = JSON.stringify(getMockLogger('WorkflowBlockHandler').error.mock.calls)
      expect(logged).toContain('08006')
      expect(logged).not.toContain(LEAKED_PARAM)
    })

    it('does not call a workflow that calls itself missing when its run is what is gone', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockRejectedValue(
        new InvalidInternalDelegationBindingError()
      )

      const failure = await handler
        .execute(
          {
            ...mockContext,
            isDeployedContext: true,
            executorDelegationOrigin: {
              subjectUserId: 'user-1',
              workflowId: 'child-workflow-id',
              executionId: 'execution-1',
            },
          },
          mockBlock,
          { workflowId: 'child-workflow-id' }
        )
        .catch((error: unknown) => error)

      expect(failure).toMatchObject({ message: expect.stringContaining("couldn't be loaded") })
    })

    it.each([
      ['the run may not read', new DelegatedWorkspaceAuthorizationError()],
      ['the person who started the run may not read', new NoWorkspaceAccessError()],
    ])('refuses a child %s without suggesting a retry', async (_, refusal) => {
      mockReadWorkflowDefinitionAsExecutor.mockRejectedValue(refusal)

      expect(await runDeployed()).toMatchObject({
        message:
          '"child-workflow-id" failed: Child workflow child-workflow-id is not in this workspace, or this run may no longer read it: a workflow block runs only workflows of its own workspace.',
      })
    })
  })

  describe('a child that pauses', () => {
    it('fails the parent, naming the child and the block that paused', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockResolvedValue({
        workflow: { id: 'child-workflow-id', name: 'Offboard', variables: {} },
        workspaceId: 'workspace-parent',
        state: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })
      mockResolveSnapshot.mockResolvedValue({ id: 'snapshot-1', workflowId: 'w', stateHash: 'h' })
      mockExecutorExecute.mockResolvedValue(pausedChildResult)

      await expect(
        handler.execute(
          { ...mockContext, workspaceId: 'workspace-parent' } as unknown as ExecutionContext,
          mockBlock,
          { workflowId: 'child-workflow-id' }
        )
      ).rejects.toMatchObject({
        message: `"Offboard" failed: Approve: ${CHILD_PAUSE_REFUSAL}`,
      })
      expect(executorOptions[0].contextExtensions.isChildExecution).toBe(true)
    })
  })

  describe('child deployment version', () => {
    const inputs = { workflowId: 'child-workflow-id' }
    const deployedCtx = () =>
      ({
        ...mockContext,
        workspaceId: 'workspace-parent',
        isDeployedContext: true,
      }) as unknown as ExecutionContext

    beforeEach(() => {
      mockReadWorkflowDefinitionAsExecutor.mockResolvedValue({
        workflow: { id: 'child-workflow-id', name: 'Score', variables: {} },
        workspaceId: 'workspace-parent',
        state: {
          blocks: {},
          edges: [],
          loops: {},
          parallels: {},
          deploymentVersionId: 'dv-7',
        },
      })
      mockResolveSnapshot.mockResolvedValue({ id: 'snapshot-1', workflowId: 'w', stateHash: 'h' })
    })

    it('records the version a deployed child ran', async () => {
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })

      const output = await handler.execute(deployedCtx(), mockBlock, inputs)

      expect(output).toMatchObject({ childDeploymentVersionId: 'dv-7' })
      expect(mockReadWorkflowDefinitionAsExecutor).toHaveBeenCalledTimes(1)
    })

    it('records the version on a deployed child that reports a failure', async () => {
      mockExecutorExecute.mockResolvedValue({ success: false, error: 'boom', output: {} })

      const failure = await handler.execute(deployedCtx(), mockBlock, inputs).catch((e) => e)

      expect(failure).toMatchObject({ childDeploymentVersionId: 'dv-7' })
    })

    it('records the version on a deployed child that throws', async () => {
      mockExecutorExecute.mockRejectedValue(new Error('engine blew up'))

      const failure = await handler.execute(deployedCtx(), mockBlock, inputs).catch((e) => e)

      expect(failure).toMatchObject({ childDeploymentVersionId: 'dv-7' })
    })

    it('records no version for a deployed child refused by the workspace check', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockResolvedValue({
        workflow: { id: 'child-workflow-id', name: 'Score', variables: {} },
        workspaceId: 'workspace-other',
        state: { blocks: {}, edges: [], loops: {}, parallels: {}, deploymentVersionId: 'dv-7' },
      })

      const failure = await handler.execute(deployedCtx(), mockBlock, inputs).catch((e) => e)

      expect(failure.message).toContain('belongs to a different workspace')
      expect(failure).not.toHaveProperty('childDeploymentVersionId', 'dv-7')
    })

    it('records no version for a draft child', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockResolvedValue({
        workflow: { id: 'child-workflow-id', name: 'Score', variables: {} },
        workspaceId: 'workspace-parent',
        state: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })

      const output = await handler.execute(
        { ...mockContext, workspaceId: 'workspace-parent' } as unknown as ExecutionContext,
        mockBlock,
        inputs
      )

      expect(output).toMatchObject({ childWorkflowId: 'child-workflow-id' })
      expect(output).not.toHaveProperty('childDeploymentVersionId')
    })
  })

  describe('workspace containment', () => {
    const inputs = { workflowId: 'child-workflow-id' }

    it('should fail a cross-workspace child in the draft loader path', async () => {
      const ctx = {
        ...mockContext,
        workspaceId: 'workspace-parent',
        executionId: 'parent-execution-id',
      }

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: {
              name: 'Foreign Workflow',
              workspaceId: 'workspace-other',
              state: { blocks: {}, edges: [], loops: {}, parallels: {} },
            },
          }),
      })

      await expect(handler.execute(ctx, mockBlock, inputs)).rejects.toThrow(
        'Child workflow child-workflow-id belongs to a different workspace and cannot be executed'
      )
      expect(mockResolveSnapshot).not.toHaveBeenCalled()
      expect(mockExecutorExecute).not.toHaveBeenCalled()
      expect(mockReadWorkflowDefinitionAsExecutor).toHaveBeenCalledWith(
        expect.objectContaining({
          origin: {
            subjectUserId: 'user-1',
            workflowId: 'parent-workflow-id',
            executionId: 'parent-execution-id',
            principal: createSessionPrincipal(),
            currentWorkflow: { workflowId: 'parent-workflow-id', mode: 'draft' },
          },
        })
      )
    })

    it('leaves an internal child load fault for the block executor to log with the run identity', async () => {
      mockReadWorkflowDefinitionAsExecutor.mockRejectedValueOnce(
        new TypeError('definition is undefined')
      )

      const thrown = await handler
        .execute({ ...mockContext, executionId: 'parent-execution-id' }, mockBlock, inputs)
        .catch((error: unknown) => error)

      expect(thrown).toBeInstanceOf(Error)
      /** Logged here, the block executor would skip its log carrying block, run, and stack. */
      expect(logFailureOnce(createLogger('OuterBoundary'), 'probe', thrown)).toBe('internal')
      expect(classifyFailure(thrown)).toBe('internal')
    })

    it("runs a non-custom child under the parent's env, redaction policy and gate subject", async () => {
      const piiBlockOutputRedaction = {
        enabled: true,
        entityTypes: ['EMAIL_ADDRESS'],
        language: 'en',
      }
      const ctx = {
        ...mockContext,
        metadata: {
          ...mockContext.metadata,
          capabilityGovernedUserId: 'editing-member',
          capabilityGovernedHoldsGrants: true,
        },
        workspaceId: 'workspace-parent',
        environmentVariables: { MY_API_KEY: 'parent-secret' },
        piiBlockOutputRedaction,
        unrecordedModelCost: { total: 1 },
      } as unknown as ExecutionContext

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: {
              name: 'Child Workflow',
              workspaceId: 'workspace-parent',
              state: { blocks: {}, edges: [], loops: {}, parallels: {} },
            },
          }),
      })
      mockResolveSnapshot.mockResolvedValue({
        id: 'snapshot-1',
        workflowId: 'workflow-1',
        stateHash: 'hash',
      })
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })

      await handler.execute(ctx, mockBlock, inputs)

      expect(executorOptions).toHaveLength(1)
      expect(executorOptions[0].envVarValues).toEqual({ MY_API_KEY: 'parent-secret' })
      expect(executorOptions[0].contextExtensions.piiBlockOutputRedaction).toBe(
        piiBlockOutputRedaction
      )
      expect(executorOptions[0].contextExtensions.unrecordedModelCost).toBe(ctx.unrecordedModelCost)
      expect(mockGetPersonalAndWorkspaceEnv).not.toHaveBeenCalled()
      expect(executorOptions[0].contextExtensions.inheritedGovernedSubject).toEqual({
        capabilityGovernedUserId: 'editing-member',
        capabilityGovernedHoldsGrants: true,
      })
    })

    it('resolves a source-scoped billing attribution for custom block children', async () => {
      const consumerAttribution = { actorUserId: 'consumer-1', workspaceId: 'workspace-consumer' }
      const sourceAttribution = { actorUserId: 'owner-9', workspaceId: 'workspace-source' }
      const customBlock = {
        ...mockBlock,
        metadata: { id: 'custom_block_abc', name: 'Published Block' },
      }
      const ctx = {
        ...mockContext,
        workspaceId: 'workspace-consumer',
        metadata: {
          ...mockContext.metadata,
          billingAttribution: consumerAttribution,
          capabilityGovernedUserId: 'consumer-1',
          capabilityGovernedHoldsGrants: true,
        },
        unrecordedModelCost: { total: 1 },
      } as unknown as ExecutionContext

      mockGetCustomBlockAuthority.mockResolvedValue({
        workflowId: 'source-workflow-id',
        organizationId: 'org-1',
        ownerUserId: 'owner-9',
        exposedOutputs: [{ blockId: 'b1', path: 'content', name: 'answer' }],
        requiredInputIds: [],
      })
      mockGetPersonalAndWorkspaceEnv.mockResolvedValue({
        personalDecrypted: {},
        workspaceDecrypted: {},
      })
      mockResolveBillingAttribution.mockResolvedValue(sourceAttribution)
      mockFetch.mockImplementation(async (url: unknown) => {
        if (String(url).includes('/deployed')) {
          return {
            ok: true,
            json: () =>
              Promise.resolve({
                data: {
                  deployedState: {
                    blocks: {},
                    edges: [],
                    loops: {},
                    parallels: {},
                    deploymentVersionId: 'deployment-version-1',
                  },
                },
              }),
          }
        }
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              data: {
                name: 'Source Workflow',
                workspaceId: 'workspace-source',
                variables: {},
              },
            }),
        }
      })
      mockResolveSnapshot.mockResolvedValue({
        id: 'snapshot-1',
        workflowId: 'workflow-1',
        stateHash: 'hash',
      })
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })

      await handler.execute(ctx, customBlock, {})

      expect(mockReadWorkflowDefinitionAsExecutor).toHaveBeenCalledWith(
        expect.objectContaining({
          origin: {
            subjectUserId: 'owner-9',
            workflowId: 'source-workflow-id',
          },
        })
      )
      expect(mockResolveBillingAttribution).toHaveBeenCalledWith({
        actorUserId: 'owner-9',
        workspaceId: 'workspace-source',
      })
      expect(executorOptions).toHaveLength(1)
      expect(executorOptions[0].contextExtensions.billingAttribution).toBe(sourceAttribution)
      expect(executorOptions[0].contextExtensions.unrecordedModelCost).toBeUndefined()
      expect(executorOptions[0].contextExtensions.userId).toBe('owner-9')
      expect(executorOptions[0].contextExtensions.inheritedGovernedSubject).toBeUndefined()
      expect(executorOptions[0].contextExtensions.workspaceId).toBe('workspace-source')
      expect(executorOptions[0].contextExtensions.executorDelegationOrigin).toEqual({
        workflowId: 'source-workflow-id',
        executionId: LoggingSessionMock.mock.calls[0][1],
        currentWorkflow: {
          workflowId: 'source-workflow-id',
          mode: 'deployment',
          deploymentVersionId: 'deployment-version-1',
        },
        principal: {
          kind: 'system',
          serviceId: 'internal',
          workspaceId: 'workspace-source',
          workflowId: 'source-workflow-id',
        },
      })
    })

    /**
     * A custom block's child is a deployed run of the source workflow, so it
     * must resolve secrets the way a schedule on that workflow does: personal
     * variables from the publisher, workspace variables authorized against the
     * source workspace's billing account. Reading both slices as the publisher
     * gave the child a narrower workspace selection than the same workflow got
     * on any other trigger, and failed outright once the publisher left.
     */
    it('resolves a custom block child under the publisher plus the source billing account', async () => {
      const customBlock = {
        ...mockBlock,
        metadata: { id: 'custom_block_abc', name: 'Published Block' },
      }
      const ctx = {
        ...mockContext,
        workspaceId: 'workspace-consumer',
      } as unknown as ExecutionContext

      mockGetCustomBlockAuthority.mockResolvedValue({
        workflowId: 'source-workflow-id',
        organizationId: 'org-1',
        ownerUserId: 'owner-9',
        exposedOutputs: [{ blockId: 'b1', path: 'content', name: 'answer' }],
        requiredInputIds: [],
      })
      mockResolveBillingAttribution.mockResolvedValue({
        actorUserId: 'owner-9',
        workspaceId: 'workspace-source',
        billedAccountUserId: 'billing-account-9',
      })
      mockFetch.mockImplementation(async (url: unknown) => {
        if (String(url).includes('/deployed')) {
          return {
            ok: true,
            json: () =>
              Promise.resolve({
                data: {
                  deployedState: {
                    blocks: {},
                    edges: [],
                    loops: {},
                    parallels: {},
                    deploymentVersionId: 'deployment-version-1',
                  },
                },
              }),
          }
        }
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              data: { name: 'Source Workflow', workspaceId: 'workspace-source', variables: {} },
            }),
        }
      })
      mockResolveSnapshot.mockResolvedValue({
        id: 'snapshot-1',
        workflowId: 'workflow-1',
        stateHash: 'hash',
      })
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })

      await handler.execute(ctx, customBlock, {})

      expect(environmentUtilsMockFns.mockGetExecutionEnvironment).toHaveBeenCalledWith(
        'owner-9',
        'billing-account-9',
        'workspace-source'
      )
    })

    it('builds trusted caller metadata for custom block children with the toggle on', async () => {
      const customBlock = {
        ...mockBlock,
        metadata: { id: 'custom_block_abc', name: 'Published Block' },
      }
      const ctx = {
        ...mockContext,
        userId: 'consumer-1',
        principal: createSessionPrincipal({ userId: 'consumer-1', sessionId: 'session-consumer' }),
        workspaceId: 'workspace-consumer',
        executionId: 'exec-1',
      } as ExecutionContext

      mockGetCustomBlockAuthority.mockResolvedValue({
        workflowId: 'source-workflow-id',
        organizationId: 'org-1',
        ownerUserId: 'owner-9',
        exposedOutputs: [{ blockId: 'b1', path: 'content', name: 'answer' }],
        requiredInputIds: [],
      })
      mockGetPersonalAndWorkspaceEnv.mockResolvedValue({
        personalDecrypted: {},
        workspaceDecrypted: {},
      })
      mockResolveBillingAttribution.mockResolvedValue({
        actorUserId: 'owner-9',
        workspaceId: 'workspace-source',
      })
      mockGetUserEmailById.mockImplementation(async (userId: string) =>
        userId === 'owner-9' ? 'owner@source.com' : userId === 'consumer-1' ? 'a@corp.com' : null
      )
      mockFetch.mockImplementation(async (url: unknown) => {
        if (String(url).includes('/deployed')) {
          return {
            ok: true,
            json: () =>
              Promise.resolve({
                data: {
                  deployedState: {
                    blocks: {
                      start: {
                        id: 'start',
                        type: 'start_trigger',
                        name: 'Start',
                        position: { x: 0, y: 0 },
                        subBlocks: {
                          runMetadata: { id: 'runMetadata', type: 'switch', value: true },
                        },
                        outputs: {},
                        enabled: true,
                      },
                    },
                    edges: [],
                    loops: {},
                    parallels: {},
                    deploymentVersionId: 'deployment-version-1',
                  },
                },
              }),
          }
        }
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              data: {
                name: 'Source Workflow',
                workspaceId: 'workspace-source',
                variables: {},
              },
            }),
        }
      })
      mockResolveSnapshot.mockResolvedValue({
        id: 'snapshot-1',
        workflowId: 'workflow-1',
        stateHash: 'hash',
      })
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })

      await handler.execute(ctx, customBlock, {})

      expect(executorOptions).toHaveLength(1)
      const startRunMetadata = executorOptions[0].contextExtensions.startRunMetadata
      expect(startRunMetadata).toMatchObject({
        subject: {
          kind: 'sim_user',
          userId: 'consumer-1',
          email: 'a@corp.com',
        },
        workspaceId: 'workspace-consumer',
        workflowId: 'parent-workflow-id',
        executionId: 'exec-1',
        executionType: 'workflow',
      })
      expect(mockGetUserEmailById).toHaveBeenCalledWith('consumer-1')
      expect(mockGetUserEmailById).not.toHaveBeenCalledWith('owner-9')
      expect(startRunMetadata).not.toHaveProperty('userId')
      expect(typeof startRunMetadata.startTime).toBe('string')
    })

    it('preserves an actorless inherited subject instead of inventing an identity', async () => {
      const ctx = {
        ...mockContext,
        userId: 'publisher-1',
        workspaceId: 'workspace-parent',
        startRunMetadata: {
          subject: null,
          workspaceId: 'workspace-original',
          workflowId: 'workflow-original',
        },
      } as ExecutionContext

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: {
              name: 'Child Workflow',
              workspaceId: 'workspace-parent',
              state: {
                blocks: {
                  start: {
                    id: 'start',
                    type: 'start_trigger',
                    name: 'Start',
                    position: { x: 0, y: 0 },
                    subBlocks: {
                      runMetadata: { id: 'runMetadata', type: 'switch', value: true },
                    },
                    outputs: {},
                    enabled: true,
                  },
                },
                edges: [],
                loops: {},
                parallels: {},
              },
            },
          }),
      })
      mockResolveSnapshot.mockResolvedValue({
        id: 'snapshot-1',
        workflowId: 'workflow-1',
        stateHash: 'hash',
      })
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })

      await handler.execute(ctx, mockBlock, inputs)

      expect(executorOptions).toHaveLength(1)
      expect(executorOptions[0].contextExtensions.startRunMetadata.subject).toBeNull()
      expect(mockGetUserEmailById).not.toHaveBeenCalled()
    })

    it('should fail closed when the executing context has no workspace', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            data: {
              name: 'Child Workflow',
              workspaceId: 'workspace-parent',
              state: { blocks: {}, edges: [], loops: {}, parallels: {} },
            },
          }),
      })

      await expect(handler.execute(mockContext, mockBlock, inputs)).rejects.toThrow(
        'Cannot execute child workflow child-workflow-id: executing context has no workspace'
      )
      expect(mockExecutorExecute).not.toHaveBeenCalled()
    })
  })

  describe('mapChildOutputToParent', () => {
    it('should throw error for failed child output so BlockExecutor can check error port', () => {
      const childResult = {
        success: false,
        error: 'Child workflow failed',
      }

      expect(() =>
        (handler as any).mapChildOutputToParent(childResult, 'child-id', 'Child Workflow')
      ).toThrow('"Child Workflow" failed: Child workflow failed')

      try {
        ;(handler as any).mapChildOutputToParent(childResult, 'child-id', 'Child Workflow')
      } catch (error: any) {
        expect(error.childTraceSpans).toEqual([])
      }
    })
  })

  describe('custom block child execution', () => {
    const customBlock = () => ({
      ...mockBlock,
      metadata: { id: 'custom_block_abc', name: 'Published Block' },
    })

    function customBlockContext(overrides: Record<string, any> = {}) {
      return {
        ...mockContext,
        workspaceId: 'workspace-consumer',
        executionId: 'parent-execution-id',
        metadata: { ...mockContext.metadata, requestId: 'req-1' },
        ...overrides,
      } as unknown as ExecutionContext
    }

    beforeEach(() => {
      mockGetCustomBlockAuthority.mockResolvedValue({
        workflowId: 'source-workflow-id',
        organizationId: 'org-1',
        ownerUserId: 'owner-9',
        exposedOutputs: [{ blockId: 'b1', path: 'content', name: 'answer' }],
        requiredInputIds: [],
        // Publisher opted this block's runs into consumer traces; the tests that
        // exercise the closed path override it.
        traceChildRuns: true,
      })
      mockGetPersonalAndWorkspaceEnv.mockResolvedValue({
        personalDecrypted: {},
        workspaceDecrypted: {},
        personalEncrypted: { SECRET: 'enc' },
        workspaceEncrypted: {},
      })
      mockResolveBillingAttribution.mockResolvedValue({
        actorUserId: 'owner-9',
        workspaceId: 'workspace-source',
      })
      mockFetch.mockImplementation(async (url: unknown) => {
        if (String(url).includes('/deployed')) {
          return {
            ok: true,
            json: () =>
              Promise.resolve({
                data: {
                  deployedState: {
                    blocks: {},
                    edges: [],
                    loops: {},
                    parallels: {},
                    deploymentVersionId: 'deployment-version-1',
                  },
                },
              }),
          }
        }
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              data: { name: 'Source Workflow', workspaceId: 'workspace-source', variables: {} },
            }),
        }
      })
      mockResolveSnapshot.mockResolvedValue({
        id: 'snapshot-1',
        workflowId: 'workflow-1',
        stateHash: 'hash',
      })
      mockExecutorExecute.mockResolvedValue({ success: true, output: { data: 'ok' } })
    })

    it('releases the file contents its child cached, once the child can no longer write any', async () => {
      const order: string[] = []
      mockWaitForInFlightWork.mockImplementationOnce(async () => {
        order.push('child drained')
      })
      mockCleanupExecutionBase64Cache.mockImplementationOnce(async (executionId: string) => {
        order.push(executionId)
      })

      await handler.execute(customBlockContext(), customBlock(), {})

      const childExecutionId = executorOptions[0].contextExtensions.executionId
      expect(childExecutionId).not.toBe('parent-execution-id')
      expect(order).toEqual(['child drained', childExecutionId])
    })

    it("loads no file contents as the publisher, whatever the invoking run's setting", async () => {
      await handler.execute(
        customBlockContext({ includeFileBase64: true, base64MaxBytes: 5_000_000 }),
        customBlock(),
        {}
      )

      expect(executorOptions[0].contextExtensions.includeFileBase64).toBeUndefined()
      expect(executorOptions[0].contextExtensions.base64MaxBytes).toBeUndefined()
    })

    describe('live child spans for the terminal reconcile', () => {
      const rawSpan = { id: 's1', name: 'Agent 1', type: 'agent', blockId: 'b1' }
      const projectedSpan = { ...rawSpan, input: { key: '{{PUBLISHER_SECRET}}' } }

      beforeEach(() => {
        mockBuildTraceSpans.mockReturnValue({ traceSpans: [rawSpan], totalDuration: 5 })
        mockProjectTraceSpansForLiveDisplay.mockResolvedValue([projectedSpan])
      })

      it('emits NOTHING when there is no identified live consumer', async () => {
        const output: any = await handler.execute(customBlockContext(), customBlock(), {})

        expect(output.childTraceSpans).toBeUndefined()
        expect(mockProjectTraceSpansForLiveDisplay).not.toHaveBeenCalled()
      })

      it('projects through the CHILD session before handing spans to a live consumer', async () => {
        // The invoking run's registry knows nothing about the publisher's secrets, so
        // projecting there would leave a source-owner credential unmasked in the consumer's
        // stream. Only the child's own session can mask them.

        const output: any = await handler.execute(
          customBlockContext({ liveTraceViewerUserId: 'viewer-1' }),
          customBlock(),
          {}
        )

        expect(mockProjectTraceSpansForLiveDisplay).toHaveBeenCalledTimes(1)
        expect(output.childTraceSpans).toEqual([projectedSpan])
        // The raw, unprojected span must never be what crosses the boundary.
        expect(output.childTraceSpans).not.toEqual([rawSpan])
        // Correlation for the reconcile: without this the terminal cannot match the rows.
        expect(output._childWorkflowInstanceId).toBeTruthy()
      })

      it("streams via the emit-only sink, never the parent run's persisting callbacks", async () => {
        // `ctx.onBlockStart/onBlockComplete` on the invoking run are persist-then-emit
        // composites: they write block names and I/O into the PARENT's LoggingSession.
        // Those markers are keyed by the parent execution and readable by anyone with
        // parent-workspace access, long after the per-viewer gate this stream passed — so
        // the source workflow's blocks must reach the emit half only.
        const persistingStart = vi.fn()
        const persistingComplete = vi.fn()
        const emitOnlyStart = vi.fn()
        const emitOnlyComplete = vi.fn()

        await handler.execute(
          customBlockContext({
            liveTraceViewerUserId: 'viewer-1',
            onBlockStart: persistingStart,
            onBlockComplete: persistingComplete,
            liveStreamCallbacks: { onBlockStart: emitOnlyStart, onBlockComplete: emitOnlyComplete },
          }),
          customBlock(),
          {}
        )

        const forwarded = executorOptions[0].contextExtensions
        await forwarded.onBlockStart?.('b1', 'Publisher Agent', 'agent', 1)
        await forwarded.onBlockComplete?.('b1', 'Publisher Agent', 'agent', {})

        expect(emitOnlyStart).toHaveBeenCalledTimes(1)
        expect(emitOnlyComplete).toHaveBeenCalledTimes(1)
        expect(persistingStart).not.toHaveBeenCalled()
        expect(persistingComplete).not.toHaveBeenCalled()
      })

      it('withholds both the viewer id and the sink when streaming is not permitted', async () => {
        mockGetCustomBlockAuthority.mockResolvedValue({
          workflowId: 'source-workflow-id',
          organizationId: 'org-1',
          ownerUserId: 'owner-9',
          exposedOutputs: [{ blockId: 'b1', path: 'content', name: 'answer' }],
          requiredInputIds: [],
          traceChildRuns: false,
        })
        const emitOnly = { onBlockStart: vi.fn(), onBlockComplete: vi.fn() }

        await handler.execute(
          customBlockContext({
            liveTraceViewerUserId: 'consumer-1',
            liveStreamCallbacks: emitOnly,
          }),
          customBlock(),
          {}
        )

        const forwarded = executorOptions[0].contextExtensions
        expect(forwarded.liveTraceViewerUserId).toBeUndefined()
        expect(forwarded.liveStreamCallbacks).toBeUndefined()
      })
    })

    describe("the publisher's trace policy", () => {
      /** Republish the block with tracing closed, the shipped default. */
      function closeTracePolicy() {
        mockGetCustomBlockAuthority.mockResolvedValue({
          workflowId: 'source-workflow-id',
          organizationId: 'org-1',
          ownerUserId: 'owner-9',
          exposedOutputs: [{ blockId: 'b1', path: 'content', name: 'answer' }],
          requiredInputIds: [],
          traceChildRuns: false,
        })
      }

      it('publishes the child run handle when the publisher opted in', async () => {
        const output = (await handler.execute(customBlockContext(), customBlock(), {})) as Record<
          string,
          unknown
        >

        expect(typeof output._childExecutionId).toBe('string')
        expect(output._childExecutionId).not.toBe('parent-execution-id')
        expect(output._childTraceDisabled).toBeUndefined()
      })

      it('withholds the handle outright when the publisher has not', async () => {
        // Withheld rather than persisted behind a flag: with no handle there is
        // nothing for a reader to join, so the decision cannot be undone downstream.
        closeTracePolicy()

        const output = (await handler.execute(customBlockContext(), customBlock(), {})) as Record<
          string,
          unknown
        >

        expect(output._childExecutionId).toBeUndefined()
        expect(output._childTraceDisabled).toBe(true)
      })

      it('ignores a consumer input trying to assert the policy', async () => {
        // The policy belongs to the publisher and is read from the DB. A caller's
        // workflow must not be able to open its own view of another team's internals
        // by placing a param the executor happens to read.
        closeTracePolicy()

        const output = (await handler.execute(customBlockContext(), customBlock(), {
          traceChildRun: true,
          traceChildRuns: true,
        })) as Record<string, unknown>

        expect(output._childExecutionId).toBeUndefined()
        expect(output._childTraceDisabled).toBe(true)
      })
    })

    it('persists the parent deadline before starting the child session', async () => {
      const timeoutController = createTimeoutAbortController(60_000)

      try {
        await handler.execute(
          customBlockContext({ abortSignal: timeoutController.signal }),
          customBlock(),
          {}
        )

        expect(mockSetExecutionDeadlineAt).toHaveBeenCalledWith(
          getExecutionDeadlineAt(timeoutController.signal)
        )
        expect(mockSetExecutionDeadlineAt.mock.invocationCallOrder[0]).toBeLessThan(
          mockSafeStart.mock.invocationCallOrder[0]
        )
      } finally {
        timeoutController.cleanup()
      }
    })

    it('does not execute when admission is denied', async () => {
      mockAdmitCustomBlockChildExecution.mockRejectedValue(new Error('no headroom'))

      await expect(handler.execute(customBlockContext(), customBlock(), {})).rejects.toThrow()

      expect(mockExecutorExecute).not.toHaveBeenCalled()
      expect(LoggingSessionMock.mock.calls).toHaveLength(0)
    })

    it('fails before execution when the source child log row cannot be opened', async () => {
      mockSafeStart.mockResolvedValue(false)

      await expect(handler.execute(customBlockContext(), customBlock(), {})).rejects.toThrow()

      expect(mockExecutorExecute).not.toHaveBeenCalled()
      expect(executorOptions).toHaveLength(0)
    })

    it('replaces the consumer delegation origin with the source child execution', async () => {
      const ctx = customBlockContext({
        executorDelegationOrigin: {
          subjectUserId: 'consumer-1',
          workflowId: 'consumer-workflow',
          executionId: 'parent-execution-id',
        },
      })

      await handler.execute(ctx, customBlock(), {})

      expect(executorOptions[0].contextExtensions.executorDelegationOrigin).toEqual({
        workflowId: 'source-workflow-id',
        executionId: executorOptions[0].contextExtensions.executionId,
        currentWorkflow: {
          workflowId: 'source-workflow-id',
          mode: 'deployment',
          deploymentVersionId: 'deployment-version-1',
        },
        principal: {
          kind: 'system',
          serviceId: 'internal',
          workspaceId: 'workspace-source',
          workflowId: 'source-workflow-id',
        },
      })
    })

    it('imports only publisher secret provenance that crosses the curated output boundary', async () => {
      encryptionMockFns.mockDecryptSecret.mockResolvedValueOnce({
        decrypted: 'publisher-secret',
      })
      mockGetPersonalAndWorkspaceEnv.mockResolvedValueOnce({
        personalDecrypted: { SECRET: 'publisher-secret', UNUSED: 'unused-secret' },
        workspaceDecrypted: {},
        personalEncrypted: {
          SECRET: 'publisher-ciphertext',
          UNUSED: 'unused-ciphertext',
        },
        workspaceEncrypted: {},
        decryptionFailures: [],
      })
      let childRegistry: ResolvedSecretTraceRegistry | undefined
      mockExecutorExecute.mockImplementationOnce(async () => {
        childRegistry = executorOptions.at(-1)?.contextExtensions
          .resolvedSecretTraceRegistry as ResolvedSecretTraceRegistry
        expect(childRegistry.recordResolved('SECRET', 'publisher-secret')).toBe(true)
        return {
          success: true,
          output: {},
          logs: [
            {
              blockId: 'b1',
              success: true,
              output: { content: 'value=publisher-secret' },
            },
          ],
        }
      })
      const parentRegistry = new ResolvedSecretTraceRegistry()
      const result = await handler.execute(
        customBlockContext({ resolvedSecretTraceRegistry: parentRegistry }),
        customBlock(),
        {}
      )

      expect(result).toMatchObject({ answer: 'value=publisher-secret', success: true })
      expect(parentRegistry.getActiveMatches()).toEqual([
        {
          plaintext: 'publisher-secret',
          replacement: ANONYMOUS_SECRET_TRACE_REPLACEMENT,
        },
      ])
      expect(childRegistry?.getActiveMatches()).toEqual([
        { plaintext: 'publisher-secret', replacement: '{{SECRET}}' },
      ])
      expect(mockSetResolvedSecretTraceRegistry).toHaveBeenCalledTimes(1)
    })

    it('never forwards the consumer SSE callbacks into the source run', async () => {
      const ctx = customBlockContext({
        onBlockStart: vi.fn(),
        onBlockComplete: vi.fn(),
        onStream: vi.fn(),
        onChildWorkflowInstanceReady: vi.fn(),
      })

      await handler.execute(ctx, customBlock(), {})

      const extensions = executorOptions[0].contextExtensions
      expect(extensions.onStream).toBeUndefined()
      expect(extensions.onChildWorkflowInstanceReady).toBeUndefined()
      expect(extensions.childWorkflowContext).toBeUndefined()
      expect(ctx.onChildWorkflowInstanceReady).not.toHaveBeenCalled()
      // Block markers exist, but they belong to the CHILD's session.
      expect(extensions.onBlockStart).toBeTypeOf('function')
      expect(extensions.onBlockStart).not.toBe(ctx.onBlockStart)
      expect(extensions.onBlockComplete).not.toBe(ctx.onBlockComplete)
    })

    it('records a cancelled child through the cancellation path', async () => {
      // Production shape: the engine reports cancellation as `success: false`
      // plus `status: 'cancelled'` on the ExecutionResult (never on metadata).
      const executionState = {
        blockStates: { 'function-1': { output: { result: 'raw-secret-value' } } },
      }
      mockExecutorExecute.mockResolvedValue({
        success: false,
        output: {},
        status: 'cancelled',
        executionState,
      })

      await handler.execute(customBlockContext(), customBlock(), {}).catch(() => {})

      expect(mockSafeCompleteWithCancellation).toHaveBeenCalledTimes(1)
      expect(mockSafeCompleteWithCancellation).toHaveBeenCalledWith(
        expect.objectContaining({ executionState })
      )
      expect(mockSafeComplete).not.toHaveBeenCalled()
      // Already finalized as cancelled — must not be re-completed as an error.
      expect(mockSafeCompleteWithError).not.toHaveBeenCalled()
    })

    it('fails a custom block whose child paused, naming only the custom block', async () => {
      mockExecutorExecute.mockResolvedValue(pausedChildResult)

      const failure = await handler.execute(customBlockContext(), customBlock(), {}).catch((e) => e)

      expect(failure).toMatchObject({
        consumerFacing: {
          errorType: 'unsupported_pause',
          message:
            'Custom block "Published Block" pauses for an approval or an async wait, which isn\'t supported inside another workflow yet.',
        },
      })
      expect(failure.message).not.toContain('Approve')
      expect(mockSafeComplete).not.toHaveBeenCalled()
      expect(mockSafeCompleteWithError).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ message: `Approve: ${CHILD_PAUSE_REFUSAL}` }),
        })
      )
    })

    it('tells the consumer a custom block child refused to pause', async () => {
      mockExecutorExecute.mockRejectedValue(
        new Error(`Approve: ${CHILD_PAUSE_REFUSAL}`, { cause: new ChildWorkflowPauseError() })
      )

      const failure = await handler.execute(customBlockContext(), customBlock(), {}).catch((e) => e)

      expect(failure.consumerFacing).toMatchObject({ errorType: 'unsupported_pause' })
    })

    it('records the real failure on the child log and hides it from the consumer', async () => {
      mockExecutorExecute.mockRejectedValue(new Error('Function 1: secret internals blew up'))

      await expect(handler.execute(customBlockContext(), customBlock(), {})).rejects.toMatchObject({
        message: expect.stringContaining('Custom block execution failed'),
      })

      expect(mockSafeCompleteWithError).toHaveBeenCalledTimes(1)
      expect(mockSafeCompleteWithError.mock.calls[0][0].error.message).toBe(
        'Function 1: secret internals blew up'
      )
      expect(mockDispose).toHaveBeenCalledTimes(1)
    })

    it('gives the consumer an opaque ref and error class, never the source detail', async () => {
      mockExecutorExecute.mockRejectedValue(new Error('Function 1: secret internals blew up'))

      const error = await handler
        .execute(customBlockContext(), customBlock(), {})
        .catch((e: any) => e)

      expect(error.consumerFacing.errorType).toBe('execution_failed')
      expect(error.consumerFacing.ref).toBeDefined()
      expect(error.message).toContain(error.consumerFacing.ref)
      expect(error.message).not.toContain('secret internals')
      expect(error.childWorkflowName).toBe('Published Block')
      expect(error.childTraceSpans).toEqual([])
      expect(error.executionResult).toBeUndefined()
      // The chain is severed at the trust boundary.
      expect(error.cause).toBeUndefined()
    })

    it('registers the child run BEFORE executing it, and settles it when done', async () => {
      // Ordering is the whole point: a cancelled parent drains while the child is
      // still inside `execute`, so registering after it would find nothing.
      let registeredBeforeExecute = false
      mockExecutorExecute.mockImplementation(async () => {
        registeredBeforeExecute = mockTrackInFlightWork.mock.calls.length === 1
        return { success: true, output: { data: 'ok' } }
      })

      await handler.execute(customBlockContext(), customBlock(), {})

      expect(registeredBeforeExecute).toBe(true)
      const [invokerId, childRun] = mockTrackInFlightWork.mock.calls[0]
      expect(invokerId).toBe('parent-execution-id')
      // Settled in `finally`, so the invoking run's drain can complete.
      await expect(childRun).resolves.toBeUndefined()
    })

    it("holds the invoking run until the child's own in-flight work is done", async () => {
      let finishChildWork: () => void = () => {}
      mockWaitForInFlightWork.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishChildWork = resolve
        })
      )
      mockExecutorExecute.mockRejectedValue(new Error('stopped'))

      const outcome = handler.execute(customBlockContext(), customBlock(), {}).catch(() => {})
      await vi.waitFor(() => expect(mockTrackInFlightWork).toHaveBeenCalled())
      let released = false
      void mockTrackInFlightWork.mock.calls[0][1].then(() => {
        released = true
      })
      await vi.waitFor(() => expect(mockWaitForInFlightWork).toHaveBeenCalled())
      expect(released).toBe(false)

      finishChildWork()
      await outcome
      expect(released).toBe(true)
      const [childExecutionId] = mockWaitForInFlightWork.mock.calls[0]
      expect(childExecutionId).toBe(executorOptions.at(-1)?.contextExtensions.executionId)
    })

    it('never leaks the source workflow name when the child returns success: false', async () => {
      mockExecutorExecute.mockResolvedValue({
        success: false,
        output: {},
        error: 'Function 1: internal detail',
      })

      const error = await handler
        .execute(customBlockContext(), customBlock(), {})
        .catch((e: any) => e)

      expect(error.message).not.toContain('Source Workflow')
      expect(error.message).not.toContain('internal detail')
      expect(error.consumerFacing.errorType).toBe('execution_failed')
      expect(error.childWorkflowName).toBe('Published Block')
    })

    it.each([
      {
        name: 'an undeployed source',
        read: () =>
          mockReadWorkflowDefinitionAsExecutor.mockResolvedValue({
            workflow: { id: 'source-workflow-id', name: 'Source Workflow', variables: {} },
            workspaceId: 'workspace-source',
            state: null,
          }),
        errorType: 'not_deployed',
        message: 'This block’s workflow is not deployed. Redeploy it to use this block.',
        failureKind: 'user',
      },
      {
        name: 'a deleted source',
        read: () =>
          mockReadWorkflowDefinitionAsExecutor.mockRejectedValue(
            new InvalidInternalDelegationBindingError()
          ),
        errorType: 'unavailable',
        message: 'This custom block is no longer available',
        failureKind: 'user',
      },
      {
        name: 'a source that failed to load',
        read: () => mockReadWorkflowDefinitionAsExecutor.mockRejectedValue(databaseFailure()),
        errorType: 'execution_failed',
        message: 'Custom block execution failed',
        failureKind: 'internal',
      },
    ])('tells the consumer about $name without naming it', async (expected) => {
      expected.read()

      const error = await handler
        .execute(customBlockContext(), customBlock(), {})
        .catch((e: unknown) => e)

      expect(error).toMatchObject({
        message: expected.message,
        childWorkflowName: 'Published Block',
        consumerFacing: { errorType: expected.errorType, message: expected.message },
      })
      expect(classifyFailure(error)).toBe(expected.failureKind)
      expectNoQueryDetails(error)
      expect(readableText(error)).not.toContain('source-workflow-id')
      expect(readableText(error)).not.toContain('Source Workflow')
      expect(mockExecutorExecute).not.toHaveBeenCalled()
    })

    it('fails loudly on a legacy row with no curated outputs', async () => {
      // Curation is required at publish; a pre-rule row must not silently fall
      // back to exposing the child's raw terminal state.
      mockGetCustomBlockAuthority.mockResolvedValue({
        workflowId: 'source-workflow-id',
        organizationId: 'org-1',
        ownerUserId: 'owner-9',
        exposedOutputs: [],
        requiredInputIds: [],
      })

      const error = await handler
        .execute(customBlockContext(), customBlock(), {})
        .catch((e: any) => e)

      expect(error.consumerFacing.errorType).toBe('unavailable')
      expect(error.message).toContain('re-publish')
      expect(mockExecutorExecute).not.toHaveBeenCalled()
    })

    it('scopes a selected regular child output through its child workflow', async () => {
      const onStream = vi.fn()
      const onBlockComplete = vi.fn()
      const ctx = {
        ...mockContext,
        workspaceId: 'workspace-1',
        stream: true,
        selectedOutputs: ['child-workflow-id.agent-1_content'],
        onStream,
        onBlockComplete,
      } as unknown as ExecutionContext
      mockFetch.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            data: {
              name: 'Child Workflow',
              workspaceId: 'workspace-1',
              state: {
                blocks: [
                  {
                    id: 'agent-1',
                    type: 'agent',
                    name: 'Agent',
                    metadata: { id: 'agent', name: 'Agent' },
                    position: { x: 0, y: 0 },
                    config: { tool: 'agent', params: {} },
                    inputs: {},
                    outputs: {},
                    subBlocks: {},
                    enabled: true,
                  },
                ],
                edges: [],
                loops: {},
                parallels: {},
              },
            },
          }),
      })

      await handler.execute(ctx, mockBlock, { workflowId: 'child-workflow-id' })

      const extensions = executorOptions[0].contextExtensions
      expect(extensions.stream).toBe(true)
      expect(extensions.selectedOutputs).toEqual(['agent-1_content'])

      const childStream = {
        blockId: 'agent-1',
        stream: new ReadableStream(),
        execution: { success: true, output: {} },
      }
      await extensions.onStream(childStream)
      expect(onStream).toHaveBeenCalledWith({
        ...childStream,
        blockId: 'child-workflow-id.agent-1',
        childWorkflowInstanceId: expect.any(String),
      })

      const completion = {
        output: { content: 'done' },
        executionTime: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
        executionOrder: 1,
        endedAt: '2026-01-01T00:00:00.001Z',
      }
      await extensions.onBlockComplete('agent-1', 'Agent', 'agent', completion)
      expect(onBlockComplete).toHaveBeenCalledWith(
        'agent-1',
        'Agent',
        'agent',
        {
          ...completion,
          outputBlockId: 'child-workflow-id.agent-1',
          childWorkflowInstanceId: expect.any(String),
        },
        undefined,
        undefined
      )
    })
  })

  describe('projectCustomBlockOutput', () => {
    const childResult = {
      success: true,
      output: { data: 'whole result' },
      logs: [{ blockId: 'b1', success: true, output: { data: { x: 42 }, price: 999 } }],
    }

    it('maps each curated output to its named field plus system fields', () => {
      const result = (handler as any).projectCustomBlockOutput(childResult, [
        { blockId: 'b1', path: 'data.x', name: 'answer' },
      ])

      expect(result).toEqual({ answer: 42, success: true })
    })
  })
})

describe('remapCustomBlockInputKeys', () => {
  const childBlocks = {
    start: {
      type: 'start_trigger',
      subBlocks: {
        inputFormat: {
          value: [
            { id: 'f1', name: 'firstName', type: 'string' },
            { id: 'f2', name: 'payload', type: 'object' },
          ],
        },
      },
    },
  }

  it('maps field ids to current names and drops keys with no matching field', () => {
    const out = remapCustomBlockInputKeys(
      { f1: 'Theodore', removed: 'stale' },
      childBlocks as Record<string, unknown>
    )
    expect(out).toEqual({ firstName: 'Theodore' })
    expect('removed' in out).toBe(false)
  })

  it('decodes an object/array input from its JSON-string value (no double-encoding)', () => {
    const out = remapCustomBlockInputKeys(
      { f1: 'Theodore', f2: '"hello"' },
      childBlocks as Record<string, unknown>
    )
    expect(out).toEqual({ firstName: 'Theodore', payload: 'hello' })
  })
})

describe('findMissingRequiredCustomBlockInputs', () => {
  const childBlocks = {
    start: {
      type: 'start_trigger',
      subBlocks: {
        inputFormat: {
          value: [
            { id: 'f1', name: 'firstName', type: 'string' },
            { id: 'f2', name: 'payload', type: 'object' },
            { name: 'legacyField', type: 'string' },
          ],
        },
      },
    },
  } as Record<string, unknown>

  it('flags a required field left empty and reports its display name', () => {
    expect(findMissingRequiredCustomBlockInputs(['f1'], childBlocks, {})).toEqual(['firstName'])
    expect(findMissingRequiredCustomBlockInputs(['f1'], childBlocks, { firstName: '' })).toEqual([
      'firstName',
    ])
    expect(findMissingRequiredCustomBlockInputs(['f1'], childBlocks, { firstName: null })).toEqual([
      'firstName',
    ])
  })

  it('ignores a stale required override whose field was removed from the Start', () => {
    expect(findMissingRequiredCustomBlockInputs(['removed-field'], childBlocks, {})).toEqual([])
  })
})
