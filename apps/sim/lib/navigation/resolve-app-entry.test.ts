import {
  knowledgeAvailabilityMock,
  knowledgeAvailabilityMockFns,
} from '@sim/testing/mocks/knowledge-availability.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockResolveOrganizationLanding } = vi.hoisted(() => ({
  mockResolveOrganizationLanding: vi.fn(),
}))

vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)

vi.mock('@/lib/organizations/surface', () => ({
  resolveOrganizationLanding: mockResolveOrganizationLanding,
}))

import {
  resolveOrganizationEntryPath,
  resolveRolledOutOrganizationId,
} from '@/lib/navigation/resolve-app-entry'

const mockSearchAvailable = knowledgeAvailabilityMockFns.mockIsKnowledgeMemberAccessAvailable

describe('resolveOrganizationEntryPath', () => {
  beforeEach(() => {
    mockSearchAvailable.mockResolvedValue(true)
  })

  it('returns no organization destination for a nonmember with a stale active organization', async () => {
    mockResolveOrganizationLanding.mockResolvedValue(null)
    const session = {
      user: { id: 'viewer' },
      session: { activeOrganizationId: 'former-organization' },
    }

    await expect(resolveOrganizationEntryPath(session)).resolves.toBeNull()
    expect(mockResolveOrganizationLanding).toHaveBeenCalledWith('viewer', 'former-organization')
    expect(mockSearchAvailable).not.toHaveBeenCalled()
  })
})

describe('resolveRolledOutOrganizationId', () => {
  beforeEach(() => {
    mockSearchAvailable.mockResolvedValue(true)
  })

  it('names the organization only when its surface would keep the viewer', async () => {
    mockResolveOrganizationLanding.mockResolvedValue('org-1')
    await expect(resolveRolledOutOrganizationId({ user: { id: 'viewer' } })).resolves.toBe('org-1')

    mockSearchAvailable.mockResolvedValue(false)
    await expect(resolveRolledOutOrganizationId({ user: { id: 'viewer' } })).resolves.toBeNull()
  })
})
