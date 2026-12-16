import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/workflows/queries`.
 * Every function is a bare `vi.fn()` (resolves `undefined`) — configure per-test.
 *
 * @example
 * ```ts
 * import { workflowsQueriesMockFns } from '@sim/testing/mocks/workflows-queries.mock'
 *
 * workflowsQueriesMockFns.mockLoadWorkflowReadSnapshot.mockResolvedValue(snapshot)
 * ```
 */
export const workflowsQueriesMockFns = {
  mockListWorkspaceWorkflows: vi.fn(),
  mockListActiveWorkflowsNamed: vi.fn(),
  mockListActiveWorkflowIdsByIdOrName: vi.fn(),
  mockLoadRunSnapshotBlocks: vi.fn(),
  mockIsCustomBlockSourceWorkflow: vi.fn(),
  mockGetActiveWorkflowName: vi.fn(),
  mockLoadWorkflowReadSnapshot: vi.fn(),
  mockLoadWorkflowReadSnapshots: vi.fn(),
  mockListWorkspaceWorkflowItems: vi.fn(),
}

/**
 * Static mock module for `@/lib/workflows/queries`. Covers every runtime export;
 * `MAX_WORKFLOWS_BY_ID_OR_NAME` carries the real value.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/workflows/queries', () => workflowsQueriesMock)
 * ```
 */
export const workflowsQueriesMock = {
  MAX_WORKFLOWS_BY_ID_OR_NAME: 100,
  listWorkspaceWorkflows: workflowsQueriesMockFns.mockListWorkspaceWorkflows,
  listActiveWorkflowsNamed: workflowsQueriesMockFns.mockListActiveWorkflowsNamed,
  listActiveWorkflowIdsByIdOrName: workflowsQueriesMockFns.mockListActiveWorkflowIdsByIdOrName,
  loadRunSnapshotBlocks: workflowsQueriesMockFns.mockLoadRunSnapshotBlocks,
  isCustomBlockSourceWorkflow: workflowsQueriesMockFns.mockIsCustomBlockSourceWorkflow,
  getActiveWorkflowName: workflowsQueriesMockFns.mockGetActiveWorkflowName,
  loadWorkflowReadSnapshot: workflowsQueriesMockFns.mockLoadWorkflowReadSnapshot,
  loadWorkflowReadSnapshots: workflowsQueriesMockFns.mockLoadWorkflowReadSnapshots,
  listWorkspaceWorkflowItems: workflowsQueriesMockFns.mockListWorkspaceWorkflowItems,
}
