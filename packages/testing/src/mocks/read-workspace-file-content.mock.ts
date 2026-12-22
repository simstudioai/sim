import { vi } from 'vitest'

/** A copy of `fileOperations.readContent` from `@/lib/workspace-files/application/operations`. */
const FILES_READ_CONTENT_OPERATION = {
  id: 'files.read_content',
  oauthScope: 'api:read',
  minimumRole: 'read',
  workspaceApiKey: 'allow',
  capability: 'files.use',
  contentDelivery: 'sourced',
  principalKinds: [
    'session',
    'personal_api_key',
    'oauth_access_token',
    'workspace_api_key',
    'delegated',
  ],
  delegatedServices: ['copilot', 'executor'],
} as const

/** `WORKSPACE_FILES_DELEGATION_AUDIENCE`, exposed by every workspace-file use case. */
const WORKSPACE_FILES_DELEGATION_AUDIENCE = 'sim:workspace-files'

/**
 * Controllable mock functions for `@/lib/workspace-files/application/read-workspace-file-content`.
 * Every function is a bare `vi.fn()`: the use case's `execute` knob (`mockReadWorkspaceFileContent`)
 * and its `authorize` knob (`mockReadWorkspaceFileContentAuthorize`).
 *
 * @example
 * ```ts
 * import { readWorkspaceFileContentMockFns } from '@sim/testing/mocks/read-workspace-file-content.mock'
 *
 * readWorkspaceFileContentMockFns.mockReadWorkspaceFileContent.mockResolvedValue({ file, content })
 * ```
 */
export const readWorkspaceFileContentMockFns = {
  mockReadWorkspaceFileContent: vi.fn(),
  mockReadWorkspaceFileContentAuthorize: vi.fn(),
}

/**
 * Static mock module for `@/lib/workspace-files/application/read-workspace-file-content`. The use
 * case is `{ operation, delegationAudience, authorize, execute }` with a copy of the real
 * `files.read_content` operation; a test whose code checks operation identity through a Copilot
 * adapter spreads this mock and substitutes the real operation.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/workspace-files/application/read-workspace-file-content', () => readWorkspaceFileContentMock)
 * ```
 */
export const readWorkspaceFileContentMock = {
  readWorkspaceFileContent: {
    operation: FILES_READ_CONTENT_OPERATION,
    delegationAudience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
    authorize: readWorkspaceFileContentMockFns.mockReadWorkspaceFileContentAuthorize,
    execute: readWorkspaceFileContentMockFns.mockReadWorkspaceFileContent,
  },
}
