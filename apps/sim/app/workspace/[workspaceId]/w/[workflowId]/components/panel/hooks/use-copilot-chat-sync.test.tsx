/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRequestJson } = vi.hoisted(() => ({ mockRequestJson: vi.fn() }))
vi.mock('@/lib/api/client/request', () => ({ requestJson: mockRequestJson }))

import { useCopilotChatSync } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/hooks/use-copilot-chat-sync'
import { useCopilotChatSelection } from '@/hooks/queries/copilot-chat-selection'
import { copilotChatsKeys, useCopilotChats } from '@/hooks/queries/copilot-chats'

const WORKFLOW_ID = 'workflow-1'

function listed(id: string) {
  return { id, title: null, workflowId: WORKFLOW_ID, updatedAt: '2026-01-01', activeStreamId: null }
}

/** Long enough for a resolved read to reach the cache, notify and render. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

/** The panel's chat selection over the real list query; `resolved` is the conversation's chat. */
async function renderPanelSelection() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = createRoot(document.createElement('div'))
  const selections: Array<string | undefined> = []

  function Panel({ resolved }: { resolved?: string }) {
    const { data: chats = [] } = useCopilotChats(WORKFLOW_ID)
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

  const render = (resolved?: string) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Panel resolved={resolved} />
        </QueryClientProvider>
      )
      await settle()
    })
  await render()
  return {
    render,
    selections,
    refreshList: () =>
      act(async () => {
        await client.invalidateQueries({ queryKey: copilotChatsKeys.list(WORKFLOW_ID) })
        await settle()
      }),
    unmount: () => act(() => root.unmount()),
  }
}

describe('useCopilotChatSync', () => {
  beforeEach(() => mockRequestJson.mockReset())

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

  it('leaves a chat another tab deleted', async () => {
    mockRequestJson.mockResolvedValueOnce({ chats: [listed('deleted'), listed('kept')] })
    const panel = await renderPanelSelection()
    await act(settle)
    expect(panel.selections.at(-1)).toBe('deleted')

    mockRequestJson.mockResolvedValueOnce({ chats: [listed('kept')] })
    await panel.refreshList()
    await act(settle)

    expect(panel.selections.at(-1)).toBeUndefined()
    panel.unmount()
  })
})
