/** @vitest-environment jsdom */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnMock } from '@sim/testing/mocks/emcn.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { sleep } from '@sim/utils/helpers'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@sim/emcn', () => emcnMock)

import { ApiClientError } from '@/lib/api/client/errors'
import { resourceScopeKey } from '@/lib/core/resource-scope'
import { credentialGroupOAuthCompletionChannel } from '@/lib/credential-groups/oauth-completion'
import {
  refreshConnectedAccounts,
  useConnectOrganizationAccount,
  useDisconnectPersonalOrganizationAccount,
  useOrganizationAccountPeople,
  useRemoveOrganizationAccountMcpProvider,
} from '@/hooks/queries/organization-accounts'
import { useOrganizationHomeRefusals } from '@/hooks/queries/organization-home'
import {
  useRemovePersonalSearchCredential,
  useSavePersonalSearchCredential,
} from '@/hooks/queries/personal-search-integrations'
import { gleanImportKeys } from '@/hooks/queries/utils/glean-import-keys'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { organizationHomeKeys } from '@/hooks/queries/utils/organization-home-keys'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

describe('organization accounts', () => {
  let root: Root
  let container: HTMLDivElement
  let client: QueryClient
  let result: ReturnType<typeof useOrganizationAccountPeople>
  let removal: ReturnType<typeof useRemovePersonalSearchCredential>
  let save: ReturnType<typeof useSavePersonalSearchCredential>

  function CredentialMutationProbe() {
    removal = useRemovePersonalSearchCredential()
    save = useSavePersonalSearchCredential()
    return null
  }

  function Probe({
    search,
    organizationId,
    enabled,
    optionId,
  }: {
    search: string
    organizationId: string
    enabled: boolean
    optionId?: string
  }) {
    result = useOrganizationAccountPeople(organizationId, search, { enabled, optionId })
    return (
      <span>
        {result.status}: {result.data?.pages.length}
      </span>
    )
  }

  async function flushQueries() {
    await act(async () => {
      for (let index = 0; index < 5; index++) await sleep(1)
    })
  }

  async function render(
    search: string,
    organizationId = 'org-1',
    enabled = true,
    optionId?: string
  ) {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe
            search={search}
            organizationId={organizationId}
            enabled={enabled}
            optionId={optionId}
          />
        </QueryClientProvider>
      )
    )
    await flushQueries()
  }

  beforeEach(() => {
    mockRequestJson.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
  })

  it.each(['remove', 'reconnect'] as const)(
    'clears cached Search content after %s while preserving another organization’s results',
    async (action) => {
      const search = knowledgeKeys.search(
        resourceScopeKey({ kind: 'organization', organizationId: 'org-1' }),
        'private content'
      )
      const otherSearch = knowledgeKeys.search(
        resourceScopeKey({ kind: 'organization', organizationId: 'org-2' }),
        'private content'
      )
      const document = knowledgeKeys.document('knowledge-1', 'document-1')
      client.setQueryData(search, [{ content: 'previous credential content' }])
      client.setQueryData(otherSearch, [{ content: 'other organization content' }])
      client.setQueryData(document, { content: 'previous credential document' })
      mockRequestJson.mockResolvedValueOnce(
        action === 'remove' ? { success: true } : { credentialId: 'credential-1' }
      )

      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <CredentialMutationProbe />
          </QueryClientProvider>
        )
      )
      await act(async () => {
        const body = { organizationId: 'org-1', credentialId: 'credential-1' }
        if (action === 'remove') await removal.mutateAsync(body)
        else
          await save.mutateAsync({
            ...body,
            providerId: 'flow-service-account',
            apiToken: 'rotated-token',
            domain: 'https://api.flowengineering.com',
            providerWorkspaceId: 'workspace-1',
          })
      })

      expect(client.getQueryData(search)).toBeUndefined()
      expect(client.getQueryData(document)).toBeUndefined()
      expect(client.getQueryData(otherSearch)).toEqual([{ content: 'other organization content' }])
    }
  )

  it.each([400, 401, 403, 404, 409, 422])(
    'does not retry a non-retryable %s response',
    async (status) => {
      mockRequestJson.mockRejectedValue(
        new ApiClientError({ status, message: 'Unavailable', body: null })
      )
      await render('')
      expect(result.isError).toBe(true)
      expect(mockRequestJson).toHaveBeenCalledOnce()
    }
  )

  it.each(['connect', 'disconnect', 'remove the registration'] as const)(
    'has the Glean import read again after a page elsewhere does this: %s',
    async (change) => {
      let disconnect!: ReturnType<typeof useDisconnectPersonalOrganizationAccount>
      let remove!: ReturnType<typeof useRemoveOrganizationAccountMcpProvider>
      function AccountsProbe() {
        disconnect = useDisconnectPersonalOrganizationAccount()
        remove = useRemoveOrganizationAccountMcpProvider()
        return null
      }
      const detail = gleanImportKeys.detail('org-1')
      client.setQueryData(detail, { connection: 'connected' })
      mockRequestJson.mockResolvedValue({ success: true })
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <AccountsProbe />
          </QueryClientProvider>
        )
      )
      await act(async () => {
        if (change === 'connect') await refreshConnectedAccounts(client)
        else if (change === 'disconnect') {
          await disconnect.mutateAsync({ credentialId: 'credential-1', organizationId: 'org-1' })
        } else await remove.mutateAsync({ organizationId: 'org-1', connectorId: 'glean' })
      })
      expect(client.getQueryState(detail)?.isInvalidated).toBe(true)
    }
  )

  it.each(['connect', 'disconnect'] as const)(
    'offers a widget the server refused again after this, not after the cache expires: %s',
    async (change) => {
      let disconnect!: ReturnType<typeof useDisconnectPersonalOrganizationAccount>
      let refusals!: ReturnType<typeof useOrganizationHomeRefusals>
      function HomeProbe() {
        disconnect = useDisconnectPersonalOrganizationAccount()
        refusals = useOrganizationHomeRefusals({ organizationId: 'org-1', userId: 'user-1' })
        return null
      }
      client
        .getQueryCache()
        .build(client, { queryKey: organizationHomeKeys.email('org-1', 'user-1') })
        .setState({
          status: 'error',
          error: new ApiClientError({ status: 403, message: 'Forbidden', body: null }),
        })
      mockRequestJson.mockResolvedValue({ success: true })
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <HomeProbe />
          </QueryClientProvider>
        )
      )
      expect(refusals.Email).toBe(true)

      await act(async () => {
        if (change === 'connect') await refreshConnectedAccounts(client)
        else await disconnect.mutateAsync({ credentialId: 'credential-1', organizationId: 'org-1' })
      })
      expect(refusals.Email).toBe(false)
    }
  )

  it('can connect again as soon as an attempt is canceled, though the account lists load slowly', async () => {
    let connect!: ReturnType<typeof useConnectOrganizationAccount>
    function ConnectProbe() {
      connect = useConnectOrganizationAccount()
      return null
    }
    const popups: { closed: boolean }[] = []
    vi.stubGlobal('open', () => {
      const popup = {
        closed: false,
        opener: null,
        location: { replace: vi.fn() },
        close: () => {
          popup.closed = true
        },
      }
      popups.push(popup)
      return popup
    })
    mockRequestJson.mockReturnValue(new Promise(() => {}))
    const reload = vi.spyOn(client, 'invalidateQueries').mockReturnValue(new Promise(() => {}))
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ConnectProbe />
        </QueryClientProvider>
      )
    )
    const start = async () => {
      act(() => {
        connect
          .mutateAsync({ organizationId: 'org-1', mcpServerId: 'glean' })
          .catch(() => undefined)
      })
      await flushQueries()
    }

    await start()
    act(() => connect.cancel())
    await flushQueries()
    expect(popups.map(({ closed }) => closed)).toEqual([true])
    expect(connect.error).toBeNull()

    await start()
    expect(popups.map(({ closed }) => closed)).toEqual([true, false])
    expect(connect.isPending).toBe(true)

    /** This one connects, and is canceled while the lists that show it still load. */
    const [, request] = mockRequestJson.mock.calls[1]
    const completed = new BroadcastChannel(
      credentialGroupOAuthCompletionChannel(request.body.oauthCompletionId)
    )
    reload.mockClear()
    completed.postMessage('connected')
    await act(() => vi.waitFor(() => expect(reload).toHaveBeenCalled()))
    completed.close()
    act(() => connect.cancel())
    await start()
    expect(popups).toHaveLength(3)
  })
})
