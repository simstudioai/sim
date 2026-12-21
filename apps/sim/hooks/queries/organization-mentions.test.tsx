/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { jsonResponse } from '@sim/testing/helpers/http'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  type OrganizationMentions,
  useOrganizationMentions,
} from '@/hooks/queries/organization-mentions'

/** Mounts the hook against a stubbed network and records every search query it sends. */
function mount(initial: { query: string; enabled: boolean }) {
  const searched: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    searched.push(new URL(String(input), 'http://localhost').searchParams.get('q') ?? '')
    return jsonResponse({ items: [], allowedIntegrations: null })
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = createRoot(document.createElement('div'))
  const latest: { current?: OrganizationMentions } = {}
  function Probe({ query, enabled }: { query: string; enabled: boolean }) {
    latest.current = useOrganizationMentions('org-1', query, { enabled })
    return null
  }
  const render = (props: { query: string; enabled: boolean }) =>
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe {...props} />
        </QueryClientProvider>
      )
    })
  render(initial)
  return { searched, latest, render, unmount: () => act(() => root.unmount()) }
}

describe('useOrganizationMentions', () => {
  it('lists everything for a bare mention', async () => {
    const { searched, latest, unmount } = mount({ query: '', enabled: true })

    await vi.waitFor(() => expect(latest.current?.isPending).toBe(false))
    expect(searched).toEqual([''])
    unmount()
  })

  it('sends only the settled term when typing starts a search', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { searched, latest, render, unmount } = mount({ query: '', enabled: false })

      render({ query: 'a', enabled: true })
      render({ query: 'abc', enabled: true })
      await act(() => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1))
      expect(latest.current?.isPending).toBe(true)
      expect(searched).toEqual([])

      await act(() => vi.advanceTimersByTimeAsync(1))
      await vi.waitFor(() => expect(latest.current?.matchedQuery).toBe('abc'))
      expect(latest.current?.isPending).toBe(false)
      expect(searched).toEqual(['abc'])
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
