/**
 * @vitest-environment jsdom
 */

import { act, type ReactNode, useEffect, useRef, useState } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { reactQueryMock, reactQueryMockFns } from '@sim/testing/mocks/react-query.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import type { SubscriptionOfferDetails } from '@/lib/api/contracts/subscription-offers'

const { mockClearUserData } = vi.hoisted(() => ({
  mockClearUserData: vi.fn(),
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('@tanstack/react-query', () => reactQueryMock)

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

vi.mock('@/stores', () => ({ clearUserData: mockClearUserData }))

vi.mock('@/lib/auth/client', () => authClientMock)

vi.mock('@/app/invite/components', () => ({
  InviteLayout: ({ children }: { children: ReactNode }) => children,
  InviteStatusCard: ({
    actions = [],
    description,
    title,
  }: {
    actions?: Array<{ label: string; onClick: () => void; disabled?: boolean }>
    description?: ReactNode
    title: string
  }) => (
    <>
      <div>{title}</div>
      <div>{description}</div>
      {actions.map((action) => (
        <button
          key={action.label}
          type='button'
          onClick={action.onClick}
          disabled={action.disabled}
        >
          {action.label}
        </button>
      ))}
    </>
  ),
}))

import SubscriptionOfferClaim from '@/app/offers/claim/[id]/subscription-offer-claim'

const mockPush = nextNavigationMockFns.router.push
nextNavigationMockFns.mockUseParams.mockReturnValue({ id: 'offer-1' })

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
const { invalidateQueries: mockInvalidateQueries } = reactQueryMockFns.mockQueryClient
const { mockUseSession, mockSignOut } = authClientMockFns
const { getSession: mockGetSession } = authClientMockFns.mockClient

interface MountedQuery {
  refetch: () => void
  polls: () => boolean
}

/** Every mounted query: invalidation refetches all of them, a poll tick those still polling. */
const mountedQueries = new Set<MountedQuery>()

/** Runs the queryFn when enabled, again on invalidation, and on a poll tick while it polls. */
reactQueryMockFns.mockUseQuery.mockImplementation(
  (options: {
    queryKey: readonly unknown[]
    queryFn: (context: { signal?: AbortSignal }) => Promise<unknown>
    enabled?: boolean
    refetchInterval?:
      | number
      | false
      | ((query: { state: { data: unknown; error: unknown } }) => number | false)
  }) => {
    const [state, setState] = useState<{ data: unknown; error: unknown; isPending: boolean }>({
      data: undefined,
      error: null,
      isPending: true,
    })
    const [version, setVersion] = useState(0)
    const enabled = options.enabled !== false
    const key = JSON.stringify(options.queryKey)
    const latest = useRef({ options, data: state.data, error: state.error })
    latest.current = { options, data: state.data, error: state.error }
    useEffect(() => {
      const mounted: MountedQuery = {
        refetch: () => setVersion((current) => current + 1),
        polls: () => {
          const { options: current, data, error } = latest.current
          const interval =
            typeof current.refetchInterval === 'function'
              ? current.refetchInterval({ state: { data, error } })
              : current.refetchInterval
          return current.enabled !== false && Boolean(interval)
        },
      }
      mountedQueries.add(mounted)
      return () => {
        mountedQueries.delete(mounted)
      }
    }, [])
    useEffect(() => {
      if (!enabled) return
      let cancelled = false
      options.queryFn({}).then(
        (data) => {
          if (!cancelled) setState({ data, error: null, isPending: false })
        },
        (error) => {
          if (!cancelled) setState((current) => ({ data: current.data, error, isPending: false }))
        }
      )
      return () => {
        cancelled = true
      }
    }, [enabled, key, version])
    return state
  }
)

interface StandInMutationOptions {
  mutationFn: (variables: unknown) => Promise<unknown>
  onSuccess?: (data: unknown, variables: unknown) => void
}

function isStandInMutationOptions(value: unknown): value is StandInMutationOptions {
  return (
    typeof value === 'object' &&
    value !== null &&
    'mutationFn' in value &&
    typeof value.mutationFn === 'function'
  )
}

/** Runs the mutationFn, then the hook's and the call's onSuccess, as useMutation does. */
reactQueryMockFns.mockUseMutation.mockImplementation((options?: unknown) => {
  if (!isStandInMutationOptions(options)) throw new Error('useMutation needs a mutationFn')
  const [state, setState] = useState<{
    data: unknown
    variables: unknown
    isSuccess: boolean
  }>({ data: undefined, variables: undefined, isSuccess: false })
  return {
    ...state,
    error: null,
    isPending: false,
    mutate: (variables: unknown, callOptions?: { onSuccess?: (data: unknown) => void }) => {
      void options.mutationFn(variables).then((data) => {
        options.onSuccess?.(data, variables)
        callOptions?.onSuccess?.(data)
        setState({ data, variables, isSuccess: true })
      })
    },
  }
})

const ORGANIZATION_ID = 'organization-1'

let container: HTMLDivElement
let root: Root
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

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

async function renderClaim(registrationDisabled = false): Promise<void> {
  act(() => {
    root.render(<SubscriptionOfferClaim registrationDisabled={registrationDisabled} />)
  })
  await flush()
}

/** One polling interval: every mounted query reads again. */
async function pollOnce(): Promise<void> {
  act(() => {
    for (const query of mountedQueries) if (query.polls()) query.refetch()
  })
  await flush()
}

function actionLabels(): string[] {
  return Array.from(container.querySelectorAll('button'), (button) => button.textContent ?? '')
}

async function clickAction(label: string): Promise<void> {
  const action = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === label
  )
  expect(action).toBeDefined()
  await act(async () => {
    action?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    await Promise.resolve()
  })
  await flush()
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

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
  mockInvalidateQueries.mockImplementation(async () => {
    for (const query of mountedQueries) query.refetch()
  })
  mockRequestJson.mockImplementation((contract: { method: string; path: string }) => {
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
      details = { ...details, status: 'claimed', organizationId: ORGANIZATION_ID, workspaces: null }
      return Promise.resolve({
        success: true,
        organizationId: ORGANIZATION_ID,
        redirectPath: '/home',
      })
    }
    return Promise.reject(new Error(`Unexpected request to ${contract.path}`))
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  sessionStorage.clear()
})

describe('SubscriptionOfferClaim', () => {
  describe('signed in with an account the offer was not sent to', () => {
    beforeEach(() => {
      detailsError = new ApiClientError({
        status: 403,
        message: 'This offer was sent to a different email address.',
        body: { error: 'email-mismatch' },
      })
    })

    it.each([
      ['Create an account', '/signup'],
      ['Sign in with a different account', '/login'],
    ])('%s clears the previous account cache before leaving for %s', async (label, path) => {
      let completeCleanup: (result: boolean) => void = () => undefined
      mockClearUserData.mockReturnValue(
        new Promise<boolean>((resolve) => {
          completeCleanup = resolve
        })
      )
      await renderClaim()
      expect(container.textContent).toContain('Wrong account')

      await clickAction(label)
      expect(mockSignOut).toHaveBeenCalledOnce()
      expect(mockClearUserData).toHaveBeenCalledOnce()
      expect(mockPush).not.toHaveBeenCalled()

      await act(async () => completeCleanup(true))
      await flush()
      expect(mockPush).toHaveBeenCalledWith(
        `${path}?invite_flow=true&callbackUrl=${encodeURIComponent('/offers/claim/offer-1?token=token-1')}`
      )
    })

    it('offers no sign-up when registration is disabled', async () => {
      await renderClaim(true)
      expect(actionLabels()).not.toContain('Create an account')
      expect(actionLabels()).toContain('Sign in with a different account')
    })
  })

  describe('after accepting', () => {
    it('waits on the setup card with no way into the not-yet-set-up app', async () => {
      await renderClaim()
      await clickAction('Accept')

      expect(container.textContent).toContain('Pro for Teams is being set up')
      expect(actionLabels()).not.toContain('Go to Sim')
      expect(mockPush).not.toHaveBeenCalled()
    })

    it('refreshes the account reads and opens the workspace once setup is ready', async () => {
      await renderClaim()
      await clickAction('Accept')
      claimedSetup = { status: 'ready', workspaceId: 'workspace-1' }
      await pollOnce()

      const invalidatedKeys = mockInvalidateQueries.mock.calls.map(
        ([filters]) => (filters as { queryKey: readonly unknown[] }).queryKey[0]
      )
      expect(invalidatedKeys).toEqual(
        expect.arrayContaining(['subscription', 'organizations', 'workspace', 'workspace-host'])
      )
      expect(mockGetSession).toHaveBeenCalled()
      expect(mockPush).toHaveBeenCalledWith('/workspace/workspace-1/home')
    })

    it('keeps checking when the first read after accepting fails', async () => {
      failNextClaimedRead = true
      await renderClaim()
      await clickAction('Accept')
      expect(container.textContent).toContain('being set up')

      claimedSetup = { status: 'ready', workspaceId: 'workspace-1' }
      await pollOnce()

      expect(mockPush).toHaveBeenCalledWith('/workspace/workspace-1/home')
    })

    it('stops checking and offers sign-in when applying the plan ends the session', async () => {
      await renderClaim()
      await clickAction('Accept')
      claimedReadSessionEnded = true
      await pollOnce()
      expect(actionLabels()).toEqual(['Sign in'])

      const requestsBefore = mockRequestJson.mock.calls.length
      await pollOnce()
      expect(mockRequestJson.mock.calls.length).toBe(requestsBefore)

      await clickAction('Sign in')
      expect(mockSignOut).toHaveBeenCalledOnce()
      expect(mockClearUserData).toHaveBeenCalledOnce()
      expect(mockPush).toHaveBeenCalledWith(
        `/login?invite_flow=true&callbackUrl=${encodeURIComponent('/offers/claim/offer-1?token=token-1')}`
      )
    })

    it('opens the app when setup has no active workspace to open', async () => {
      await renderClaim()
      await clickAction('Accept')
      claimedSetup = { status: 'ready', workspaceId: null }
      await pollOnce()

      expect(mockPush).toHaveBeenCalledWith('/')
    })

    it('lets the claimant leave while a failed step is retrying', async () => {
      await renderClaim()
      await clickAction('Accept')
      claimedSetup = { status: 'retrying', workspaceId: null }
      await pollOnce()

      expect(container.textContent).toContain('taking longer than usual')
      expect(actionLabels()).toContain('Go to Sim')
      expect(mockPush).not.toHaveBeenCalled()
    })

    it('says setup failed and lets the claimant leave', async () => {
      await renderClaim()
      await clickAction('Accept')
      claimedSetup = { status: 'failed', workspaceId: null }
      await pollOnce()

      expect(container.textContent).toContain('Pro for Teams setup failed')
      expect(actionLabels()).toEqual(['Go to Sim'])
      expect(mockPush).not.toHaveBeenCalled()
    })

    it('offers sign-in on a reopened claim when applying the plan ends the session', async () => {
      details = offerDetails({
        status: 'claimed',
        organizationId: ORGANIZATION_ID,
        workspaces: null,
      })
      await renderClaim()
      claimedReadSessionEnded = true
      await pollOnce()

      expect(actionLabels()).toEqual(['Sign in'])
    })

    it('keeps checking a reopened claim and offers its workspace once ready', async () => {
      details = offerDetails({
        status: 'claimed',
        organizationId: ORGANIZATION_ID,
        workspaces: null,
      })
      await renderClaim()
      expect(container.textContent).toContain('being set up')

      claimedSetup = { status: 'ready', workspaceId: 'workspace-1' }
      await pollOnce()
      expect(mockPush).not.toHaveBeenCalled()
      await clickAction('Open workspace')
      expect(mockPush).toHaveBeenCalledWith('/workspace/workspace-1/home')
    })
  })
})
