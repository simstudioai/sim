import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
const { mockRequestJson } = apiClientRequestMockFns
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import {
  holdsPlace,
  withoutRequeueFields,
} from '@/app/workspace/[workspaceId]/home/hooks/send-queue-policy'
import {
  DISPOSITION_READ_TIMEOUT_MS,
  type LiveRun,
  LONG_TOOL_MS,
  readSteerDisposition,
  shouldSteer,
  STEER_CAPACITY_RETRIES,
  STEER_REQUEST_TIMEOUT_MS,
  steerAnswer,
  steeredEntry,
  steerLiveRun,
  withSteer,
} from '@/app/workspace/[workspaceId]/home/hooks/steer'
import {
  type ContentBlock,
  ToolCallStatus,
  type ToolCallStatus as ToolCallStatusValue,
} from '@/app/workspace/[workspaceId]/home/types'
import type { QueuedMothershipMessage } from '@/stores/mothership-queue/types'

const NOW = 1_000_000
const run: LiveRun = { streamId: 'stream-1', chatId: 'chat-1', requestMode: 'agent' }
const message: QueuedMothershipMessage = {
  id: 'queued-1',
  content: 'use the staging table instead',
  requestMode: 'agent',
}

function tool(
  status: ToolCallStatusValue,
  startedAtMs?: number,
  name = 'run_workflow'
): ContentBlock {
  return {
    type: 'tool_call',
    toolCall: { id: `call-${status}`, name, status, ...(startedAtMs ? { startedAtMs } : {}) },
  }
}

function refusal(status: number): ApiClientError {
  return new ApiClientError({ status, message: 'refused', body: null })
}

describe('shouldSteer', () => {
  it('steers a text message into a live turn of the same mode', () => {
    expect(shouldSteer(message, run, [tool(ToolCallStatus.executing, NOW - 2_000)], NOW)).toBe(true)
  })

  it('keeps today’s stop-and-send with no live turn', () => {
    expect(shouldSteer(message, null, [], NOW)).toBe(false)
  })

  it('stops a turn whose tool has run past the long-tool bound, since a steer would wait on it', () => {
    const long = [tool(ToolCallStatus.executing, NOW - LONG_TOOL_MS - 1)]
    expect(shouldSteer(message, run, long, NOW)).toBe(false)
  })

  it('stops a turn held on the user, where a steer would never apply', () => {
    expect(shouldSteer(message, run, [tool(ToolCallStatus.awaiting_approval)], NOW)).toBe(false)
    const waiting = [tool(ToolCallStatus.executing, NOW - 1_000, WAIT_FOR_USER_TOOL)]
    expect(shouldSteer(message, run, waiting, NOW)).toBe(false)
  })

  it('stops a turn whose running tool has no known start, since it may be a long one', () => {
    expect(shouldSteer(message, run, [tool(ToolCallStatus.executing)], NOW)).toBe(false)
  })

  it('ignores a long tool that already finished', () => {
    expect(shouldSteer(message, run, [tool(ToolCallStatus.success, NOW - 60_000)], NOW)).toBe(true)
  })

  const textPlus: Array<[string, Partial<QueuedMothershipMessage>]> = [
    [
      'attachments',
      {
        fileAttachments: [
          { id: 'f', key: 'k', filename: 'a.png', media_type: 'image/png', size: 1 },
        ],
      },
    ],
    ['contexts', { contexts: [{ kind: 'current_workflow', workflowId: 'w', label: 'W' }] }],
    ['search filters', { assistantSearch: { startDate: '2026-12-01T00:00:00Z' } }],
    ['another mode', { requestMode: 'plan' }],
    ['an earlier attempt’s id', { resumeUserMessageId: 'earlier' }],
  ]
  it.each(textPlus)(
    'sends a message with %s the old way, since a steer carries text alone',
    (_, extra) => {
      expect(shouldSteer({ ...message, ...extra }, run, [], NOW)).toBe(false)
    }
  )
})

describe('steerAnswer', () => {
  it('keeps a queued or applied steer in the run', () => {
    expect(steerAnswer({ status: 'queued' }, 1)).toEqual({ kind: 'in-run', settled: false })
    expect(steerAnswer({ status: 'applied' }, 1)).toEqual({ kind: 'in-run', settled: true })
  })

  it('treats a not_applied steer or a definite refusal as never taken', () => {
    expect(steerAnswer({ status: 'not_applied' }, 1)).toEqual({ kind: 'refused' })
    expect(steerAnswer({ error: refusal(422) }, 1)).toEqual({ kind: 'refused' })
    expect(steerAnswer({ error: refusal(503) }, 1)).toEqual({ kind: 'refused' })
  })

  it('waits out a full pending queue a few times, then treats it as never taken', () => {
    expect(steerAnswer({ error: refusal(429) }, STEER_CAPACITY_RETRIES)).toEqual({ kind: 'retry' })
    expect(steerAnswer({ error: refusal(429) }, STEER_CAPACITY_RETRIES + 1)).toEqual({
      kind: 'refused',
    })
  })

  it.each([
    ['an unavailable worker', refusal(502)],
    ['a network failure', new TypeError('Failed to fetch')],
  ])('leaves the steer’s fate open after %s, since the run may hold it', (_, error) => {
    expect(steerAnswer({ error }, 1)).toEqual({ kind: 'unclear' })
  })
})

describe('steeredEntry', () => {
  it('waits out of the drain while its run answers for it, so it is neither sent nor a follow-up', () => {
    expect(holdsPlace(steeredEntry(message, 'steer-1', 'stream-1'))).toBe(false)
    /** Send now is the user's say-so: a hold from an earlier refusal must not keep it from going out. */
    expect(holdsPlace(steeredEntry({ ...message, hold: 'refused' }, 'steer-1'))).toBe(true)
    /** A failed send of it comes back as an ordinary entry that holds its place. */
    expect(holdsPlace(withoutRequeueFields(steeredEntry(message, 'steer-1', 'stream-1')))).toBe(
      true
    )
  })
})

describe('withSteer', () => {
  type Row = { id: string; role: 'user' | 'assistant'; streamId?: string }
  const owner: Row = { id: 'stream-1', role: 'user', streamId: 'stream-1' }
  const reply: Row = { id: 'reply', role: 'assistant', streamId: 'stream-1' }
  const earlier: Row = { id: 'steer-0', role: 'user', streamId: 'stream-1' }
  const steer: Row = { id: 'steer-1', role: 'user', streamId: 'stream-1' }

  it('places a steer after its turn’s message and earlier steers, ahead of the reply', () => {
    expect(withSteer([owner, earlier, reply], steer).map((m) => m.id)).toEqual([
      'stream-1',
      'steer-0',
      'steer-1',
      'reply',
    ])
  })
})

describe('readSteerDisposition', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives up on reads that hang, so neither the steer nor the queue behind it waits on them', async () => {
    vi.useFakeTimers()
    mockRequestJson.mockImplementation(
      (_contract: unknown, input: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )

    const read = readSteerDisposition('chat-1', 'stream-1', 'steer-1')
    await vi.advanceTimersByTimeAsync(DISPOSITION_READ_TIMEOUT_MS * 3 + 10_000)

    await expect(read).resolves.toBeUndefined()
  })
})

describe('steerLiveRun', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives up on a steer request that hangs, leaving its fate open instead of holding Send now', async () => {
    vi.useFakeTimers()
    mockRequestJson.mockImplementation(
      (_contract: unknown, input: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )

    const steer = steerLiveRun(run, 'steer-1', 'use staging')
    await vi.advanceTimersByTimeAsync(STEER_REQUEST_TIMEOUT_MS + 1)

    await expect(steer).resolves.toEqual({ kind: 'unclear' })
  })
})
