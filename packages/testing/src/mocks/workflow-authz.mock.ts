import { vi } from 'vitest'

/**
 * Real `WorkflowLockedError` subclass used by tests so `instanceof` checks in
 * route handlers behave the same as in production. Mirrors the shape exported
 * by `@sim/platform-authz/workflow`.
 */
class MockWorkflowLockedError extends Error {
  readonly status = 423

  constructor(message = 'Workflow is locked') {
    super(message)
    this.name = 'WorkflowLockedError'
  }
}

/**
 * Real `FolderLockedError` subclass used by tests so `instanceof` checks in
 * route handlers behave the same as in production. Mirrors the shape exported
 * by `@sim/platform-authz/workflow`.
 */
class MockFolderLockedError extends Error {
  readonly status = 423

  constructor(message = 'Folder is locked') {
    super(message)
    this.name = 'FolderLockedError'
  }
}

/**
 * Real `FolderNotFoundError` subclass used by tests so `instanceof` checks in
 * route handlers behave the same as in production. Mirrors the shape exported
 * by `@sim/platform-authz/workflow`.
 */
class MockFolderNotFoundError extends Error {
  readonly status = 400

  constructor(message = 'Target folder not found') {
    super(message)
    this.name = 'FolderNotFoundError'
  }
}

/**
 * Controllable mocks for the `@sim/platform-authz/workflow` entry.
 *
 * Defaults assume permissive access (no lock, write allowed). Override with
 * `mockResolvedValue` per test when exercising the lock/permission paths.
 *
 * @example
 * ```ts
 * import { workflowAuthzMockFns } from '@sim/testing/mocks/workflow-authz.mock'
 *
 * workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission.mockResolvedValue({
 *   allowed: true,
 *   status: 200,
 *   workflow: { id: 'wf-1' },
 *   workspacePermission: 'admin',
 * })
 * ```
 */
export const workflowAuthzMockFns = {
  mockAuthorizeWorkflowByWorkspacePermission: vi.fn(),
  mockGetActiveWorkflowContext: vi.fn(),
  mockGetActiveWorkflowRecord: vi.fn(),
  mockAssertWorkflowMutable: vi.fn().mockResolvedValue(undefined),
  mockAssertFolderMutable: vi.fn().mockResolvedValue(undefined),
  mockIsFolderInWorkspace: vi.fn().mockResolvedValue(true),
  mockAssertFolderInWorkspace: vi.fn().mockResolvedValue(undefined),
  mockBuildFolderLockTree: vi.fn(() => new Map()),
  mockLoadFolderLockTree: vi.fn().mockResolvedValue(new Map()),
  mockAssertFolderMutableInTree: vi.fn(),
  mockAssertWorkflowMutableInTree: vi.fn(),
}

/**
 * Static mock module for `@sim/platform-authz/workflow`.
 *
 * @example
 * ```ts
 * vi.mock('@sim/platform-authz/workflow', () => workflowAuthzMock)
 * ```
 */
export const workflowAuthzMock = {
  authorizeWorkflowByWorkspacePermission:
    workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission,
  getActiveWorkflowContext: workflowAuthzMockFns.mockGetActiveWorkflowContext,
  getActiveWorkflowRecord: workflowAuthzMockFns.mockGetActiveWorkflowRecord,
  assertWorkflowMutable: workflowAuthzMockFns.mockAssertWorkflowMutable,
  assertFolderMutable: workflowAuthzMockFns.mockAssertFolderMutable,
  isFolderInWorkspace: workflowAuthzMockFns.mockIsFolderInWorkspace,
  assertFolderInWorkspace: workflowAuthzMockFns.mockAssertFolderInWorkspace,
  buildFolderLockTree: workflowAuthzMockFns.mockBuildFolderLockTree,
  loadFolderLockTree: workflowAuthzMockFns.mockLoadFolderLockTree,
  assertFolderMutableInTree: workflowAuthzMockFns.mockAssertFolderMutableInTree,
  assertWorkflowMutableInTree: workflowAuthzMockFns.mockAssertWorkflowMutableInTree,
  WorkflowLockedError: MockWorkflowLockedError,
  FolderLockedError: MockFolderLockedError,
  FolderNotFoundError: MockFolderNotFoundError,
}
