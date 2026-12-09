/**
 * @vitest-environment jsdom
 */

import { act, type ReactNode } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import type { SubscriptionOfferDetails } from '@/lib/api/contracts/subscription-offers'

const { mockClearUserData } = vi.hoisted(() => ({
  mockClearUserData: vi.fn(),
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

vi.mock('@/stores', () => ({ clearUserData: mockClearUserData }))

vi.mock('@/lib/auth/client', () => authClientMock)

vi.mock('@/app/invite/components', () => ({
  InviteLayout: ({ children }: { children: ReactNode }) => children,
  InviteStatusCard: ({
    actions = [],
  }: {
    actions?: Array<{ label: string; onClick: () => void; disabled?: boolean; loading?: boolean }>
  }) =>
    actions.map((action) => (
      <button
        key={action.label}
        type='button'
        onClick={action.onClick}
        disabled={action.disabled || action.loading}
      >
        {action.label}
      </button>
    )),
}))

import SubscriptionOfferClaim from '@/app/offers/claim/[id]/subscription-offer-claim'

const mockPush = nextNavigationMockFns.router.push
nextNavigationMockFns.mockUseParams.mockReturnValue({ id: 'offer-1' })

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
const { mockUseSession, mockSignOut } = authClientMockFns
const { getSession: mockGetSession } = authClientMockFns.mockClient

const ORGANIZATION_ID = 'organization-1'
const SETUP_POLL_MS = 5_000
const CALLBACK = encodeURIComponent('/offers/claim/offer-1?token=token-1')

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient
let details: SubscriptionOfferDetails
let detailsError: ApiClientError | null
/** What the server reports for the claim's setup once it is claimed. */
let claimedSetup: NonNullable<SubscriptionOfferDetails['setup']>
/** Fails the next details read once the offer is claimed, as a dropped request would. */
let failNextClaimedRead: boolean
/** Rejects details reads once the offer is claimed, as a revoked session does. */
let claimedReadSessionEnded: boolean

function offerDetails(overrides: Partial<SubscriptionOfferDetails> = {}): SubscriptionOfferDetails {
  return {
    id: 'offer-1',
    kind: 'sponsored',
    plan: 'pro_for_teams',
    recipientEmail: 'recipient@example.com',
    organizationName: 'Issuance test',
    seats: 5,
    endsAt: '2027-03-09T00:00:00.000Z',
    invoiceAmountUsd: null,
    billingInterval: null,
    invitationCount: 0,
    status: 'open',
    claimExpiresAt: '2027-01-08T00:00:00.000Z',
    organizationId: null,
    workspaces: [{ id: 'workspace-1', name: 'Personal', archived: false }],
    acceptanceReview: { canAccept: true, reason: null, requiredSeats: 1 },
    setup: null,
    ...overrides,
  }
}

function claimedOffer(): SubscriptionOfferDetails {
  return offerDetails({ status: 'claimed', organizationId: ORGANIZATION_ID, workspaces: null })
}

/** Runs timers due within `ms`, plus the zero-delay notify React Query schedules after a fetch. */
async function advance(ms = 1): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function renderClaim(): Promise<void> {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <SubscriptionOfferClaim registrationDisabled={false} />
      </QueryClientProvider>
    )
  })
  await advance()
}

async function pollOnce(): Promise<void> {
  await advance(SETUP_POLL_MS)
  await advance()
}

async function clickAction(label: string): Promise<void> {
  const action = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === label
  )
  expect(action).toBeDefined()
  await act(async () => {
    action?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await advance()
}

function detailsReads(): number {
  return mockRequestJson.mock.calls.filter(
    ([contract]) => (contract as { path: string }).path === '/api/subscription-offers/[id]'
  ).length
}

beforeEach(() => {
  vi.useFakeTimers()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  queryClient = new QueryClient()

  nextNavigationMockFns.mockUseSearchParams.mockReturnValue(new URLSearchParams('token=token-1'))
  mockUseSession.mockReturnValue({
    data: { user: { id: 'user-1', email: 'recipient@example.com' } },
    isPending: false,
  })
  details = offerDetails()
  detailsError = null
  claimedSetup = { status: 'pending', workspaceId: null }
  failNextClaimedRead = false
  claimedReadSessionEnded = false
  mockClearUserData.mockResolvedValue(true)
  mockGetSession.mockResolvedValue({ data: null })
  mockRequestJson.mockImplementation((contract: { path: string }) => {
    if (contract.path === '/api/subscription-offers/[id]') {
      if (detailsError) return Promise.reject(detailsError)
      if (details.status === 'claimed' && claimedReadSessionEnded) {
        return Promise.reject(
          new ApiClientError({ status: 401, message: 'Unauthorized', body: {} })
        )
      }
      if (details.status === 'claimed' && failNextClaimedRead) {
        failNextClaimedRead = false
        return Promise.reject(new Error('Network request failed'))
      }
      return Promise.resolve(
        details.status === 'claimed' ? { ...details, setup: claimedSetup } : details
      )
    }
    if (contract.path === '/api/subscription-offers/[id]/accept') {
      details = claimedOffer()
      return Promise.resolve({ success: true, organizationId: ORGANIZATION_ID })
    }
    return Promise.reject(new Error(`Unexpected request to ${contract.path}`))
  })
})

afterEach(() => {
  act(() => root.unmount())
  queryClient.clear()
  container.remove()
  sessionStorage.clear()
  vi.useRealTimers()
})

describe('SubscriptionOfferClaim', () => {
  it.each([
    ['Create an account', '/signup'],
    ['Sign in with a different account', '/login'],
  ])(
    'on the wrong account, %s clears its cached reads before leaving for %s',
    async (label, path) => {
      detailsError = new ApiClientError({
        status: 403,
        message: 'This offer was sent to a different email address.',
        body: { error: 'email-mismatch' },
      })
      let completeCleanup: (result: boolean) => void = () => undefined
      mockClearUserData.mockReturnValue(
        new Promise<boolean>((resolve) => {
          completeCleanup = resolve
        })
      )
      await renderClaim()

      await clickAction(label)
      expect(mockSignOut).toHaveBeenCalledOnce()
      expect(mockPush).not.toHaveBeenCalled()

      await act(async () => completeCleanup(true))
      await advance()
      expect(mockPush).toHaveBeenCalledWith(`${path}?invite_flow=true&callbackUrl=${CALLBACK}`)
    }
  )

  it.each([
    ['workspace-1', '/workspace/workspace-1/home'],
    [null, '/'],
  ])('after accepting, opens %s only once setup is ready', async (workspaceId, path) => {
    await renderClaim()
    await clickAction('Accept')
    await pollOnce()
    expect(mockPush).not.toHaveBeenCalled()

    claimedSetup = { status: 'ready', workspaceId }
    await pollOnce()
    expect(mockGetSession).toHaveBeenCalled()
    expect(mockPush).toHaveBeenCalledOnce()
    expect(mockPush).toHaveBeenCalledWith(path)
  })

  it('keeps checking setup when the first read after accepting fails', async () => {
    failNextClaimedRead = true
    await renderClaim()
    await clickAction('Accept')

    claimedSetup = { status: 'ready', workspaceId: 'workspace-1' }
    await pollOnce()
    expect(mockPush).toHaveBeenCalledWith('/workspace/workspace-1/home')
  })

  it.each([
    ['a claim made here', false],
    ['a reopened claim', true],
  ])('stops checking %s and asks to sign in again when the session ends', async (_, reopened) => {
    if (reopened) details = claimedOffer()
    await renderClaim()
    if (!reopened) await clickAction('Accept')
    claimedReadSessionEnded = true
    await pollOnce()

    const readsBefore = detailsReads()
    await pollOnce()
    expect(detailsReads()).toBe(readsBefore)

    await clickAction('Sign in')
    expect(mockPush).toHaveBeenCalledWith(`/login?invite_flow=true&callbackUrl=${CALLBACK}`)
  })

  it('asks to sign in again when the session disappears after accepting', async () => {
    await renderClaim()
    await clickAction('Accept')
    mockUseSession.mockReturnValue({ data: null, isPending: false })
    await renderClaim()

    await clickAction('Sign in')
    expect(mockPush).toHaveBeenCalledWith(`/login?invite_flow=true&callbackUrl=${CALLBACK}`)
  })

  it('keeps checking a reopened claim and opens its workspace only when asked', async () => {
    details = claimedOffer()
    await renderClaim()

    claimedSetup = { status: 'ready', workspaceId: 'workspace-1' }
    await pollOnce()
    expect(mockPush).not.toHaveBeenCalled()

    await clickAction('Open workspace')
    expect(mockPush).toHaveBeenCalledWith('/workspace/workspace-1/home')
  })
})
