/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSaveBlob } = vi.hoisted(() => ({
  mockSaveBlob: vi.fn(),
}))

vi.mock('@/lib/uploads/client/download', () => ({
  saveBlob: mockSaveBlob,
}))

vi.hoisted(() => {
  const legacyNewestFirst = {
    state: {
      messages: [
        {
          id: 'msg-5',
          content: 'Uploaded 3 files',
          workflowId: 'wf-1',
          type: 'user',
          timestamp: '2026-07-13T00:00:00.000Z',
          attachments: [{ id: 'c', filename: 'c.txt', media_type: 'text/plain', size: 1 }],
        },
        {
          id: 'msg-4',
          content: 'Uploaded 2 files',
          workflowId: 'wf-1',
          type: 'user',
          timestamp: '2026-07-13T00:00:00.000Z',
          attachments: [
            { id: 'a', filename: 'a.txt', media_type: 'text/plain', size: 1 },
            { id: 'b', filename: 'b.txt', media_type: 'text/plain', size: 1 },
          ],
        },
        {
          id: 'msg-3',
          content: 'Uploaded 3 files',
          workflowId: 'wf-1',
          type: 'user',
          timestamp: '2026-07-13T00:00:00.000Z',
        },
        {
          id: 'msg-2',
          content: 'response',
          workflowId: 'wf-1',
          type: 'workflow',
          timestamp: '2026-07-13T00:00:00.000Z',
        },
        {
          id: 'msg-1',
          content: 'hi',
          workflowId: 'wf-1',
          type: 'user',
          timestamp: '2026-07-13T00:00:00.000Z',
        },
      ],
    },
    version: 0,
  }
  window.localStorage.setItem('chat-store', JSON.stringify(legacyNewestFirst))
})

import { useChatStore } from '@/stores/chat/store'

const migratedMessages = useChatStore
  .getState()
  .messages.map(({ id, content }) => ({ id, content }))

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(reader.error))
    reader.readAsText(blob)
  })
}

describe('chat store message ordering', () => {
  it('migrates v0 persisted messages from newest-first to insertion order', () => {
    expect(migratedMessages.map((message) => message.id)).toEqual([
      'msg-1',
      'msg-2',
      'msg-3',
      'msg-4',
      'msg-5',
    ])
  })

  it('clears only the stand-in text naming the send’s own file count', () => {
    expect(migratedMessages.slice(2)).toEqual([
      { id: 'msg-3', content: 'Uploaded 3 files' },
      { id: 'msg-4', content: '' },
      { id: 'msg-5', content: 'Uploaded 3 files' },
    ])
  })

  describe('addMessage', () => {
    beforeEach(() => {
      mockSaveBlob.mockClear()
      useChatStore.setState({ messages: [] })
    })

    it('appends messages so insertion order is conversation order, even with identical timestamps', () => {
      const { addMessage } = useChatStore.getState()
      const timestamp = new Date().toISOString()

      addMessage({ content: 'hi', workflowId: 'wf-1', type: 'user', timestamp } as any)
      addMessage({ content: '', workflowId: 'wf-1', type: 'workflow', timestamp } as any)

      const types = useChatStore.getState().messages.map((m) => m.type)
      expect(types).toEqual(['user', 'workflow'])
    })

    it('keeps only the most recent messages when trimming to the cap', () => {
      const { addMessage } = useChatStore.getState()

      for (let i = 0; i < 55; i++) {
        addMessage({ content: `m${i}`, workflowId: 'wf-1', type: 'user' })
      }

      const messages = useChatStore.getState().messages
      expect(messages).toHaveLength(50)
      expect(messages[0].content).toBe('m5')
      expect(messages[messages.length - 1].content).toBe('m54')
    })
  })

  it('resets persisted identity and transient UI state', () => {
    useChatStore.setState({
      isChatOpen: true,
      chatPosition: { x: 10, y: 20 },
      chatWidth: 500,
      chatHeight: 400,
      messages: [
        {
          id: 'message-a',
          content: 'private response',
          workflowId: 'workflow-a',
          type: 'workflow',
          timestamp: '2026-08-31T00:00:00.000Z',
        },
      ],
      selectedWorkflowOutputs: { 'workflow-a': ['output-a'] },
      conversationIds: { 'workflow-a': 'conversation-a' },
    })

    useChatStore.getState().reset()

    expect(useChatStore.getState()).toMatchObject({
      isChatOpen: false,
      chatPosition: null,
      chatWidth: 328,
      chatHeight: 286,
      messages: [],
      selectedWorkflowOutputs: {},
      conversationIds: {},
    })
  })

  describe('exportChatCSV', () => {
    beforeEach(() => {
      mockSaveBlob.mockClear()
      useChatStore.setState({
        messages: [
          {
            id: 'msg-formula',
            content: '=1+1',
            workflowId: 'wf-1',
            type: 'workflow',
            timestamp: '2026-08-22T12:00:00.000Z',
          },
        ],
      })
    })

    it('neutralizes formula-leading message content', async () => {
      useChatStore.getState().exportChatCSV('wf-1')

      expect(mockSaveBlob).toHaveBeenCalledOnce()
      const [blob, filename] = mockSaveBlob.mock.calls[0] as [Blob, string]
      expect(filename).toMatch(/^chat-wf-1-.*\.csv$/)
      await expect(readBlob(blob)).resolves.toContain("workflow,'=1+1")
    })
  })
})
