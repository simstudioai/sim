import { createMockRequest } from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import {
  organizationMembershipMock,
  organizationMembershipMockFns,
} from '@sim/testing/mocks/organization-membership.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { rateLimiterMock, rateLimiterMockFns } from '@sim/testing/mocks/rate-limiter.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockPollApproval,
  mockCompleteApproval,
  mockReleaseMint,
  mockGenerateCopilotApiKey,
  mockCreatePersonalApiKey,
  mockCreateWorkspaceApiKey,
} = vi.hoisted(() => ({
  mockPollApproval: vi.fn(),
  mockCompleteApproval: vi.fn(),
  mockReleaseMint: vi.fn(),
  mockGenerateCopilotApiKey: vi.fn(),
  mockCreatePersonalApiKey: vi.fn(),
  mockCreateWorkspaceApiKey: vi.fn(),
}))

vi.mock('@/lib/cli-auth/approval-store', () => ({
  pollApproval: mockPollApproval,
  completeApproval: mockCompleteApproval,
  releaseMint: mockReleaseMint,
}))

vi.mock('@/lib/mothership/server/api-keys', () => ({
  generateCopilotApiKey: mockGenerateCopilotApiKey,
  CopilotApiKeyError: class extends Error {},
}))

vi.mock('@/lib/api-key/orchestration', () => ({
  performCreatePersonalApiKey: mockCreatePersonalApiKey,
  performCreateWorkspaceApiKey: mockCreateWorkspaceApiKey,
}))

vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

import { POST } from '@/app/api/cli/auth/poll/route'

const poll = (request: Parameters<typeof POST>[0]) => POST(request, createRouteContext({}))

const mockEnforceIpRateLimit = rateLimiterMockFns.mockEnforceIpRateLimit
const mockGetUserPermissionConfig = permissionGroupsResolveMockFns.mockGetUserPermissionConfig
const mockGetOrgPermissionConfig =
  permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization
const mockGetPermissions = permissionsMockFns.mockGetUserEntityPermissions
const mockGetUserOrganization = organizationMembershipMockFns.mockGetUserOrganization

const REQUEST = 'a'.repeat(43)
const VERIFIER = 'b'.repeat(43)

function pollRequest(body: Record<string, unknown>) {
  return createMockRequest('POST', body)
}

/** What `pollApproval` returns for an approval recorded at the given scope. */
function approved(overrides: Record<string, unknown> = {}) {
  return {
    status: 'approved',
    userId: 'user-1',
    scope: 'copilot',
    workspaceId: null,
    workspaceBound: false,
    access: 'write',
    expiresInDays: null,
    ...overrides,
  }
}

/** The name the terminal shows when it asks the caller to revoke a key it refused. */
const CLI_KEY_NAME = expect.stringMatching(/^CLI \(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}Z\)$/)

describe('POST /api/cli/auth/poll', () => {
  beforeEach(() => {
    mockEnforceIpRateLimit.mockResolvedValue(null)
    mockGenerateCopilotApiKey.mockResolvedValue({ id: 'key-1', apiKey: 'sk-test' })
    mockCreatePersonalApiKey.mockResolvedValue({
      success: true,
      key: { id: 'key-2', name: 'CLI', key: 'sim_personal', createdAt: new Date() },
    })
    mockCreateWorkspaceApiKey.mockResolvedValue({
      success: true,
      key: { id: 'key-3', name: 'CLI', key: 'sim_workspace', createdAt: new Date() },
    })
    mockCompleteApproval.mockResolvedValue(undefined)
    mockReleaseMint.mockResolvedValue(undefined)
    mockGetPermissions.mockResolvedValue('admin')
    mockGetUserPermissionConfig.mockResolvedValue(null)
    mockGetOrgPermissionConfig.mockResolvedValue(null)
    mockGetUserOrganization.mockResolvedValue({ organizationId: 'org-1' })
  })

  it('mints, then consumes the approval, once approved', async () => {
    mockPollApproval.mockResolvedValue(approved())
    const response = await poll(pollRequest({ request: REQUEST, verifier: VERIFIER }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      status: 'complete',
      key: { id: 'key-1', apiKey: 'sk-test', name: CLI_KEY_NAME },
      scope: 'copilot',
      workspaceId: null,
      workspaceBound: false,
    })
    // Second precision, not day: a date-only name made the second login of the
    // day fail after the user had already approved in the browser.
    expect(mockGenerateCopilotApiKey).toHaveBeenCalledWith('user-1', CLI_KEY_NAME, {
      source: 'cli',
      request: expect.any(Request),
    })
    expect(mockCompleteApproval).toHaveBeenCalledWith(REQUEST)
    expect(mockReleaseMint).not.toHaveBeenCalled()
  })

  it('scope comes from the approval, never from the poll body', async () => {
    mockPollApproval.mockResolvedValue(approved({ scope: 'copilot' }))
    const response = await poll(
      pollRequest({ request: REQUEST, verifier: VERIFIER, scope: 'platform' })
    )
    await expect(response.json()).resolves.toMatchObject({ scope: 'copilot' })
    expect(mockCreatePersonalApiKey).not.toHaveBeenCalled()
  })

  it('mints with the access and lifetime the approval recorded', async () => {
    mockPollApproval.mockResolvedValue(
      approved({ scope: 'platform', access: 'read', expiresInDays: 30 })
    )
    const before = Date.now()
    const response = await poll(pollRequest({ request: REQUEST, verifier: VERIFIER }))
    expect(response.status).toBe(200)
    const [params] = mockCreatePersonalApiKey.mock.calls[0]
    expect(params.access).toBe('read')
    const lifetimeDays = (new Date(params.expiresAt).getTime() - before) / (24 * 60 * 60 * 1000)
    expect(lifetimeDays).toBeGreaterThanOrEqual(30)
    expect(lifetimeDays).toBeLessThan(30.01)
  })

  /**
   * `/api/cli/auth/approve` is where the session exists to check workspace-admin
   * permission and the `api_keys.manage` capability, so it must be impossible to
   * reach a workspace-key mint by driving this endpoint instead.
   */
  describe('cannot be driven past the approval-time capability gate', () => {
    it('ignores a workspace binding asserted by the poll body', async () => {
      mockPollApproval.mockResolvedValue(approved({ scope: 'platform' }))

      const response = await poll(
        pollRequest({
          request: REQUEST,
          verifier: VERIFIER,
          workspaceId: 'ws-1',
          bindKeyToWorkspace: true,
        })
      )

      expect(response.status).toBe(200)
      expect(mockCreateWorkspaceApiKey).not.toHaveBeenCalled()
      expect(mockCreatePersonalApiKey).toHaveBeenCalled()
      await expect(response.json()).resolves.toMatchObject({
        workspaceId: null,
        workspaceBound: false,
      })
    })

    it('mints nothing at all when approval was refused, however often it is polled', async () => {
      // A refusal at approve writes no record, so the store answers `pending`
      // forever — there is no state here for a caller to advance.
      mockPollApproval.mockResolvedValue({ status: 'pending' })

      for (let attempt = 0; attempt < 3; attempt++) {
        const response = await poll(pollRequest({ request: REQUEST, verifier: VERIFIER }))
        expect(response.status).toBe(200)
        await expect(response.json()).resolves.toEqual({ status: 'pending' })
      }

      expect(mockCreateWorkspaceApiKey).not.toHaveBeenCalled()
      expect(mockCreatePersonalApiKey).not.toHaveBeenCalled()
      expect(mockGenerateCopilotApiKey).not.toHaveBeenCalled()
    })
  })

  /** The approval is consent recorded before the poll; what changed since must stop the key. */
  describe('asks again before it mints', () => {
    function expectRefusedWithoutMint(response: Response, status: number) {
      expect(response.status).toBe(status)
      expect(mockGenerateCopilotApiKey).not.toHaveBeenCalled()
      expect(mockCreatePersonalApiKey).not.toHaveBeenCalled()
      expect(mockCreateWorkspaceApiKey).not.toHaveBeenCalled()
      expect(mockCompleteApproval).toHaveBeenCalledWith(REQUEST)
    }

    it('refuses when the group withdrew CLI access after approval', async () => {
      mockPollApproval.mockResolvedValue(approved())
      mockGetOrgPermissionConfig.mockResolvedValue({ disableCliAccess: true })

      expectRefusedWithoutMint(
        await poll(pollRequest({ request: REQUEST, verifier: VERIFIER })),
        403
      )
    })

    it('refuses a workspace key once the approver is no longer a workspace admin', async () => {
      mockPollApproval.mockResolvedValue(
        approved({ scope: 'platform', workspaceId: 'ws-1', workspaceBound: true })
      )
      mockGetPermissions.mockResolvedValue('write')

      expectRefusedWithoutMint(
        await poll(pollRequest({ request: REQUEST, verifier: VERIFIER })),
        403
      )
    })

    it('refuses once the approver has left the workspace', async () => {
      mockPollApproval.mockResolvedValue(approved({ scope: 'platform', workspaceId: 'ws-1' }))
      mockGetPermissions.mockResolvedValue(null)

      expectRefusedWithoutMint(
        await poll(pollRequest({ request: REQUEST, verifier: VERIFIER })),
        404
      )
    })

    it('keeps the approval for a later poll when the check fails to run', async () => {
      mockPollApproval.mockResolvedValue(approved({ scope: 'platform', workspaceId: 'ws-1' }))
      mockGetPermissions.mockRejectedValue(new Error('connection reset'))

      const response = await poll(pollRequest({ request: REQUEST, verifier: VERIFIER }))

      expect(response.status).toBe(503)
      expect(mockReleaseMint).toHaveBeenCalledWith(REQUEST)
      expect(mockCompleteApproval).not.toHaveBeenCalled()
      expect(mockCreatePersonalApiKey).not.toHaveBeenCalled()
    })

    it('refuses a workspace key once the group withholds API key management there', async () => {
      mockPollApproval.mockResolvedValue(
        approved({ scope: 'platform', workspaceId: 'ws-1', workspaceBound: true })
      )
      mockGetUserPermissionConfig.mockResolvedValue({ hideApiKeysTab: true })

      expectRefusedWithoutMint(
        await poll(pollRequest({ request: REQUEST, verifier: VERIFIER })),
        403
      )
    })
  })

  it('releases the reservation (keeps the approval) when minting fails', async () => {
    mockPollApproval.mockResolvedValue(approved())
    mockGenerateCopilotApiKey.mockRejectedValue(new Error('mothership down'))
    const response = await poll(pollRequest({ request: REQUEST, verifier: VERIFIER }))
    expect(response.status).toBe(500)
    expect(mockReleaseMint).toHaveBeenCalledWith(REQUEST)
    expect(mockCompleteApproval).not.toHaveBeenCalled()
  })

  it('still returns the key when post-mint cleanup fails — never releases the lock', async () => {
    mockPollApproval.mockResolvedValue(approved())
    mockCompleteApproval.mockRejectedValue(new Error('redis blip'))
    const response = await poll(pollRequest({ request: REQUEST, verifier: VERIFIER }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      status: 'complete',
      key: { id: 'key-1', apiKey: 'sk-test', name: CLI_KEY_NAME },
      scope: 'copilot',
      workspaceId: null,
      workspaceBound: false,
    })
    // A cleanup failure must not release the mint lock — that would allow a re-mint.
    expect(mockReleaseMint).not.toHaveBeenCalled()
  })
})
