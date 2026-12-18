/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { ApiClientError } from '@/lib/api/client/errors'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { useSelectorOptionDetail, useSelectorOptionDetails } from '@/hooks/queries/selectors'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

interface DetailsBody {
  context: { oauthCredential?: string }
  request: { kind: 'detail'; id: string } | { kind: 'details'; ids: string[] }
}

const mountedRoots = new Set<Root>()

/** Mounts `useHook` under the app's own query client, so its retry policy applies. */
function renderHook<T>(useHook: () => T) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const queryClient = getQueryClient()
  const root = createRoot(document.createElement('div'))
  mountedRoots.add(root)
  let latest: T | undefined
  function Probe() {
    latest = useHook()
    return null
  }
  const render = () =>
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>
      )
    )
  render()
  return {
    result: () => latest as T,
    rerender: render,
  }
}

function requestBodies(): DetailsBody[] {
  return mockRequestJson.mock.calls.map((call) => (call[1] as { body: DetailsBody }).body)
}

function answerWithCredentialLabels() {
  mockRequestJson.mockImplementation(async (...args: unknown[]) => {
    const { body } = args[1] as { body: DetailsBody }
    const label = (id: string) => ({ id, label: `${body.context.oauthCredential}:${id}` })
    if (body.request.kind === 'detail') return { kind: 'detail', item: label(body.request.id) }
    return { kind: 'details', results: body.request.ids.map((id) => ({ id, item: label(id) })) }
  })
}

function context(oauthCredential: string) {
  return { workflowId: 'workflow-1', workspaceId: 'workspace-1', oauthCredential }
}

beforeEach(() => {
  mockRequestJson.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  act(() => {
    for (const root of mountedRoots) root.unmount()
  })
  mountedRoots.clear()
  getQueryClient().clear()
})

describe('selector detail hydration', () => {
  it('hydrates many saved ids with one request', async () => {
    answerWithCredentialLabels()
    const ids = ['file-a', 'file-b', 'file-c', 'file-d']

    const hook = renderHook(() =>
      useSelectorOptionDetails('google.drive', {
        context: context('credential-1'),
        detailIds: ids,
        surfaceId: 'canvas:block-1:file',
      })
    )

    await act(() => vi.waitFor(() => expect(hook.result().data).toHaveLength(ids.length)))
    expect(mockRequestJson).toHaveBeenCalledOnce()
    expect(requestBodies()[0].request).toEqual({ kind: 'details', ids })
  })

  it('shares one request between surfaces showing the same saved choice', async () => {
    answerWithCredentialLabels()

    const hook = renderHook(() => ({
      canvas: useSelectorOptionDetail('google.drive', {
        context: context('credential-1'),
        detailId: 'file-a',
        surfaceId: 'canvas:block-1:file',
      }),
      editor: useSelectorOptionDetails('google.drive', {
        context: context('credential-1'),
        detailIds: ['file-a', 'file-b'],
        surfaceId: 'block-1:file',
      }),
    }))

    await act(() =>
      vi.waitFor(() => {
        expect(hook.result().canvas.data?.label).toBe('credential-1:file-a')
        expect(hook.result().editor.data).toHaveLength(2)
      })
    )
    expect(mockRequestJson).toHaveBeenCalledOnce()
  })

  it('refetches with the new credential when the credential changes', async () => {
    answerWithCredentialLabels()
    let credential = 'credential-1'
    const hook = renderHook(() =>
      useSelectorOptionDetails('google.drive', {
        context: context(credential),
        detailIds: ['file-a', 'file-b'],
        surfaceId: 'block-1:file',
      })
    )
    await act(() => vi.waitFor(() => expect(hook.result().data).toHaveLength(2)))

    credential = 'credential-2'
    hook.rerender()

    await act(() =>
      vi.waitFor(() =>
        expect(hook.result().data.map((option) => option.label)).toEqual([
          'credential-2:file-a',
          'credential-2:file-b',
        ])
      )
    )
    expect(requestBodies().map((body) => body.context.oauthCredential)).toEqual([
      'credential-1',
      'credential-2',
    ])
  })

  it('retries the ids of a failed batch together as one batch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    mockRequestJson.mockRejectedValueOnce(
      new ApiClientError({ message: 'Options unavailable', status: 502, body: {} })
    )
    answerWithCredentialLabels()
    const ids = ['file-a', 'file-b', 'file-c', 'file-d']

    const hook = renderHook(() =>
      useSelectorOptionDetails('google.drive', {
        context: context('credential-1'),
        detailIds: ids,
        surfaceId: 'block-1:file',
      })
    )

    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(requestBodies().map((body) => body.request)).toEqual([
      { kind: 'details', ids },
      { kind: 'details', ids },
    ])
    expect(hook.result().data).toHaveLength(ids.length)
  })

  it('waits out a rate limit on one id of a batch while the others resolve', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    mockRequestJson.mockResolvedValueOnce({
      kind: 'details',
      results: [
        { id: 'file-a', item: { id: 'file-a', label: 'A' } },
        { id: 'file-b', failed: true, status: 429 },
      ],
    })
    answerWithCredentialLabels()

    const hook = renderHook(() =>
      useSelectorOptionDetails('google.drive', {
        context: context('credential-1'),
        detailIds: ['file-a', 'file-b'],
        surfaceId: 'block-1:file',
      })
    )

    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(mockRequestJson).toHaveBeenCalledOnce()
    expect(hook.result().data.map((option) => option.label)).toEqual(['A'])

    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(requestBodies()[1].request).toEqual({ kind: 'detail', id: 'file-b' })
    expect(hook.result().data.map((option) => option.label)).toEqual(['A', 'credential-1:file-b'])
  })

  it('waits out a rate limit until the bucket refills instead of retrying a second later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const refillInMs = 30_000
    mockRequestJson.mockRejectedValueOnce(
      new ApiClientError({
        message: 'Rate limit exceeded',
        status: 429,
        body: { error: 'Rate limit exceeded', retryAfter: Date.now() + refillInMs },
      })
    )
    answerWithCredentialLabels()

    const hook = renderHook(() =>
      useSelectorOptionDetails('google.drive', {
        context: context('credential-1'),
        detailIds: ['file-a', 'file-b'],
        surfaceId: 'block-1:file',
      })
    )

    await act(() => vi.advanceTimersByTimeAsync(refillInMs - 1_000))
    expect(mockRequestJson).toHaveBeenCalledOnce()

    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(mockRequestJson).toHaveBeenCalledTimes(2)
    expect(requestBodies()[1].request).toEqual({ kind: 'details', ids: ['file-a', 'file-b'] })
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(hook.result().data).toHaveLength(2)
  })
})
