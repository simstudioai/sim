'use client'

import { lazy, type ReactNode, Suspense, useCallback, useLayoutEffect, useRef } from 'react'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { waitForUserReason } from '@/lib/mothership/tools/wait-for-user'
import { ChatPanelLayout } from '@/app/workspace/[workspaceId]/home/components/chat-panel-layout'
import { WaitForUserCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/wait-for-user-card'
import { MothershipResourcesProvider } from '@/app/workspace/[workspaceId]/home/components/mothership-resources-context'
import { useBrowserTabResources } from '@/app/workspace/[workspaceId]/home/hooks/use-browser-tab-resources'
import type { useChat } from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import type { useChatResourcePanel } from '@/app/workspace/[workspaceId]/home/hooks/use-resource-panel'
import { useTerminalTabResources } from '@/app/workspace/[workspaceId]/home/hooks/use-terminal-tab-resources'
import { type ChatMessage, ToolCallStatus } from '@/app/workspace/[workspaceId]/home/types'

const MothershipView = lazy(() =>
  import('@/app/workspace/[workspaceId]/home/components/mothership-view/mothership-view').then(
    (m) => ({ default: m.MothershipView })
  )
)

/** The agent's open wait on the user in the turn still streaming, if it is waiting. */
function findPendingWait(messages: ChatMessage[]) {
  return messages
    .at(-1)
    ?.contentBlocks?.find(
      (block) =>
        block.toolCall?.name === WAIT_FOR_USER_TOOL &&
        block.toolCall.status === ToolCallStatus.executing
    )?.toolCall
}

interface ChatResourcePanelProps {
  workspaceId?: string
  organizationId?: string
  allowBuildControls?: boolean
  chat: ReturnType<typeof useChat>
  panel: ReturnType<typeof useChatResourcePanel>
  children: ReactNode
  header?: ReactNode
  headerEnd?: ReactNode
  onSummarize?: (message: string, filters: WorkspaceSearchFilters) => void
}

/**
 * Shared resource panel chrome for workspace and organization chat. Opening the panel by hand moves
 * focus into its first control; however the panel closes (its close, its last tab closing), focus
 * inside it returns to the opener, or the composer where there is none. While the panel covers the
 * conversation, the agent's wait on the user (a sign-in in its browser) shows above it, so its Done
 * stays reachable.
 */
export function ChatResourcePanel({
  workspaceId,
  organizationId,
  allowBuildControls = !organizationId,
  chat,
  panel,
  children,
  header,
  headerEnd,
  onSummarize,
}: ChatResourcePanelProps) {
  useBrowserTabResources(panel.desktopTabResourceOptions)
  useTerminalTabResources(panel.desktopTabResourceOptions)
  const {
    resolvedChatId,
    desktopScopeId,
    resources,
    activeResourceId,
    removeResource,
    reorderResources,
    setTableViewContext,
    previewSession,
    isSending,
    messages,
  } = chat
  const {
    isResourceCollapsed,
    isPanelFullscreen,
    togglePanelFullscreen,
    resourceActivityIds,
    selectResourceFromUser,
    addResourceFromUser,
    closePanel,
    openPanel,
    chatAreaRef,
    handleResourceInteraction,
  } = panel
  const pendingWait = isSending ? findPendingWait(messages) : undefined
  const openerRef = useRef<HTMLButtonElement>(null)
  const chatAreaElementRef = useRef<HTMLDivElement | null>(null)
  const chatArea = useCallback(
    (element: HTMLDivElement | null) => {
      chatAreaElementRef.current = element
      return chatAreaRef(element)
    },
    [chatAreaRef]
  )
  const openFromUser = () => {
    openPanel()
    requestAnimationFrame(() => {
      const controls = chatAreaElementRef.current?.querySelectorAll<HTMLButtonElement>(
        '[data-mothership-panel] button:not(:disabled)'
      )
      Array.from(controls ?? [])
        .find((control) => control.tabIndex >= 0 && control.getClientRects().length > 0)
        ?.focus()
    })
  }
  const wasCollapsedRef = useRef(isResourceCollapsed)
  /**
   * Runs as the panel closes, before the browser moves focus out of the now inert panel to the
   * page itself. Focus already on the page counts as the panel's, since closing the last tab removes
   * the focused control before this runs, but goes only to the opener.
   */
  useLayoutEffect(() => {
    const wasCollapsed = wasCollapsedRef.current
    wasCollapsedRef.current = isResourceCollapsed
    if (!isResourceCollapsed || wasCollapsed) return
    const chatAreaElement = chatAreaElementRef.current
    const panelElement = chatAreaElement?.querySelector('[data-mothership-panel]')
    const focused = document.activeElement
    const focusWasLost = !focused || focused === document.body
    if (!focusWasLost && !panelElement?.contains(focused)) return
    const opener = openerRef.current
    if (opener && opener.getClientRects().length > 0) {
      opener.focus()
      return
    }
    // Lost focus may not have been in the panel (a chat switch), so it never raises a keyboard.
    if (focusWasLost) return
    chatAreaElement?.querySelector<HTMLElement>('textarea:not([data-mothership-panel] *)')?.focus()
  }, [isResourceCollapsed])
  const summarize = useCallback(
    (message: string, filters: WorkspaceSearchFilters) => {
      if (onSummarize) onSummarize(message, filters)
      else void chat.sendMessage(message, undefined, undefined, { assistantSearch: filters })
    },
    [onSummarize, chat.sendMessage]
  )
  return (
    <ChatPanelLayout
      ref={chatArea}
      header={header}
      headerEnd={headerEnd}
      collapsed={isResourceCollapsed}
      fullscreen={isPanelFullscreen}
      covered={!togglePanelFullscreen}
      empty={resources.length === 0}
      activityCount={resourceActivityIds.size}
      onOpen={resources.length > 0 || allowBuildControls ? openFromUser : undefined}
      openerRef={openerRef}
      panel={
        <MothershipResourcesProvider
          selectResource={selectResourceFromUser}
          addResource={addResourceFromUser}
          removeResource={removeResource}
          reorderResources={reorderResources}
        >
          <Suspense fallback={null}>
            <MothershipView
              workspaceId={workspaceId}
              organizationId={organizationId}
              allowBuildControls={allowBuildControls}
              chatId={resolvedChatId}
              desktopScopeId={desktopScopeId}
              resources={resources}
              onTableViewContextChange={setTableViewContext}
              activeResourceId={activeResourceId}
              activityResourceIds={resourceActivityIds}
              isCollapsed={isResourceCollapsed}
              isFullscreen={isPanelFullscreen}
              onToggleFullscreen={togglePanelFullscreen}
              onClose={closePanel}
              previewSession={previewSession}
              isAgentResponding={isSending}
              onSummarize={summarize}
              onUserInteraction={handleResourceInteraction}
              notice={
                pendingWait &&
                isPanelFullscreen && (
                  <div className='px-4 pb-2'>
                    <WaitForUserCard
                      toolCallId={pendingWait.id}
                      reason={waitForUserReason(pendingWait.params)}
                      waiting
                    />
                  </div>
                )
              }
            />
          </Suspense>
        </MothershipResourcesProvider>
      }
    >
      {children}
    </ChatPanelLayout>
  )
}
