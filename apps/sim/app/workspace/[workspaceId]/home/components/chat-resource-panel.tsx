'use client'

import { lazy, type ReactNode, Suspense, useCallback, useRef } from 'react'
import { cn } from '@sim/emcn'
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
  onSummarize?: (message: string, filters: WorkspaceSearchFilters) => void
}

/**
 * Shared resource panel chrome for workspace and organization chat. Opening or closing the panel
 * by hand moves focus with it: into the panel's first control, and back to the opener. While the
 * panel covers the conversation, the agent's wait on the user (a sign-in in its browser) shows
 * above it, so its Done stays reachable.
 */
export function ChatResourcePanel({
  workspaceId,
  organizationId,
  allowBuildControls = !organizationId,
  chat,
  panel,
  children,
  header,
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
    isResourceExpanded,
    toggleResourceExpanded,
    skipResourceTransition,
    resourceActivityIds,
    selectResourceFromUser,
    addResourceFromUser,
    collapseResource,
    expandResource,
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
    expandResource()
    requestAnimationFrame(() => {
      const controls = chatAreaElementRef.current?.querySelectorAll<HTMLButtonElement>(
        '[data-mothership-panel] button:not(:disabled)'
      )
      Array.from(controls ?? [])
        .find((control) => control.tabIndex >= 0 && control.getClientRects().length > 0)
        ?.focus()
    })
  }
  const closeFromUser = useCallback(() => {
    collapseResource()
    // Without an opener (nothing the panel can hold), focus returns to the composer.
    requestAnimationFrame(() =>
      (openerRef.current ?? chatAreaElementRef.current?.querySelector('textarea'))?.focus()
    )
  }, [collapseResource])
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
      collapsed={isResourceCollapsed}
      expanded={isResourceExpanded}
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
              isExpanded={isResourceExpanded}
              onToggleExpanded={toggleResourceExpanded}
              onClose={closeFromUser}
              previewSession={previewSession}
              isAgentResponding={isSending}
              onSummarize={summarize}
              onUserInteraction={handleResourceInteraction}
              className={skipResourceTransition ? 'transition-none!' : undefined}
              notice={
                pendingWait && (
                  // Below md the open panel always covers the conversation; above it, only when whole.
                  <div className={cn('px-4 pb-2', !isResourceExpanded && 'md:hidden')}>
                    <WaitForUserCard
                      toolCallId={pendingWait.id}
                      reason={waitForUserReason(pendingWait.params)}
                      waiting
                      output={undefined}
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
