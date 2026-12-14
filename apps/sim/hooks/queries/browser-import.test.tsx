/** @vitest-environment jsdom */

import { act } from 'react'
import type { BrowserBringBackResult, BrowserPendingSignIn } from '@sim/desktop-bridge'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useBringSignInBack,
  useCancelSignInHandoff,
  usePendingSignIn,
  useStartSignInHandoff,
} from '@/hooks/queries/browser-import'

/** The shell's pending sign-ins, by chat scope id. */
let pendingByScope: Record<string, BrowserPendingSignIn>
let finishLaunch: (() => void) | undefined
let shown: BrowserPendingSignIn | null | undefined
let start: ((profileId: string) => Promise<unknown>) | undefined

interface PanelProps {
  scopeId: string
}

function Panel({ scopeId }: PanelProps) {
  shown = usePendingSignIn(scopeId, true).data
  start = useStartSignInHandoff(scopeId).mutateAsync
  return null
}

let root: Root | undefined

describe('pending sign-in after a chat is saved mid-handoff', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    pendingByScope = {}
    Object.assign(window, {
      simDesktop: {
        browserImport: {
          getPendingSignIn: async (scopeId: string) => pendingByScope[scopeId] ?? null,
          continueSignIn: (_profileId: string, _scopeId: string) =>
            new Promise((resolve) => {
              finishLaunch = () => {
                // The provisional chat saved meanwhile; the shell moved its handoff to the saved id.
                const pending = { site: 'github.com', browserLabel: 'Chrome' }
                pendingByScope['chat-1'] = pending as BrowserPendingSignIn
                resolve({ pending })
              }
            }),
          bringSignInBack: vi.fn(),
          cancelSignIn: vi.fn(),
        },
      },
    })
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = undefined
    Reflect.deleteProperty(window, 'simDesktop')
  })

  it("shows the handoff under the saved chat's id once the launch settles", async () => {
    const container = document.createElement('div')
    root = createRoot(container)
    const client = new QueryClient()
    const render = (scopeId: string) =>
      act(async () => {
        root?.render(
          <QueryClientProvider client={client}>
            {/* The browser panel is keyed by its scope, so a saved chat id remounts it. */}
            <Panel key={scopeId} scopeId={scopeId} />
          </QueryClientProvider>
        )
      })

    await render('draft-1')
    let launch: Promise<unknown> | undefined
    await act(async () => {
      launch = start?.('profile-1')
    })
    await render('chat-1')
    await vi.waitFor(() => expect(shown).toBeNull())

    await act(async () => {
      finishLaunch?.()
      await launch
    })
    await vi.waitFor(() => expect(shown).toMatchObject({ site: 'github.com' }))
  })
})

describe('bring-back state across remounts and handoffs', () => {
  let finishBringBack: ((result: BrowserBringBackResult) => void) | undefined
  let bringBack: (() => Promise<BrowserBringBackResult>) | undefined
  let cancel: (() => void) | undefined
  let latestStatus: string | undefined

  function BringBackPanel({ scopeId }: PanelProps) {
    const { bringBack: run, latest } = useBringSignInBack(scopeId)
    bringBack = run
    latestStatus = latest?.status
    cancel = useCancelSignInHandoff(scopeId).mutate
    return null
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Object.assign(window, {
      simDesktop: {
        browserImport: {
          getPendingSignIn: async () => null,
          continueSignIn: vi.fn(),
          bringSignInBack: () =>
            new Promise<BrowserBringBackResult>((resolve) => {
              finishBringBack = resolve
            }),
          cancelSignIn: async () => {},
        },
      },
    })
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = undefined
    Reflect.deleteProperty(window, 'simDesktop')
  })

  async function mount(client: QueryClient, instance: number) {
    root ??= createRoot(document.createElement('div'))
    await act(async () => {
      root?.render(
        <QueryClientProvider client={client}>
          <BringBackPanel key={instance} scopeId='chat-1' />
        </QueryClientProvider>
      )
    })
  }

  it('keeps showing a running check after the panel remounts', async () => {
    const client = new QueryClient()
    await mount(client, 1)
    await act(async () => {
      void bringBack?.()
    })
    await mount(client, 2)
    expect(latestStatus).toBe('pending')
  })

  it('never surfaces a check that settles after its handoff was cancelled', async () => {
    const client = new QueryClient()
    await mount(client, 1)
    let running: Promise<unknown> | undefined
    await act(async () => {
      running = bringBack?.()
    })
    await act(async () => cancel?.())
    await vi.waitFor(() => expect(latestStatus).toBeUndefined())

    await act(async () => {
      finishBringBack?.({ cookiesImported: 3, cookiesSkipped: 0 })
      await running
    })
    expect(latestStatus).toBeUndefined()
  })
})
