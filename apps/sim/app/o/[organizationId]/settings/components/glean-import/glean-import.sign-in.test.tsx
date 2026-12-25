/** @vitest-environment jsdom */

import { act, type ComponentProps, type ReactNode } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { stubSignInWindows } from '@sim/testing/helpers/sign-in-windows'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import {
  organizationProviderMock,
  organizationProviderMockFns,
} from '@sim/testing/mocks/organization-provider.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectModal } from '@/app/o/[organizationId]/settings/components/glean-import/connect-modal'

type Dialog = ComponentProps<typeof ConnectModal>

const { page } = vi.hoisted(() => ({ page: {} as { dialog: Dialog; openDialog: () => void } }))

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@sim/emcn', () => emcnMock)
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)
vi.mock('@/components/settings/settings-panel', () => ({
  SettingsPanel: ({
    actions,
    children,
  }: {
    actions?: { label: string; onSelect: () => void }[]
    children: ReactNode
  }) => {
    const connect = actions?.find(({ label }) => /connect glean$/i.test(label))
    if (connect) page.openDialog = connect.onSelect
    return children
  },
}))
vi.mock('@/app/o/[organizationId]/settings/components/glean-import/connect-modal', () => ({
  ConnectModal: (props: Dialog) => {
    page.dialog = props
    return null
  },
}))
vi.mock('@/app/o/[organizationId]/settings/components/glean-import/connect-view', () => ({
  ConnectView: () => null,
}))

import {
  getGleanImportContract,
  type GleanImport as GleanImportState,
  startGleanImportRunContract,
} from '@/lib/api/contracts/glean-import'
import {
  getOrganizationAccountsContract,
  startOrganizationAccountConnectionContract,
} from '@/lib/api/contracts/organization-accounts'
import { credentialGroupOAuthCompletionChannel } from '@/lib/credential-groups/oauth-completion'
import { GleanImport } from '@/app/o/[organizationId]/settings/components/glean-import/glean-import'

const { mockRequestJson } = apiClientRequestMockFns
const { mockToast } = emcnMockFns
const REFUSAL = 'Authorization was canceled. Try connecting your account again.'

describe('signing in to Glean in a window that looks closed while it is open', () => {
  let root: Root
  let client: QueryClient
  let signIn: ReturnType<typeof stubSignInWindows>
  let completionIds: string[]
  let started: string[]
  let connection: GleanImportState['connection']
  let reading: Promise<void>

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  /** Continues to Glean, whose window then reads as closed. */
  const openGlean = async () => {
    await act(async () => page.dialog.onConnect())
    await advance(1)
    signIn.windows[signIn.windows.length - 1].closed = true
    await advance(2000)
  }

  const finish = async (attempt: number, result: string) => {
    if (result === 'connected') connection = 'connected'
    const name = credentialGroupOAuthCompletionChannel(completionIds[attempt])
    act(() => signIn.post(name, result))
    await advance(10)
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    signIn = stubSignInWindows()
    completionIds = []
    started = []
    connection = 'not_signed_in'
    reading = Promise.resolve()
    mockRequestJson.mockReset()
    mockRequestJson.mockImplementation(async (contract, { body }) => {
      if (contract === startOrganizationAccountConnectionContract) {
        completionIds.push(body.oauthCompletionId)
        return { invitationLink: 'https://glean.example.com/authorize' }
      }
      if (contract === startGleanImportRunContract) {
        started.push(body.action)
        return { run: null }
      }
      await reading
      if (contract === getOrganizationAccountsContract) {
        return {
          credentialGroup: { mcpServers: [{ id: 'glean-server', managedConnectorId: 'glean' }] },
          viewerMcpAccounts: [],
        }
      }
      if (contract !== getGleanImportContract) throw new Error(`Unexpected ${contract.path}`)
      return {
        import: {
          enabled: true,
          syncIntervalMinutes: 1440,
          connection,
          kinds: [],
          keepImporting: true,
          personalWorkspaceId: 'workspace-1',
          personalWorkspacesEnabled: true,
          latestRun: null,
          firstImportedAt: null,
        } satisfies GleanImportState,
      }
    })
    organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
      viewer: { isAdmin: false },
    })
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    root = createRoot(document.createElement('div'))
    await act(async () =>
      root.render(
        <NuqsTestingAdapter>
          <QueryClientProvider client={client}>
            <GleanImport organizationId='org-1' />
          </QueryClientProvider>
        </NuqsTestingAdapter>
      )
    )
    await advance(10)
    await act(async () => page.openDialog())
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
  })

  it('carries on from whichever window finishes first, and ignores the other', async () => {
    await openGlean()
    await openGlean()
    await finish(0, 'connected')
    expect(page.dialog.open).toBe(false)
    expect(started).toEqual(['preview'])

    await finish(1, 'account_already_connected')
    await advance(11 * 60_000)
    expect(started).toEqual(['preview'])
    expect(mockToast.error).not.toHaveBeenCalled()
  })

  it('shows a refusal in the open dialog until they try again, and in a toast once it is closed', async () => {
    const closeDialog = () => act(async () => page.dialog.onOpenChange(false))
    const reopenDialog = async () => {
      await closeDialog()
      await act(async () => page.openDialog())
    }
    await openGlean()
    await reopenDialog()
    await finish(0, 'denied')
    expect(page.dialog.error).toBe(REFUSAL)

    await openGlean()
    expect(page.dialog.error).toBeNull()
    await finish(1, 'denied')
    expect(page.dialog.error).toBe(REFUSAL)

    await reopenDialog()
    expect(page.dialog.error).toBeNull()
    await openGlean()
    await closeDialog()
    expect(mockToast.error).not.toHaveBeenCalled()
    await finish(2, 'denied')
    expect(mockToast.error).toHaveBeenCalledWith("Couldn't connect Glean", {
      description: REFUSAL,
    })
  })

  it('stays busy while it reads what a finished sign-in changed', async () => {
    await openGlean()
    expect(page.dialog.isConnecting).toBe(false)
    const read = createDeferred<void>()
    reading = read.promise
    await finish(0, 'connected')
    expect(page.dialog).toMatchObject({ open: true, isConnecting: true })
    read.resolve()
    await advance(10)
    expect(page.dialog).toMatchObject({ open: false, isConnecting: false })
  })

  it('carries nothing on after they canceled, though the window still connects', async () => {
    await openGlean()
    await act(async () => page.dialog.onCancel())
    await finish(0, 'connected')
    expect(started).toEqual([])
  })

  it('says nothing of a sign-in they abandoned, later or when they leave the page', async () => {
    await openGlean()
    await act(async () => page.dialog.onOpenChange(false))
    await advance(11 * 60_000)
    await act(async () => root.render(null))
    await advance(10)
    expect(mockToast.error).not.toHaveBeenCalled()
  })
})
