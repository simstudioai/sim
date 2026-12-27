import { vi } from 'vitest'

/** Shape of `ReadWorkflowDefinitionAsExecutorInput` from `@/lib/internal/workflows/read-definition`. */
interface MockReadWorkflowDefinitionAsExecutorInput {
  origin: { workflowId: string; subjectUserId?: string; executionId?: string }
  workflowId: string
  state: 'draft' | 'deployed'
}

/**
 * Controllable mock functions for `@/lib/internal/workflows/read-definition`.
 *
 * Default: `mockReadWorkflowDefinitionAsExecutor` rejects, so a test that reads a
 * workflow it never stored fails loudly instead of loading `undefined`.
 *
 * @example
 * ```ts
 * import { internalWorkflowsReadDefinitionMockFns } from '@sim/testing/mocks/internal-workflows-read-definition.mock'
 *
 * internalWorkflowsReadDefinitionMockFns.mockReadWorkflowDefinitionAsExecutor.mockResolvedValueOnce({
 *   workflow: { id: 'child', name: 'Child', variables: {} },
 *   workspaceId: 'workspace-1',
 *   state: { blocks: {}, edges: [], loops: {}, parallels: {} },
 * })
 * ```
 */
export const internalWorkflowsReadDefinitionMockFns = {
  mockReadWorkflowDefinitionAsExecutor: vi.fn(
    async (input: MockReadWorkflowDefinitionAsExecutorInput): Promise<unknown> => {
      throw new Error(`No workflow definition is mocked for ${input.workflowId}`)
    }
  ),
}

/**
 * Static mock module for `@/lib/internal/workflows/read-definition`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/internal/workflows/read-definition', () => internalWorkflowsReadDefinitionMock)
 * ```
 */
export const internalWorkflowsReadDefinitionMock = {
  readWorkflowDefinitionAsExecutor:
    internalWorkflowsReadDefinitionMockFns.mockReadWorkflowDefinitionAsExecutor,
}
