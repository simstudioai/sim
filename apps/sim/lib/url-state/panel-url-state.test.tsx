/** @vitest-environment jsdom */

import { act } from 'react'
import { parseAsString } from 'nuqs'
import { NuqsAdapter } from 'nuqs/adapters/react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPanelUrlStore,
  PanelUrlStateProvider,
  type PanelUrlStore,
  useScopedQueryState,
} from '@/lib/url-state/panel-url-state'

type Where = 'home' | 'tabA' | 'tabB'

/** What each `search` hook rendered last, and its setter, by where it is mounted. */
const seen = new Map<Where, string>()
const setters = new Map<Where, (value: string) => void>()

const searchParser = parseAsString.withDefault('')

function Search({ where }: { where: Where }) {
  const [search, setSearch] = useScopedQueryState('search', searchParser)
  seen.set(where, search)
  setters.set(where, (value) => void setSearch(value))
  return null
}

/**
 * Two panel tabs and Home each hold a `search`. A nested nuqs adapter fails every case below:
 * nuqs 2.10 syncs hooks and queues writes in module-global singletons keyed only by the URL key,
 * so a tab's write reaches every `search` hook and same-tick writes flush through one adapter.
 */
describe('scoped query state', () => {
  let root: Root
  let tabA: PanelUrlStore
  let tabB: PanelUrlStore

  async function settle() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
  }

  function snapshot() {
    return {
      home: seen.get('home'),
      tabA: seen.get('tabA'),
      tabB: seen.get('tabB'),
      url: window.location.search,
      storeA: tabA.getSnapshot(),
      storeB: tabB.getSnapshot(),
    }
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    window.history.replaceState(null, '', '/workspace/w/home?search=home')
    seen.clear()
    setters.clear()
    tabA = createPanelUrlStore('search=a')
    tabB = createPanelUrlStore('?search=b')
    root = createRoot(document.createElement('div'))
    act(() =>
      root.render(
        <NuqsAdapter>
          <Search where='home' />
          <PanelUrlStateProvider store={tabA}>
            <Search where='tabA' />
          </PanelUrlStateProvider>
          <PanelUrlStateProvider store={tabB}>
            <Search where='tabB' />
          </PanelUrlStateProvider>
        </NuqsAdapter>
      )
    )
    await settle()
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('starts each tab from its own query while Home reads the window URL', () => {
    expect(snapshot()).toMatchObject({ home: 'home', tabA: 'a', tabB: 'b' })
  })

  it('keeps a write in one tab out of the other tab and out of the window URL', async () => {
    act(() => setters.get('tabA')?.('a2'))
    const { home, tabB, url, storeB } = snapshot()
    await settle()

    expect({ duringWrite: { home, tabB, url, storeB }, settled: snapshot() }).toEqual({
      duringWrite: { home: 'home', tabB: 'b', url: '?search=home', storeB: '?search=b' },
      settled: {
        home: 'home',
        tabA: 'a2',
        tabB: 'b',
        url: '?search=home',
        storeA: '?search=a2',
        storeB: '?search=b',
      },
    })
  })

  it('sends writes made in the same tick by Home and a tab to their own places', async () => {
    act(() => {
      setters.get('tabA')?.('a2')
      setters.get('home')?.('home2')
    })
    await settle()

    expect(snapshot()).toEqual({
      home: 'home2',
      tabA: 'a2',
      tabB: 'b',
      url: '?search=home2',
      storeA: '?search=a2',
      storeB: '?search=b',
    })
  })

  it('clears a value written back to its default from the tab query', async () => {
    act(() => setters.get('tabA')?.(''))
    await settle()

    expect(snapshot()).toMatchObject({ tabA: '', storeA: '', url: '?search=home' })
  })
})
