import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import {
  executeSelectorRequest,
  loadAllSelectorOptions,
} from '@/lib/selectors/client/execute-selector'
import {
  MAX_SELECTOR_DETAIL_IDS,
  MAX_SELECTOR_OPTIONS,
  MAX_SELECTOR_PAGES,
} from '@/lib/selectors/limits'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

const input = {
  selectorKey: 'bitbucket.workspaces' as const,
  scope: { kind: 'workspace' as const, workspaceId: 'workspace-1' },
  context: { oauthCredential: 'credential-1' },
}

describe('loadAllSelectorOptions', () => {
  it('distinguishes a complete boundary-sized catalog from a capped page walk', async () => {
    mockRequestJson.mockResolvedValueOnce({
      kind: 'list',
      items: Array.from({ length: MAX_SELECTOR_OPTIONS }, (_, index) => ({
        id: `option-${index}`,
        label: `Option ${index}`,
      })),
    })

    const complete = await loadAllSelectorOptions(input)

    expect(complete.items).toHaveLength(MAX_SELECTOR_OPTIONS)
    expect(complete.truncated).toBe(false)

    mockRequestJson.mockReset()
    mockRequestJson.mockImplementation(async (...args: unknown[]) => {
      const options = args[1] as { body: { request: { cursor?: string } } }
      const page = Number(options.body.request.cursor ?? '0')
      return {
        kind: 'list',
        items: [{ id: `page-${page}`, label: `Page ${page}` }],
        nextCursor: String(page + 1),
      }
    })

    const capped = await loadAllSelectorOptions(input)

    expect(mockRequestJson).toHaveBeenCalledTimes(MAX_SELECTOR_PAGES)
    expect(capped.items).toHaveLength(MAX_SELECTOR_PAGES)
    expect(capped.truncated).toBe(true)
  })
})

interface DetailsBody {
  context: { oauthCredential?: string }
  request: { kind: 'detail'; id: string } | { kind: 'details'; ids: string[] }
}

function requestBodies(): DetailsBody[] {
  return mockRequestJson.mock.calls.map((call) => (call[1] as { body: DetailsBody }).body)
}

/** Answers each id with a label naming the credential it was looked up with. */
function answerWithCredentialLabels() {
  mockRequestJson.mockImplementation(async (...args: unknown[]) => {
    const { body } = args[1] as { body: DetailsBody }
    const label = (id: string) => ({ id, label: `${body.context.oauthCredential}:${id}` })
    if (body.request.kind === 'detail') return { kind: 'detail', item: label(body.request.id) }
    return { kind: 'details', results: body.request.ids.map((id) => ({ id, item: label(id) })) }
  })
}

function lookUp(id: string, credential = 'credential-1', signal?: AbortSignal) {
  return executeSelectorRequest({
    selectorKey: 'google.drive',
    scope: { kind: 'workspace', workspaceId: 'workspace-1' },
    context: { oauthCredential: credential },
    request: { kind: 'detail', id },
    signal,
  })
}

/** Lets the batch window pass, then settles `pending`. */
async function afterBatchWindow<T>(pending: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(50)
  return pending
}

describe('batched detail lookups', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    mockRequestJson.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends concurrent lookups for many ids as one request and answers each with its own id', async () => {
    answerWithCredentialLabels()
    const ids = ['file-a', 'file-b', 'file-c', 'file-b']

    const results = await afterBatchWindow(Promise.all(ids.map((id) => lookUp(id))))

    expect(mockRequestJson).toHaveBeenCalledOnce()
    expect(requestBodies()[0].request).toEqual({
      kind: 'details',
      ids: ['file-a', 'file-b', 'file-c'],
    })
    expect(results.map((result) => result.kind === 'detail' && result.item?.label)).toEqual([
      'credential-1:file-a',
      'credential-1:file-b',
      'credential-1:file-c',
      'credential-1:file-b',
    ])
  })

  it('never shares a request between lookups with different credentials', async () => {
    answerWithCredentialLabels()

    const [first, second] = await afterBatchWindow(
      Promise.all([lookUp('file-a', 'credential-1'), lookUp('file-a', 'credential-2')])
    )

    expect(mockRequestJson).toHaveBeenCalledTimes(2)
    expect(first).toEqual({
      kind: 'detail',
      item: { id: 'file-a', label: 'credential-1:file-a' },
    })
    expect(second).toEqual({
      kind: 'detail',
      item: { id: 'file-a', label: 'credential-2:file-a' },
    })
  })

  it('splits more ids than one request may name into several requests', async () => {
    answerWithCredentialLabels()
    const ids = Array.from({ length: MAX_SELECTOR_DETAIL_IDS + 3 }, (_, index) => `file-${index}`)

    await afterBatchWindow(Promise.all(ids.map((id) => lookUp(id))))

    expect(
      requestBodies().map((body) => (body.request.kind === 'details' ? body.request.ids.length : 1))
    ).toEqual([MAX_SELECTOR_DETAIL_IDS, 3])
  })

  it('looks up an id too long to batch on its own', async () => {
    answerWithCredentialLabels()
    const longId = 'x'.repeat(2_000)

    await afterBatchWindow(Promise.all([lookUp('file-a'), lookUp('file-b'), lookUp(longId)]))

    expect(requestBodies().map((body) => body.request)).toEqual(
      expect.arrayContaining([
        { kind: 'details', ids: ['file-a', 'file-b'] },
        { kind: 'detail', id: longId },
      ])
    )
    expect(mockRequestJson).toHaveBeenCalledTimes(2)
  })

  it('fails only the id the server could not look up', async () => {
    mockRequestJson.mockResolvedValueOnce({
      kind: 'details',
      results: [
        { id: 'file-a', item: { id: 'file-a', label: 'A' } },
        { id: 'file-b', failed: true },
        { id: 'file-c', item: null },
      ],
    })

    const results = await afterBatchWindow(
      Promise.allSettled(['file-a', 'file-b', 'file-c'].map((id) => lookUp(id)))
    )

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(results[2]).toEqual({ status: 'fulfilled', value: { kind: 'detail', item: null } })
  })

  it('cancels the shared request only once every lookup in it is aborted', async () => {
    let requestSignal: AbortSignal | undefined
    mockRequestJson.mockImplementation(
      (...args: unknown[]) =>
        new Promise((_, reject) => {
          requestSignal = (args[1] as { signal: AbortSignal }).signal
          requestSignal.addEventListener('abort', () => reject(requestSignal?.reason))
        })
    )
    const first = new AbortController()
    const second = new AbortController()
    const lookups = [
      lookUp('file-a', 'credential-1', first.signal),
      lookUp('file-b', 'credential-1', second.signal),
    ]
    await vi.advanceTimersByTimeAsync(50)
    expect(requestSignal).toBeDefined()

    first.abort()
    await expect(lookups[0]).rejects.toBe(first.signal.reason)
    expect(requestSignal?.aborted).toBe(false)

    second.abort()
    await expect(lookups[1]).rejects.toBe(second.signal.reason)
    expect(requestSignal?.aborted).toBe(true)
  })
})
