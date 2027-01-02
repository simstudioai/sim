import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { describe, expect, it, vi } from 'vitest'

const { mockGetHostContext, mockGetSurfaceContext } = vi.hoisted(() => ({
  mockGetHostContext: vi.fn(),
  mockGetSurfaceContext: vi.fn(),
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(() => undefined) })),
}))
vi.mock('@/lib/workspaces/host-context', () => ({
  getWorkspaceHostContextForViewer: mockGetHostContext,
}))
vi.mock('@/lib/organizations/surface', () => ({
  getOrganizationSurfaceContext: mockGetSurfaceContext,
}))
vi.mock('@/app/workspace/[workspaceId]/home/home', () => ({ Home: () => null }))
vi.mock('@/components/home', () => ({ HomeFallback: () => null }))

import HomePage from '@/app/workspace/[workspaceId]/home/page'

describe('workspace Home page', () => {
  it("renders once the session is read, without waiting for the organization's Home sections", async () => {
    authMockFns.mockGetSession.mockResolvedValue({ user: { id: 'user-1', name: 'Ada' } })
    mockGetHostContext.mockResolvedValue({
      hostOrganizationId: 'org-1',
      viewer: { isHostOrganizationMember: true },
    })
    mockGetSurfaceContext.mockReturnValue(new Promise(() => {}))

    let rendered = false
    void HomePage({ params: Promise.resolve({ workspaceId: 'workspace-1' }) }).then(() => {
      rendered = true
    })

    await vi.waitFor(() => expect(rendered).toBe(true))
  })
})
