/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { isSkillListLoading, useOrganizationSkills, useSkills } from '@/hooks/queries/skills'

const SKILL_LISTS = {
  workspace: () => useSkills('workspace-a'),
  organization: () => useOrganizationSkills('organization-a', { enabled: true }),
}

/** Mounts one skill list under the app's query client and reports whether it holds sends. */
function mount(useList: () => ReturnType<typeof useSkills | typeof useOrganizationSkills>) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const state = { loading: false, isLoading: false }
  function Probe() {
    const query = useList()
    state.loading = isSkillListLoading(query)
    state.isLoading = query.isLoading
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() =>
    root.render(
      <QueryClientProvider client={getQueryClient()}>
        <Probe />
      </QueryClientProvider>
    )
  )
  return { state, unmount: () => act(() => root.unmount()) }
}

afterEach(() => {
  getQueryClient().clear()
  vi.useRealTimers()
})

describe.each(Object.entries(SKILL_LISTS))(
  'isSkillListLoading for the %s list',
  (_name, useList) => {
    it('stops holding once the read is rate limited, not when its retry runs', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const fetchMock = vi.fn(async () =>
        jsonResponse({ error: 'Rate limited', retryAfter: Date.now() + 30_000 }, 429)
      )
      vi.stubGlobal('fetch', fetchMock)
      const { state, unmount } = mount(useList)
      expect(state.loading).toBe(true)

      await vi.waitFor(() => expect(state.loading).toBe(false))
      expect(state.isLoading).toBe(true)
      expect(fetchMock).toHaveBeenCalledOnce()
      unmount()
    })

    it('holds a cold load until the list arrives', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const response = createDeferred<Response>()
      vi.stubGlobal('fetch', () => response.promise)
      const { state, unmount } = mount(useList)

      await act(() => vi.advanceTimersByTimeAsync(5_000))
      expect(state.loading).toBe(true)

      response.resolve(jsonResponse({ success: true, data: [] }))
      await vi.waitFor(() => expect(state.loading).toBe(false))
      expect(state.isLoading).toBe(false)
      unmount()
    })
  }
)
