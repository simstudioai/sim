/**
 * Focused tests for the registry store's `loadWorkflowState` after the
 * workflow-state cache collapse: it hydrates the shared
 * `workflowKeys.state(id)` entry via `fetchQuery` (always-fresh,
 * `staleTime: 0`) and projects the envelope into the workflow / sub-block /
 * variables / deployment stores, guarding against superseded responses.
 */
import { QueryClient } from '@tanstack/react-query'
import { afterAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'

const { sharedQueryClient } = vi.hoisted(() => ({
  sharedQueryClient: { current: null as unknown },
}))

const { replaceWorkflowState, initializeFromWorkflow, setVariablesState, clearError } = vi.hoisted(
  () => ({
    replaceWorkflowState: vi.fn(),
    initializeFromWorkflow: vi.fn(),
    setVariablesState: vi.fn(),
    clearError: vi.fn(),
  })
)

vi.mock('@/stores/workflows/workflow/store', () => ({
  useWorkflowStore: {
    getState: () => ({ replaceWorkflowState, blocks: {} }),
    setState: vi.fn(),
  },
}))

vi.mock('@/stores/workflows/subblock/store', () => ({
  useSubBlockStore: {
    getState: () => ({ initializeFromWorkflow }),
    setState: vi.fn(),
  },
}))

vi.mock('@/stores/variables/store', () => ({
  useVariablesStore: {
    getState: () => ({ variables: {} }),
    setState: (updater: unknown) => setVariablesState(updater),
  },
}))

vi.mock('@/stores/operation-queue/store', () => ({
  useOperationQueueStore: {
    getState: () => ({ clearError }),
  },
}))

vi.mock('@/hooks/queries/utils/invalidate-workflow-lists', () => ({
  invalidateWorkflowLists: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/stores/workflows/utils', () => ({
  getUniqueBlockName: vi.fn(),
  regenerateBlockIds: vi.fn(),
}))

vi.mock('@/lib/workflows/autolayout/constants', () => ({
  DEFAULT_DUPLICATE_OFFSET: { x: 0, y: 0 },
}))

vi.mock('@/hooks/queries/deployments', () => ({
  deploymentKeys: {
    infos: () => ['deployments', 'info'],
    info: (workflowId: string | null) => ['deployments', 'info', workflowId ?? ''],
  },
}))

import * as requestModule from '@/lib/api/client/request'
import * as getQueryClientModule from '@/hooks/queries/utils/get-query-client'
import { useVariablesStore } from '@/stores/variables/store'
import * as canvasModule from '@/stores/workflows/canvas'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

/**
 * Spy on the real module namespaces instead of vi.mock: under `isolate: false`
 * shared consumers (`@/hooks/queries/utils/fetch-workflow-envelope`, the
 * registry store) may be cached across test files, so patching the real
 * namespaces is the only wiring that composes — and vi.mock here would leak
 * this file's fixtures into later files that share those consumers.
 */
let mockRequestJson: MockInstance<typeof requestModule.requestJson>
let getQueryClientSpy: MockInstance<typeof getQueryClientModule.getQueryClient>
let getCanvasStoresSpy: MockInstance<typeof canvasModule.getCanvasStores>
beforeEach(() => {
  getCanvasStoresSpy = vi.spyOn(canvasModule, 'getCanvasStores').mockReturnValue({
    workflow: useWorkflowStore,
    subBlock: useSubBlockStore,
    variables: useVariablesStore,
    syncLocalDraftFromServer: vi.fn(),
  })
  mockRequestJson = vi.spyOn(requestModule, 'requestJson')
  getQueryClientSpy = vi
    .spyOn(getQueryClientModule, 'getQueryClient')
    .mockImplementation(() => sharedQueryClient.current as QueryClient)
})

afterAll(() => {
  mockRequestJson.mockRestore()
  getQueryClientSpy.mockRestore()
  getCanvasStoresSpy.mockRestore()
})

function makeEnvelope(overrides: Record<string, unknown> = {}) {
  return {
    id: 'wf-1',
    isDeployed: true,
    deployedAt: new Date('2026-01-01T00:00:00.000Z'),
    isPublicApi: false,
    state: {
      blocks: { b1: { id: 'b1' } },
      edges: [],
      loops: {},
      parallels: {},
    },
    variables: { v1: { id: 'v1', workflowId: 'wf-1', name: 'x' } },
    ...overrides,
  }
}

describe('registry store loadWorkflowState (collapsed cache)', () => {
  beforeEach(() => {
    getQueryClientSpy.mockImplementation(() => sharedQueryClient.current as QueryClient)
    // The store dispatches an `active-workflow-changed` CustomEvent on the
    // window; provide a minimal stub under the node environment.
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    sharedQueryClient.current = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    // Reset store to a clean state with a workspace scope so loadWorkflowState
    // does not bail on the missing-workspace guard.
    useWorkflowRegistry.setState({
      activeWorkflowId: null,
      error: null,
      hydration: {
        phase: 'idle',
        workspaceId: 'ws-1',
        workflowId: null,
        requestId: null,
        error: null,
      },
    })
  })

  it('preserves the cached in-flight deployment attempt across envelope hydration', async () => {
    const client = sharedQueryClient.current as QueryClient
    const preparingAttempt = {
      id: 'op-1',
      deploymentVersionId: 'dv-1',
      version: 2,
      action: 'deploy',
      status: 'preparing',
      readiness: { webhooks: 'pending', schedules: 'pending', mcp: 'pending' },
      requestedAt: '2026-07-14T00:00:00.000Z',
      activatedAt: null,
      error: null,
    }
    client.setQueryData(['deployments', 'info', 'wf-1'], {
      isDeployed: false,
      deployedAt: null,
      apiKey: 'Workspace API keys',
      needsRedeployment: true,
      isPublicApi: false,
      warnings: ['Deployment preparation is queued'],
      activeDeployment: null,
      latestDeploymentAttempt: preparingAttempt,
    })
    mockRequestJson.mockResolvedValue({ data: makeEnvelope({ isDeployed: false }) })

    await useWorkflowRegistry.getState().loadWorkflowState('wf-1')

    const deploymentInfo = client.getQueryData(['deployments', 'info', 'wf-1'])
    expect(deploymentInfo).toMatchObject({
      isDeployed: false,
      apiKey: 'Workspace API keys',
      needsRedeployment: true,
      warnings: ['Deployment preparation is queued'],
      latestDeploymentAttempt: { id: 'op-1', status: 'preparing' },
    })
  })

  it('discards a superseded response via the staleness guard', async () => {
    // First load (wf-1) is in-flight; a second load (wf-2) supersedes the
    // hydration workflowId, then wf-1 finally resolves. The guard compares the
    // current hydration workflowId/requestId against the resolving request and
    // must discard the now-stale wf-1 projection.
    let resolveFirst: (value: unknown) => void = () => {}
    const firstPending = new Promise((resolve) => {
      resolveFirst = resolve
    })

    mockRequestJson
      .mockImplementationOnce(() => firstPending)
      .mockImplementationOnce(() => Promise.resolve({ data: makeEnvelope({ id: 'wf-2' }) }))

    const firstLoad = useWorkflowRegistry.getState().loadWorkflowState('wf-1')
    const secondLoad = useWorkflowRegistry.getState().loadWorkflowState('wf-2')
    await secondLoad

    expect(useWorkflowRegistry.getState().activeWorkflowId).toBe('wf-2')
    const projectionsAfterSecond = replaceWorkflowState.mock.calls.length

    resolveFirst({ data: makeEnvelope({ id: 'wf-1' }) })
    await firstLoad

    // The stale wf-1 result must not project again — hydration is now wf-2.
    expect(replaceWorkflowState.mock.calls.length).toBe(projectionsAfterSecond)
    expect(useWorkflowRegistry.getState().activeWorkflowId).toBe('wf-2')
  })

  it('does not show a stale load error after switching to another workflow', async () => {
    let rejectFirst: (reason: Error) => void = () => {}
    const firstPending = new Promise<never>((_resolve, reject) => {
      rejectFirst = reject
    })
    mockRequestJson
      .mockImplementationOnce(() => firstPending)
      .mockResolvedValueOnce({ data: makeEnvelope({ id: 'wf-2' }) })

    const firstLoad = useWorkflowRegistry.getState().setActiveWorkflow('wf-1')
    await useWorkflowRegistry.getState().setActiveWorkflow('wf-2')
    rejectFirst(new Error('Previous workflow failed to load'))
    await firstLoad

    expect(useWorkflowRegistry.getState().activeWorkflowId).toBe('wf-2')
    expect(useWorkflowRegistry.getState().hydration).toMatchObject({
      phase: 'ready',
      workflowId: 'wf-2',
      error: null,
    })
  })

  it('drops an activation whose workspace changed while its state was loading', async () => {
    mockRequestJson.mockResolvedValue({ data: makeEnvelope() })

    const activation = useWorkflowRegistry.getState().setActiveWorkflow('wf-1')
    useWorkflowRegistry.getState().switchToWorkspace('ws-2')
    await activation

    expect(useWorkflowRegistry.getState().activeWorkflowId).toBeNull()
    expect(useWorkflowRegistry.getState().hydration).toMatchObject({
      phase: 'idle',
      workspaceId: 'ws-2',
      workflowId: null,
    })
  })
})
