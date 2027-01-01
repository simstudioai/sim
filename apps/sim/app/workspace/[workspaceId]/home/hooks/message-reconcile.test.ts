import { describe, expect, it } from 'vitest'
import type { PersistedMessage } from '@/lib/mothership/chat/persisted-message'
import {
  markMessageStopped,
  reconcileLiveAssistantTurn,
} from '@/app/workspace/[workspaceId]/home/hooks/message-reconcile'

describe('markMessageStopped', () => {
  it.each(['executing', 'pending', 'awaiting_approval'] as const)(
    'settles a %s tool row as stopped',
    (state) => {
      const message: PersistedMessage = {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        timestamp: '2026-09-29T00:00:00.000Z',
        contentBlocks: [
          {
            type: 'tool',
            endedAt: 1,
            toolCall: { id: 'call-1', name: 'gmail_read_v2', state },
          },
        ],
      }

      const stopped = markMessageStopped(message)

      expect(stopped.contentBlocks?.[0].toolCall?.state).toBe('cancelled')
    }
  )
})

describe('reconcileLiveAssistantTurn', () => {
  const at = '2026-12-31T00:00:00.000Z'
  const owner: PersistedMessage = {
    id: 'stream-1',
    streamId: 'stream-1',
    role: 'user',
    content: 'Build it',
    timestamp: at,
  }
  const steer: PersistedMessage = {
    id: 'steer-1',
    streamId: 'stream-1',
    role: 'user',
    content: 'Use staging',
    timestamp: at,
  }
  const live: PersistedMessage = {
    id: 'live-assistant:stream-1',
    streamId: 'stream-1',
    role: 'assistant',
    content: 'Working on it',
    timestamp: at,
  }

  it('puts the live reply after a message steered into its turn, not between the two', () => {
    const messages = reconcileLiveAssistantTurn({
      messages: [owner, steer],
      streamId: 'stream-1',
      liveAssistant: live,
      activeStreamId: 'stream-1',
    })

    expect(messages.map((message) => message.id)).toEqual([
      'stream-1',
      'steer-1',
      'live-assistant:stream-1',
    ])
  })

  it('keeps the saved reply of a steered turn instead of adding the live one beside it', () => {
    const saved: PersistedMessage = { ...live, id: 'assistant-1', content: 'Done' }

    const messages = reconcileLiveAssistantTurn({
      messages: [owner, steer, saved],
      streamId: 'stream-1',
      liveAssistant: live,
      activeStreamId: null,
    })

    expect(messages.map((message) => message.id)).toEqual(['stream-1', 'steer-1', 'assistant-1'])
  })

  it('still ends a turn at the next turn’s message', () => {
    const next: PersistedMessage = { ...steer, id: 'stream-2', streamId: 'stream-2' }

    const messages = reconcileLiveAssistantTurn({
      messages: [owner, next],
      streamId: 'stream-1',
      liveAssistant: live,
      activeStreamId: 'stream-1',
    })

    expect(messages.map((message) => message.id)).toEqual([
      'stream-1',
      'live-assistant:stream-1',
      'stream-2',
    ])
  })
})
