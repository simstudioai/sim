/** @vitest-environment jsdom */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { useBlockVisibility } from '@/hooks/queries/block-visibility'
import { useCustomBlocks } from '@/hooks/queries/custom-blocks'
import { useProviderModels } from '@/hooks/queries/providers'

const MINUTE_MS = 60 * 1000

function Catalogs() {
  useProviderModels('openrouter')
  useBlockVisibility('ws-1')
  useCustomBlocks('ws-1')
  return null
}

const requests = apiClientRequestMockFns.mockRequestJson
let root: Root
let client: QueryClient

/** Opens the catalogs in a client that refetches stale queries on focus only on desktop. */
async function open(desktop: boolean) {
  if (desktop) Object.assign(window, { simDesktop: {} })
  client = new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: desktop, retry: false } },
  })
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Catalogs />
      </QueryClientProvider>
    )
  })
  expect(requests).toHaveBeenCalledTimes(3)
}

/** Comes back to the window after `minutes` away. */
async function returnAfter(minutes: number) {
  await act(async () => {
    focusManager.setFocused(false)
    await vi.advanceTimersByTimeAsync(minutes * MINUTE_MS)
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
  })
}

describe('catalog refetch on window focus', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    requests.mockResolvedValue({ models: [] })
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    focusManager.setFocused(undefined)
    vi.useRealTimers()
    Reflect.deleteProperty(window, 'simDesktop')
  })

  it('waits on desktop until the catalogs are an hour old, though they are stale sooner', async () => {
    await open(true)
    await returnAfter(20)
    await returnAfter(20)
    expect(requests).toHaveBeenCalledTimes(3)
    await returnAfter(20)
    expect(requests).toHaveBeenCalledTimes(6)
  })

  it('retries at the next desktop focus when the refetch after a change failed', async () => {
    await open(true)
    requests.mockRejectedValue(new Error('offline'))
    await act(() => client.invalidateQueries())
    expect(requests).toHaveBeenCalledTimes(6)
    await returnAfter(1)
    expect(requests).toHaveBeenCalledTimes(9)
  })

  it('never refetches on focus in a browser tab', async () => {
    await open(false)
    await returnAfter(120)
    expect(requests).toHaveBeenCalledTimes(3)
  })
})
