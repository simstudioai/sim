import type { DesktopNotificationPayload } from '@sim/desktop-bridge'
import { sleep } from '@sim/utils/helpers'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { suspendBrowserScope, suspendTerminalScope } = vi.hoisted(() => ({
  suspendBrowserScope: vi.fn(async () => true),
  suspendTerminalScope: vi.fn(async () => true),
}))

vi.mock('@/lib/browser-agent/transport', () => ({ suspendBrowserScope }))
vi.mock('@/lib/terminal/transport', () => ({ suspendTerminalScope }))

import { type MothershipChatHistory, mothershipChatKeys } from '@/hooks/queries/mothership-chats'
import { desktopActivityKeys } from '@/hooks/queries/utils/desktop-activity-keys'
import {
  handleMothershipChatStatusEvent,
  reflectBackgroundChatStatus,
  resyncMothershipChatCaches,
} from '@/hooks/use-mothership-chat-events'
import { useMothershipQueueStore } from '@/stores/mothership-queue/store'

function createStatusEventClient() {
  return {
    getQueryData: vi.fn(),
    invalidateQueries: vi.fn().mockResolvedValue(undefined),
    removeQueries: vi.fn(),
  } satisfies Pick<QueryClient, 'getQueryData' | 'invalidateQueries' | 'removeQueries'>
}

/** A list refresh holds for a second after its read; on a real clock it would outlive this file. */
beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('handleMothershipChatStatusEvent', () => {
  /** A fresh client per test: list refreshes coalesce per client, as they do per tab. */
  let queryClient: ReturnType<typeof createStatusEventClient>

  beforeEach(() => {
    queryClient = createStatusEventClient()
  })

  it('keeps completed task detail when an unkeyed completion races an active stream', () => {
    queryClient.getQueryData.mockReturnValue({
      id: 'chat-1',
      title: null,
      messages: [{ id: 'new-stream' }, { id: 'live-assistant:new-stream' }],
      activeStreamId: 'new-stream',
      resources: [],
    })

    handleMothershipChatStatusEvent(
      queryClient,
      'ws-1',
      JSON.stringify({
        chatId: 'chat-1',
        type: 'completed',
        timestamp: Date.now(),
      })
    )

    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1)
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: mothershipChatKeys.workspaceLists('ws-1'),
    })
    expect(queryClient.removeQueries).not.toHaveBeenCalled()
  })

  it('invalidates completed task detail when the active stream disagreement is only stale cache', () => {
    queryClient.getQueryData.mockReturnValue({
      id: 'chat-1',
      title: null,
      messages: [{ id: 'new-stream' }, { id: 'old-stream' }],
      activeStreamId: 'new-stream',
      resources: [],
    })

    handleMothershipChatStatusEvent(
      queryClient,
      'ws-1',
      JSON.stringify({
        chatId: 'chat-1',
        type: 'completed',
        streamId: 'old-stream',
        timestamp: Date.now(),
      })
    )

    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(2)
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: mothershipChatKeys.workspaceLists('ws-1'),
    })
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: mothershipChatKeys.detail('chat-1'),
    })
    expect(queryClient.removeQueries).not.toHaveBeenCalled()
  })

  it('invalidates completed task detail when a missing stream may be newer server state', () => {
    queryClient.getQueryData.mockReturnValue({
      id: 'chat-1',
      title: null,
      messages: [{ id: 'old-stream' }],
      activeStreamId: 'old-stream',
      resources: [],
    })

    handleMothershipChatStatusEvent(
      queryClient,
      'ws-1',
      JSON.stringify({
        chatId: 'chat-1',
        type: 'completed',
        streamId: 'new-stream',
        timestamp: Date.now(),
      })
    )

    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(2)
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: mothershipChatKeys.workspaceLists('ws-1'),
    })
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: mothershipChatKeys.detail('chat-1'),
    })
    expect(queryClient.removeQueries).not.toHaveBeenCalled()
  })

  it('drops the queue of a chat deleted elsewhere and takes sends again once it is restored', () => {
    useMothershipQueueStore.getState().reset()
    const queued = { id: 'm1', content: 'follow-up' }
    const publish = (type: 'deleted' | 'created') =>
      handleMothershipChatStatusEvent(
        queryClient,
        'ws-1',
        JSON.stringify({ chatId: 'chat-1', type, timestamp: Date.now() })
      )

    useMothershipQueueStore.getState().enqueue('chat-1', queued)
    publish('deleted')
    expect(useMothershipQueueStore.getState().queues['chat-1']).toBeUndefined()
    useMothershipQueueStore.getState().enqueue('chat-1', queued)
    expect(useMothershipQueueStore.getState().queues['chat-1']).toBeUndefined()

    publish('created')
    useMothershipQueueStore.getState().enqueue('chat-1', queued)
    expect(useMothershipQueueStore.getState().queues['chat-1']?.map((m) => m.id)).toEqual(['m1'])
  })

  it('keeps started task detail when a stale started stream is older than the active stream', () => {
    queryClient.getQueryData.mockReturnValue({
      id: 'chat-1',
      title: null,
      messages: [{ id: 'old-stream' }, { id: 'new-stream' }],
      activeStreamId: 'new-stream',
      resources: [],
    })

    handleMothershipChatStatusEvent(
      queryClient,
      'ws-1',
      JSON.stringify({
        chatId: 'chat-1',
        type: 'started',
        streamId: 'old-stream',
        timestamp: Date.now(),
      })
    )

    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1)
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: mothershipChatKeys.workspaceLists('ws-1'),
    })
    expect(queryClient.removeQueries).not.toHaveBeenCalled()
  })
})

describe('chat list refreshes during one turn', () => {
  it('reads the list once for a burst and once after it, cancelling no read in flight', async () => {
    const queryClient = new QueryClient()
    const reads: AbortSignal[] = []
    const unsubscribe = new QueryObserver(queryClient, {
      queryKey: mothershipChatKeys.list('ws-1'),
      queryFn: async ({ signal }) => {
        reads.push(signal)
        await sleep(200)
        return []
      },
      staleTime: Number.POSITIVE_INFINITY,
    }).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(200)
    reads.length = 0

    handleMothershipChatStatusEvent(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'chat-1', type: 'completed' })
    )
    await vi.advanceTimersByTimeAsync(50)
    handleMothershipChatStatusEvent(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'chat-1', type: 'renamed' })
    )
    await vi.advanceTimersByTimeAsync(50)
    resyncMothershipChatCaches(queryClient, 'ws-1')

    expect(reads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5000)

    expect(reads).toHaveLength(2)
    expect(reads.filter((signal) => signal.aborted)).toHaveLength(0)
    unsubscribe()
  })
})

describe('chat detail refetches driven by status events', () => {
  function mountDetail(cached: MothershipChatHistory) {
    const queryClient = new QueryClient()
    const fetchTranscript = vi.fn(async () => cached)
    queryClient.setQueryData(mothershipChatKeys.detail('chat-1'), cached)
    const unsubscribe = new QueryObserver(queryClient, {
      queryKey: mothershipChatKeys.detail('chat-1'),
      queryFn: fetchTranscript,
      staleTime: Number.POSITIVE_INFINITY,
    }).subscribe(() => {})
    return { queryClient, fetchTranscript, unsubscribe }
  }

  const liveStream: MothershipChatHistory = {
    id: 'chat-1',
    title: null,
    messages: [
      { id: 'stream-1' },
      { id: 'live-assistant:stream-1' },
    ] as MothershipChatHistory['messages'],
    activeStreamId: 'stream-1',
    resources: [],
  }

  it('does not reload the transcript when the viewer finishes its own live stream', async () => {
    const { queryClient, fetchTranscript, unsubscribe } = mountDetail(liveStream)

    handleMothershipChatStatusEvent(queryClient, 'ws-1', {
      chatId: 'chat-1',
      type: 'completed',
      streamId: 'stream-1',
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchTranscript).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('reloads the saved transcript when a cached mid-stream detail is opened after completion', async () => {
    const queryClient = new QueryClient()
    const fetchTranscript = vi.fn(async () => ({ ...liveStream, activeStreamId: null }))
    queryClient.setQueryData(mothershipChatKeys.detail('chat-1'), liveStream)

    handleMothershipChatStatusEvent(queryClient, 'ws-1', {
      chatId: 'chat-1',
      type: 'completed',
      streamId: 'stream-1',
    })
    const unsubscribe = new QueryObserver(queryClient, {
      queryKey: mothershipChatKeys.detail('chat-1'),
      queryFn: fetchTranscript,
      staleTime: Number.POSITIVE_INFINITY,
    }).subscribe(() => {})

    await vi.waitFor(() => expect(fetchTranscript).toHaveBeenCalledTimes(1))
    unsubscribe()
  })

  it('marks the detail stale on rename without reloading the transcript', async () => {
    const { queryClient, fetchTranscript, unsubscribe } = mountDetail({
      ...liveStream,
      messages: [],
      activeStreamId: null,
    })

    handleMothershipChatStatusEvent(queryClient, 'ws-1', { chatId: 'chat-1', type: 'renamed' })
    await vi.advanceTimersByTimeAsync(0)

    expect(fetchTranscript).not.toHaveBeenCalled()
    expect(queryClient.getQueryState(mothershipChatKeys.detail('chat-1'))?.isInvalidated).toBe(true)
    unsubscribe()
  })
})

describe('resyncMothershipChatCaches', () => {
  const queryClient = {
    invalidateQueries: vi.fn().mockResolvedValue(undefined),
  } satisfies Pick<QueryClient, 'invalidateQueries'>

  it('leaves chat details untouched so a mounted stream cannot be refetched mid-turn', () => {
    resyncMothershipChatCaches(queryClient, 'ws-1')

    expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: mothershipChatKeys.details() })
    )
  })
})

describe('reflectBackgroundChatStatus', () => {
  /** What the desktop app was asked to show. */
  let shown: DesktopNotificationPayload[] = []
  let queryClient: QueryClient

  function showing(pathname: string, desktop = true) {
    shown = []
    vi.stubGlobal('window', {
      location: { pathname },
      ...(desktop
        ? {
            simDesktop: {
              settings: {
                notify: async (payload: DesktopNotificationPayload) => {
                  shown.push(payload)
                  return true
                },
              },
            },
          }
        : {}),
    })
    queryClient = new QueryClient()
    queryClient.setQueryData(mothershipChatKeys.ownerList('ws-1'), [
      { id: 'chat-b', name: 'Fix CI' },
    ])
    queryClient.setQueryData(desktopActivityKeys.list('ws-1'), [
      { chatId: 'chat-b', streamId: 's-1', state: 'running', deviceName: 'Studio Mac' },
    ])
  }

  const activityStale = () =>
    queryClient.getQueryState(desktopActivityKeys.list('ws-1'))?.isInvalidated ?? false

  const completed = JSON.stringify({ chatId: 'chat-b', type: 'completed', streamId: 's-1' })

  it('announces a chat that finished in the background, and opens it from the notification', () => {
    showing('/workspace/ws-1/chat/chat-c')

    reflectBackgroundChatStatus(queryClient, 'ws-1', completed, true)

    expect(shown).toEqual([
      {
        title: 'Fix CI',
        body: 'Sim finished responding.',
        route: '/workspace/ws-1/chat/chat-b',
        background: true,
      },
    ])
  })

  it('announces nothing while the background executor is off', () => {
    showing('/workspace/ws-1/chat/chat-c')

    reflectBackgroundChatStatus(queryClient, 'ws-1', completed, false)

    expect(shown).toEqual([])
  })

  it('leaves the chat on screen to announce itself', () => {
    showing('/workspace/ws-1/chat/chat-b')

    reflectBackgroundChatStatus(queryClient, 'ws-1', completed, true)

    expect(shown).toEqual([])
  })

  it('stays silent for a turn that only started', () => {
    showing('/workspace/ws-1/chat/chat-c')

    reflectBackgroundChatStatus(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'chat-b', type: 'started', streamId: 's-2' }),
      true
    )

    expect(shown).toEqual([])
  })

  it('refreshes which chats run on a desktop when a turn starts', () => {
    showing('/workspace/ws-1/home', false)

    reflectBackgroundChatStatus(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'chat-b', type: 'started', streamId: 's-3' }),
      true
    )

    expect(activityStale()).toBe(true)
  })

  it.each(['started', 'completed'])(
    "leaves the desktop activity alone when a teammate's turn has %s",
    (type) => {
      showing('/workspace/ws-1/home', false)

      reflectBackgroundChatStatus(
        queryClient,
        'ws-1',
        JSON.stringify({ chatId: 'teammate-chat', type, streamId: 's-9', ownChat: false }),
        true
      )

      expect(activityStale()).toBe(false)
    }
  )

  it('refreshes the desktop activity when the viewer’s own turn starts', () => {
    showing('/workspace/ws-1/home', false)

    reflectBackgroundChatStatus(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'chat-new', type: 'started', streamId: 's-4', ownChat: true }),
      true
    )

    expect(activityStale()).toBe(true)
  })

  it("never announces a teammate's chat that finished in the same workspace", () => {
    showing('/workspace/ws-1/chat/chat-c')

    reflectBackgroundChatStatus(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'teammate-chat', type: 'completed', streamId: 's-9' }),
      true
    )

    expect(shown).toEqual([])
  })

  it('tells the user a chat of theirs waits on them, even one they are looking at', () => {
    showing('/workspace/ws-1/chat/chat-b')

    reflectBackgroundChatStatus(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'chat-b', type: 'waiting', ownChat: true }),
      true
    )

    // The desktop app holds it back only while its focused window shows that chat.
    expect(shown).toEqual([
      {
        title: 'Waiting for you',
        body: 'Finish in the browser to continue.',
        route: '/workspace/ws-1/chat/chat-b',
        background: true,
      },
    ])
    expect(activityStale()).toBe(true)
  })

  it('announces one wait once, even when a takeover re-hands it', () => {
    showing('/workspace/ws-1/chat/chat-c')
    const waiting = JSON.stringify({
      chatId: 'chat-b',
      type: 'waiting',
      ownChat: true,
      toolCallId: 'wait-rehanded',
    })

    reflectBackgroundChatStatus(queryClient, 'ws-1', waiting, true)
    reflectBackgroundChatStatus(queryClient, 'ws-1', waiting, true)

    expect(shown).toHaveLength(1)
  })

  it("never tells the user a teammate's chat is waiting", () => {
    showing('/workspace/ws-1/chat/chat-c')

    reflectBackgroundChatStatus(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'teammate-chat', type: 'waiting', ownChat: false }),
      true
    )

    expect(shown).toEqual([])
  })

  it('stays silent for a later turn the chat view ran in a chat a desktop ran before', () => {
    showing('/workspace/ws-1/chat/chat-c')

    reflectBackgroundChatStatus(
      queryClient,
      'ws-1',
      JSON.stringify({ chatId: 'chat-b', type: 'completed', streamId: 's-later' }),
      true
    )

    expect(shown).toEqual([])
  })
})
