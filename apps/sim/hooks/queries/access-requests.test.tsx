/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode, useState } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { sleep } from '@sim/utils/helpers'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import type { AccessRequestApplyOutcome } from '@/ee/access-requests/lib/schemas'
import { useAccessRequestPreview } from '@/hooks/queries/access-requests'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

interface PreviewArgs {
  params: { requestId: string }
  query: { outcome: AccessRequestApplyOutcome }
}

/** Mounts the preview hook with a request and outcome the test can change. */
function mountPreview(initial: { requestId: string; outcome: AccessRequestApplyOutcome }) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let latest: ReturnType<typeof useAccessRequestPreview> | undefined
  let select: (next: { requestId: string; outcome: AccessRequestApplyOutcome }) => void = () => {}

  function Probe() {
    const [current, setCurrent] = useState(initial)
    select = setCurrent
    latest = useAccessRequestPreview('org-1', current.requestId, current.outcome)
    return null
  }

  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }

  const root = createRoot(document.createElement('div'))
  act(() => {
    root.render(
      <Wrapper>
        <Probe />
      </Wrapper>
    )
  })

  return {
    result: () => latest as ReturnType<typeof useAccessRequestPreview>,
    select: (next: { requestId: string; outcome: AccessRequestApplyOutcome }) =>
      act(() => select(next)),
    unmount: () => act(() => root.unmount()),
  }
}

async function settle(predicate: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return
    await act(async () => {
      await Promise.resolve()
      await sleep(0)
    })
  }
}

/** Answers the first preview read, then leaves every later one in flight. */
function answerFirstPreviewOnly() {
  mockRequestJson.mockImplementation((_contract: unknown, args: PreviewArgs) =>
    mockRequestJson.mock.calls.length === 1
      ? Promise.resolve({ fingerprint: `${args.params.requestId}:${args.query.outcome}` })
      : new Promise(() => {})
  )
}

describe('useAccessRequestPreview', () => {
  it('asks for the chosen outcome and keeps the last preview, marked stale, while another loads', async () => {
    answerFirstPreviewOnly()
    const { result, select, unmount } = mountPreview({ requestId: 'req-1', outcome: 'grant' })
    await settle(() => result().isSuccess)

    select({ requestId: 'req-1', outcome: 'policy' })
    await settle(() => mockRequestJson.mock.calls.length === 2)

    expect(mockRequestJson.mock.calls[1][1]).toMatchObject({ query: { outcome: 'policy' } })
    expect(result().data).toMatchObject({ fingerprint: 'req-1:grant' })
    expect(result().isPlaceholderData).toBe(true)
    unmount()
  })

  it('never shows one request’s preview while another request loads', async () => {
    answerFirstPreviewOnly()
    const { result, select, unmount } = mountPreview({ requestId: 'req-1', outcome: 'grant' })
    await settle(() => result().isSuccess)

    select({ requestId: 'req-2', outcome: 'grant' })
    await settle(() => mockRequestJson.mock.calls.length === 2)

    expect(result().data).toBeUndefined()
    unmount()
  })
})
