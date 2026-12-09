import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@/hooks/queries/credentials', () => ({ useWorkspaceCredential: vi.fn() }))

import { listOrganizationOAuthCredentialsContract } from '@/lib/api/contracts/organization-credentials'
import { fetchOAuthCredentials } from '@/hooks/queries/oauth/credentials'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

beforeEach(() => {
  mockRequestJson.mockReset()
})

describe('connector credential listing', () => {
  it('does not report a partial credential list as successful when service-account access fails', async () => {
    const failure = new Error('Access denied')
    mockRequestJson.mockImplementation((contract) =>
      contract === listOrganizationOAuthCredentialsContract
        ? Promise.resolve({ credentials: [] })
        : Promise.reject(failure)
    )

    await expect(
      fetchOAuthCredentials({ organizationId: 'org-1', providerId: 'google-drive' })
    ).rejects.toBe(failure)
  })
})
