/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { useCopilotChatSync } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/hooks/use-copilot-chat-sync'
import { useCopilotChatSelection } from '@/hooks/queries/copilot-chat-selection'
import { copilotChatsKeys, useCopilotChats } from '@/hooks/queries/copilot-chats'

const { mockRequestJson } = apiClientRequestMockFns
const WORKFLOW_ID = 'workflow-1'

function listed(id: string) {
  return { id, title: null, workflowId: WORKFLOW_ID, updatedAt: '2026-01-01', activeStreamId: null }
}

/** Lets a resolved read reach the cache, notify and render. */
function settle() {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(20)
  })
}

/** The panel's chat selection over the real list query; `resolved` is the conversation's chat. */
async function renderPanelSelection() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let root = createRoot(document.createElement('div'))
  const selections: Array<string | undefined> = []

  function Panel({ resolved }: { resolved?: string }) {
    const { data: chats } = useCopilotChats(WORKFLOW_ID)
    const { chatId, setChatId } = useCopilotChatSelection(WORKFLOW_ID)
    selections.push(chatId)
    useCopilotChatSync({
      workflowId: WORKFLOW_ID,
      enabled: true,
      chats,
      chatId,
      resolvedChatId: resolved,
      setChatId,
    })
    return null
  }

  const render = async (resolved?: string) => {
    act(() => {
      root.render(
        <QueryClientProvider client={client}>
          <Panel resolved={resolved} />
        </QueryClientProvider>
      )
    })
    await settle()
  }
  await render()
  return {
    render,
    selections,
    refreshList: async () => {
      void client.invalidateQueries({ queryKey: copilotChatsKeys.list(WORKFLOW_ID) })
      await settle()
    },
    /** Opens the panel again after the cached list was dropped, as on a later visit. */
    reopen: async () => {
      act(() => root.unmount())
      client.removeQueries({ queryKey: copilotChatsKeys.list(WORKFLOW_ID) })
      act(() => {
        root = createRoot(document.createElement('div'))
        root.render(
          <QueryClientProvider client={client}>
            <Panel />
          </QueryClientProvider>
        )
      })
      await settle()
    },
    unmount: () => act(() => root.unmount()),
  }
}

describe('useCopilotChatSync', () => {
  beforeEach(() => {
    mockRequestJson.mockReset()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stays in the chat a first message creates while the list is still being read', async () => {
    mockRequestJson.mockResolvedValueOnce({ chats: [] })
    const panel = await renderPanelSelection()
    mockRequestJson.mockReturnValue(new Promise(() => {}))

    await panel.render('created-chat')

    const selectedAt = panel.selections.indexOf('created-chat')
    expect(selectedAt).toBeGreaterThan(-1)
    expect(new Set(panel.selections.slice(selectedAt))).toEqual(new Set(['created-chat']))
    panel.unmount()
  })

  it.each([
    ['is still loading', () => new Promise(() => {})],
    ['failed to load', () => Promise.reject(new Error('Service unavailable'))],
  ])('stays in the open chat while the list %s', async (_, read) => {
    mockRequestJson.mockResolvedValueOnce({ chats: [listed('open')] })
    const panel = await renderPanelSelection()
    await settle()
    expect(panel.selections.at(-1)).toBe('open')

    mockRequestJson.mockImplementation(read)
    await panel.reopen()

    expect(panel.selections.at(-1)).toBe('open')
    panel.unmount()
  })

  it('leaves a chat another tab deleted', async () => {
    mockRequestJson.mockResolvedValueOnce({ chats: [listed('deleted'), listed('kept')] })
    const panel = await renderPanelSelection()
    await settle()
    expect(panel.selections.at(-1)).toBe('deleted')

    mockRequestJson.mockResolvedValueOnce({ chats: [listed('kept')] })
    await panel.refreshList()
    await settle()

    expect(panel.selections.at(-1)).toBeUndefined()
    panel.unmount()
  })
})
