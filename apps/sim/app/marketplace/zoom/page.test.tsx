import { isValidElement } from 'react'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { knowledgeAvailabilityMock } from '@sim/testing/mocks/knowledge-availability.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { describe, expect, it, vi } from 'vitest'

const { landing } = vi.hoisted(() => ({ landing: vi.fn() }))

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/organizations/surface', () => ({ resolveOrganizationLanding: landing }))
vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)

import ZoomMarketplacePage from '@/app/marketplace/zoom/page'

describe('Zoom Marketplace installation', () => {
  it('returns signed-out visitors to the install link after login', async () => {
    authMockFns.mockGetSession.mockResolvedValueOnce(null)

    await expect(ZoomMarketplacePage()).rejects.toThrow(
      'NEXT_REDIRECT:/login?callbackUrl=%2Fmarketplace%2Fzoom'
    )
  })

  it('opens Zoom in the resolved organization when the active membership has changed', async () => {
    authMockFns.mockGetSession.mockResolvedValueOnce({
      user: { id: 'member' },
      session: { activeOrganizationId: 'former' },
    })
    landing.mockResolvedValueOnce('current')

    await expect(ZoomMarketplacePage()).rejects.toThrow(
      'NEXT_REDIRECT:/o/current/integrations?integration=source:zoom'
    )
  })

  it('does not redirect to a stale organization when the visitor has no memberships', async () => {
    authMockFns.mockGetSession.mockResolvedValueOnce({
      user: { id: 'member' },
      session: { activeOrganizationId: 'former' },
    })
    landing.mockResolvedValueOnce(null)

    expect(isValidElement(await ZoomMarketplacePage())).toBe(true)
  })
})
