/** @vitest-environment jsdom */

import { act } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { stubSignInWindows } from '@sim/testing/helpers/sign-in-windows'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@sim/emcn', () => emcnMock)

import { credentialGroupOAuthCompletionChannel } from '@/lib/credential-groups/oauth-completion'
import { connectorKeys, useStartConnectorMemberEnrollment } from '@/hooks/queries/kb/connectors'
import {
  useConnectOrganizationAccount,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'
import { organizationAccountsKeys } from '@/hooks/queries/utils/organization-accounts-keys'

const { mockRequestJson } = apiClientRequestMockFns
const { mockToast } = emcnMockFns
const SIGN_IN_URL = 'https://provider.example.com/authorize'
const AFTER_EXPIRY_MS = 11 * 60_000

interface Control {
  isPending: boolean
  error: Error | null
  start: () => void
}

describe('connecting an account in a sign-in window', () => {
  let root: Root
  let client: QueryClient
  let controls: Record<'account' | 'reconnect' | 'member', Control>
  let signIn: ReturnType<typeof stubSignInWindows>
  const onSuccess = vi.fn()

  function Probe() {
    const account = useConnectOrganizationAccount()
    const reconnect = useReconnectPersonalOrganizationAccount()
    const member = useStartConnectorMemberEnrollment()
    controls = {
      account: {
        ...account,
        start: () =>
          account.mutate({ organizationId: 'org-1', mcpServerId: 'server-1' }, { onSuccess }),
      },
      reconnect: {
        ...reconnect,
        start: () => reconnect.mutate('credential-1', { onSuccess }),
      },
      member: {
        ...member,
        start: () =>
          member.mutate(
            { knowledgeBaseId: 'kb-1', connectorId: 'connector-1', directOAuth: true },
            { onSuccess }
          ),
      },
    }
    return null
  }

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  const start = async (control: keyof typeof controls) => {
    act(() => controls[control].start())
    await advance(1)
  }

  /** What `popup.closed` reads once the person closes the window, or the provider isolates it. */
  const looksClosed = async (attempt: number) => {
    signIn.windows[attempt].closed = true
    await advance(2000)
  }

  /** What the page the provider returns to sends for the nth attempt. */
  const report = async (attempt: number, data: string) => {
    const { body, query } = mockRequestJson.mock.calls[attempt][1]
    const name = credentialGroupOAuthCompletionChannel((body ?? query).oauthCompletionId)
    act(() => signIn.post(name, data))
    await advance(1)
  }

  const cacheList = (key: QueryKey) => {
    client.setQueryData(key, 'before connecting')
    return () => client.getQueryState(key)?.isInvalidated
  }

  const expectNothingLeftBehind = () => {
    expect(signIn.openChannels.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    signIn = stubSignInWindows()
    mockRequestJson.mockReset()
    mockRequestJson.mockResolvedValue({ invitationLink: SIGN_IN_URL, data: { url: SIGN_IN_URL } })
    client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    })
    root = createRoot(document.createElement('div'))
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>
      )
    )
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
  })

  describe.each([
    { control: 'account', list: organizationAccountsKeys.personal() },
    { control: 'member', list: connectorKeys.lists('kb-1') },
  ] as const)('from the $control control', ({ control, list }) => {
    it.each(['connected', 'denied'])(
      'can start again once the window looks closed, and still takes a late result: %s',
      async (result) => {
        await start(control)
        await advance(5000)
        expect(controls[control].isPending).toBe(true)
        expect(mockToast.dismiss).not.toHaveBeenCalled()

        await looksClosed(0)
        expect(controls[control]).toMatchObject({ isPending: false, error: null })
        expect(mockToast.dismiss).toHaveBeenCalledWith(mockToast.mock.results[0].value)

        await advance(AFTER_EXPIRY_MS)
        expect(controls[control].error).toBeNull()

        const isRefreshed = cacheList(list)
        await report(0, result)
        expect(isRefreshed()).toBe(true)
        expect(onSuccess).toHaveBeenCalledTimes(result === 'connected' ? 1 : 0)
        expect(controls[control].error?.message).toBe(
          result === 'connected'
            ? undefined
            : 'Authorization was canceled. Try connecting your account again.'
        )
        expectNothingLeftBehind()
      }
    )

    it('shows what a first attempt connected late without touching the second', async () => {
      await start(control)
      await looksClosed(0)
      await start(control)
      expect(controls[control].isPending).toBe(true)

      const isRefreshed = cacheList(list)
      await report(0, 'connected')
      expect(isRefreshed()).toBe(true)
      expect(onSuccess).not.toHaveBeenCalled()
      expect(controls[control].isPending).toBe(true)
      expect(signIn.windows.map(({ closed }) => closed)).toEqual([true, false])

      await report(1, 'connected')
      expect(onSuccess).toHaveBeenCalledOnce()
      expect(controls[control].isPending).toBe(false)
      expectNothingLeftBehind()
    })

    it('cannot start again from when a late result arrives until the lists show it', async () => {
      const reload = createDeferred<void>()
      vi.spyOn(client, 'invalidateQueries').mockReturnValue(reload.promise)
      await start(control)
      await looksClosed(0)
      await report(0, 'connected')
      expect(controls[control].isPending).toBe(true)
      reload.resolve()
      await advance(1)
      expect(controls[control].isPending).toBe(false)
    })
  })

  it('can still start again when the first of two windows that look closed finishes', async () => {
    await start('account')
    await looksClosed(0)
    await start('account')
    await looksClosed(1)
    await report(0, 'connected')
    expect(controls.account.isPending).toBe(false)
  })

  it('refuses another account only while the first window is open', async () => {
    await start('account')
    await start('reconnect')
    expect(controls.reconnect.error?.message).toBe(
      'Finish or cancel your current account connection first.'
    )
    expect(signIn.windows).toHaveLength(1)

    await looksClosed(0)
    await start('reconnect')
    expect(controls.reconnect).toMatchObject({ isPending: true, error: null })
    expect(signIn.windows).toHaveLength(2)
  })

  it('cancels at once when the window is closed before it has a page to open', async () => {
    mockRequestJson.mockReturnValue(new Promise(() => {}))
    await start('account')
    await looksClosed(0)
    expect(controls.account.error?.message).toBe('Connection canceled. You can try again.')
    expect(mockRequestJson.mock.calls[0][1].signal.aborted).toBe(true)
    expectNothingLeftBehind()
  })

  it.each([
    {
      ending: 'canceled from the toast',
      end: async () => {
        const [notice] = mockToast.mock.calls[0] as [{ action: { onClick: () => void } }]
        act(() => notice.action.onClick())
        await advance(1)
      },
      error: 'Connection canceled. You can try again.',
    },
    {
      ending: 'refused on the provider page',
      end: () => report(0, 'denied'),
      error: 'Authorization was canceled. Try connecting your account again.',
    },
    {
      ending: 'left open until it expires',
      end: () => advance(AFTER_EXPIRY_MS),
      error: 'This connection attempt expired. Try connecting your account again.',
    },
  ])('stops listening when $ending', async ({ end, error }) => {
    await start('account')
    await end()
    expect(controls.account).toMatchObject({ isPending: false, error: new Error(error) })
    expectNothingLeftBehind()
  })

  it('stops listening to every attempt when the control goes away', async () => {
    await start('member')
    await looksClosed(0)
    await start('member')
    await act(async () => root.unmount())
    await advance(1)
    expect(signIn.windows[1].closed).toBe(true)
    expectNothingLeftBehind()
  })
})
