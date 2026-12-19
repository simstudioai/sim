'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BubbleChatClose,
  BubbleChatPreview,
  Button,
  Chip,
  ChipConfirmModal,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemAction,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Duplicate,
  Layout,
  MoreHorizontal,
  Trash,
  toast,
} from '@sim/emcn'
import { BubbleChatDelay, Code as CodeIcon, Download, Lock, Plus, Unlock, X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'
import { VariableIcon } from '@/components/icons'
import { ThinkingLoader } from '@/components/ui'
import { requestJson } from '@/lib/api/client/request'
import { createWorkflowCopilotChatContract } from '@/lib/api/contracts/copilot'
import { getWorkflowNormalizedStateContract } from '@/lib/api/contracts/workflows'
import { useSession } from '@/lib/auth/client'
import { getWorkspaceUsageLimitAction } from '@/lib/billing/workspace-permissions'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  MOTHERSHIP_SEND_MESSAGE_EVENT,
  type MothershipSendMessageDetail,
} from '@/lib/mothership/events'
import { captureEvent } from '@/lib/posthog/client'
import { generateWorkflowJson } from '@/lib/workflows/operations/import-export'
import { ConversationListItem } from '@/app/workspace/[workspaceId]/components/conversation-list-item'
import { useResourceRouter } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { MothershipChat } from '@/app/workspace/[workspaceId]/home/components/mothership-chat'
import { getWorkflowCopilotUseChatOptions, useChat } from '@/app/workspace/[workspaceId]/home/hooks'
import type { FileAttachmentForApi } from '@/app/workspace/[workspaceId]/home/types'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { createCommands } from '@/app/workspace/[workspaceId]/utils/commands'
import {
  Code,
  Deploy,
  Editor,
  Toolbar,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components'
import {
  usePanelResize,
  useUsageLimits,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/hooks'
import { Variables } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/variables/variables'
import { useAutoLayout } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-auto-layout'
import { useCurrentWorkflow } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-current-workflow'
import { useWorkflowExecution } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-workflow-execution'
import { getWorkflowLockToggleIds } from '@/app/workspace/[workspaceId]/w/[workflowId]/utils'
import { useDeleteWorkflow } from '@/app/workspace/[workspaceId]/w/hooks'
import { creditLimitTargetKind } from '@/ee/access-requests/components/credit-limit-request-action'
import {
  REQUESTED_BY_ANOTHER_ADMIN,
  RequestAccessModal,
} from '@/ee/access-requests/components/request-access-action'
import { getMyAccessRequestHref } from '@/ee/access-requests/lib/navigation'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'
import { useCopilotChatSelection } from '@/hooks/queries/copilot-chat-selection'
import {
  type CopilotChatListItem,
  copilotChatsKeys,
  useCopilotChats,
  useDeleteCopilotChat,
} from '@/hooks/queries/copilot-chats'
import { useFolderMap } from '@/hooks/queries/folders'
import { canDuplicateAny, isWorkflowEffectivelyLocked } from '@/hooks/queries/utils/folder-tree'
import { fetchWorkflowSourceText } from '@/hooks/queries/workflow-source'
import { useDuplicateWorkflowMutation, useWorkflowMap } from '@/hooks/queries/workflows'
import { useCollaborativeWorkflow } from '@/hooks/use-collaborative-workflow'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { usePostHog } from '@/hooks/use-posthog'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { useChatStore } from '@/stores/chat/store'
import { useVariablesModalStore } from '@/stores/modals/variables/store'
import type { ChatContext, PanelTab } from '@/stores/panel'
import { usePanelStore } from '@/stores/panel'
import { useVariablesStore } from '@/stores/variables/store'
import { useWorkflowDiffStore } from '@/stores/workflow-diff/store'
import { captureBaselineSnapshot } from '@/stores/workflow-diff/utils'
import { useWorkflowSearchReplaceStore } from '@/stores/workflow-search-replace/store'
import { getWorkflowWithValues } from '@/stores/workflows'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const logger = createLogger('Panel')

/** The `sim_cli` commands that rewrite a workflow's graph, as their tool rows are named. */
const WORKFLOW_EDIT_TOOL_NAMES = new Set([
  'cli_workflows_operations_apply',
  'cli_workflows_state_replace',
])
const EMPTY_COPILOT_CHATS: readonly CopilotChatListItem[] = []

/**
 * Builds the persisted draft key for a workflow-copilot chat.
 *
 * Scoped per chat, not per workflow: a draft is cleared only on submit, so a
 * workflow-wide key carries one chat's typed text, contexts, and attachments
 * into the next chat selected. The workflow segment stays so each workflow
 * keeps its own unselected-chat (`new`) draft.
 */
function copilotDraftKey(
  workspaceId: string,
  workflowId: string | undefined,
  chatId: string | undefined
): string | undefined {
  return workflowId ? `${workspaceId}:workflow-copilot:${workflowId}:${chatId ?? 'new'}` : undefined
}

/** Shared chrome for the panel's tab buttons: a border only while active or hovered. */
function tabButtonClass(isActive: boolean): string {
  return cn(
    'h-[28px] rounded-md border py-[5px] text-[12.5px]',
    isActive
      ? 'border-[var(--border)]'
      : 'border-transparent hover-hover:border-[var(--border)] hover-hover:bg-[var(--surface-5)]'
  )
}

/**
 * Panel component with resizable width and tab navigation that persists across page refreshes.
 *
 * Uses a CSS-based approach to prevent hydration mismatches and flash on load:
 * 1. Width is controlled by CSS variable (--panel-width)
 * 2. Blocking script in layout.tsx sets CSS variable and data-panel-active-tab before React hydrates
 * 3. CSS rules control initial visibility based on data-panel-active-tab attribute
 * 4. React takes over visibility control after hydration completes
 * 5. Store updates CSS variable when width changes
 *
 * This ensures server and client render identical HTML, preventing hydration errors and visual flash.
 *
 * Tabs stay mounted once shown, hidden while inactive. Code mounts on first open (hasOpenedCode);
 * Copilot only when isCopilotTabAvailable.
 *
 * @returns Panel on the right side of the workflow
 */
export const Panel = memo(function Panel() {
  const router = useResourceRouter()
  const { workspaceId, workflowId: scopedWorkflowId } = useWorkflowScope()

  const posthog = usePostHog()
  const { chatEnabled } = useDeploymentShape()
  const posthogRef = useRef(posthog)

  const panelRef = useRef<HTMLElement>(null)
  const {
    isMobilePanelOpen,
    setIsMobilePanelOpen,
    activeTab: storedActiveTab,
    setActiveTab,
    _hasHydrated,
    setHasHydrated,
  } = usePanelStore(
    useShallow((state) => ({
      isMobilePanelOpen: state.isMobilePanelOpen,
      setIsMobilePanelOpen: state.setIsMobilePanelOpen,
      activeTab: state.activeTab,
      setActiveTab: state.setActiveTab,
      _hasHydrated: state._hasHydrated,
      setHasHydrated: state.setHasHydrated,
    }))
  )
  const toolbarRef = useRef<{
    focusSearch: () => void
  } | null>(null)
  const { data: session } = useSession()
  const hostContext = useWorkspaceHostContext()

  // State
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isAutoLayouting, setIsAutoLayouting] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [isDuplicating, setIsDuplicating] = useState(false)
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false)

  useEffect(() => () => setIsMobilePanelOpen(false), [setIsMobilePanelOpen])

  // Hooks
  const userPermissions = useUserPermissionsContext()
  const { isCapabilityAllowed } = usePermissionConfig()

  /**
   * The Chat tab is hidden when the deployment has Chat off, or when the user's
   * permission group hides it. Tab bodies stay mounted and are toggled with
   * `hidden`, so a persisted `activeTab: 'copilot'` would hide all of them and
   * paint an empty panel — resolve it to the toolbar instead.
   */
  const isCopilotTabAvailable = chatEnabled && isCapabilityAllowed('copilot.use')
  const activeTab: PanelTab =
    storedActiveTab === 'copilot' && !isCopilotTabAvailable ? 'toolbar' : storedActiveTab
  /**
   * The Code tab mounts the first time it opens and stays mounted: its draft subscriptions then
   * keep the source fresh while hidden, and a session that never opens it pays for none of them.
   */
  const [hasOpenedCode, setHasOpenedCode] = useState(false)
  if (activeTab === 'code' && !hasOpenedCode) setHasOpenedCode(true)
  const duplicateWorkflowMutation = useDuplicateWorkflowMutation()
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  const { handleAutoLayout: autoLayoutWithFitView } = useAutoLayout(activeWorkflowId || null)

  // Check for locked blocks (disables auto-layout)
  const hasLockedBlocks = useWorkflowStore((state) =>
    Object.values(state.blocks).some((block) => block.locked)
  )

  const allBlocksLocked = useWorkflowStore((state) => {
    const blockList = Object.values(state.blocks)
    return blockList.length > 0 && blockList.every((block) => block.locked)
  })

  const hasBlocks = useWorkflowStore((state) => Object.keys(state.blocks).length > 0)

  const { collaborativeBatchToggleLocked } = useCollaborativeWorkflow()
  const { navigateToSettings } = useSettingsNavigation()

  // Delete workflow hook
  const { isDeleting, handleDeleteWorkflow } = useDeleteWorkflow({
    workspaceId,
    workflowIds: activeWorkflowId || '',
    isActive: true,
    onSuccess: () => setIsDeleteModalOpen(false),
  })

  // Usage limits hook
  const {
    usageExceeded,
    message: usageLimitMessage,
    scope: usageLimitScope,
    isLoading: isUsageGateLoading,
  } = useUsageLimits({ workspaceId })
  const creditLimitKind = usageExceeded ? creditLimitTargetKind(usageLimitScope) : null
  const creditLimitRequest = useDiscoverAccessRequests(
    {
      kind: 'workspace',
      workspaceId,
      targetKind: creditLimitKind ?? 'usage_limit',
      limit: 1,
      offset: 0,
    },
    creditLimitKind !== null
  )
  const [showLimitRequest, setShowLimitRequest] = useState(false)
  const creditLimitTarget =
    creditLimitKind && creditLimitRequest.isSuccess && creditLimitRequest.data.enabled
      ? creditLimitRequest.data.entries.find((entry) => entry.state === 'requestable')
      : undefined

  if (showLimitRequest && !creditLimitTarget) {
    setShowLimitRequest(false)
  }

  // Workflow execution hook
  const { handleRunWorkflow, handleCancelExecution, isExecuting } = useWorkflowExecution()

  // Panel resize hook
  const { handlePointerDown } = usePanelResize()

  /**
   * Opens subscription settings modal
   */
  const openSubscriptionSettings = () => {
    navigateToSettings({ section: 'billing' })
  }

  /**
   * Cancels the currently executing workflow
   */
  const cancelWorkflow = useCallback(async () => {
    await handleCancelExecution()
  }, [handleCancelExecution])

  /**
   * Runs the workflow with usage limit check
   */
  const runWorkflow = async () => {
    if (isUsageGateLoading) return

    if (usageExceeded) {
      if (creditLimitTarget) {
        if (creditLimitTarget.pendingRequestByAnother) {
          toast.error(REQUESTED_BY_ANOTHER_ADMIN)
        } else if (creditLimitTarget.pendingRequestId) {
          router.push(
            getMyAccessRequestHref(
              { kind: 'workspace', workspaceId },
              creditLimitTarget.pendingRequestId
            )
          )
        } else {
          setShowLimitRequest(true)
        }
        return
      }
      const action = getWorkspaceUsageLimitAction(hostContext, session?.user?.id, {
        message: usageLimitMessage,
        scope: usageLimitScope,
      })
      if (action.type === 'manage-billing') {
        openSubscriptionSettings()
      } else {
        toast.error(action.message)
      }
      return
    }
    await handleRunWorkflow()
  }

  // Chat state
  const { isChatOpen, setIsChatOpen } = useChatStore(
    useShallow((state) => ({
      isChatOpen: state.isChatOpen,
      setIsChatOpen: state.setIsChatOpen,
    }))
  )
  const { isOpen: isVariablesOpen, setIsOpen: setVariablesOpen } = useVariablesModalStore(
    useShallow((state) => ({
      isOpen: state.isOpen,
      setIsOpen: state.setIsOpen,
    }))
  )

  const hasCanvasOverlay = isChatOpen || isVariablesOpen
  const isSearchOpen = useWorkflowSearchReplaceStore((state) => state.isOpen)
  const isSearchingEditor = isSearchOpen && activeTab === 'editor'

  const currentWorkflow = activeWorkflowId ? workflows[activeWorkflowId] : null
  const workflowLocked = isWorkflowEffectivelyLocked(currentWorkflow, folders)
  const canMutateWorkflow = userPermissions.canEdit && !workflowLocked
  const isInLockedFolder = Boolean(
    currentWorkflow && !canDuplicateAny([currentWorkflow], [], folders)
  )
  const { isSnapshotView } = useCurrentWorkflow()

  const {
    chatId: copilotChatId,
    setChatId: setCopilotChatId,
    peekChatId: peekCopilotChatId,
  } = useCopilotChatSelection(activeWorkflowId ?? undefined)
  /** No transcript and no send in flight, read by callbacks that outlive the render that made them. */
  const copilotPanelIdleRef = useRef(true)

  const copilotDraftWorkflowId = activeWorkflowId ?? scopedWorkflowId ?? undefined
  const copilotDraftScopeKey = copilotDraftKey(workspaceId, copilotDraftWorkflowId, copilotChatId)

  const { data: copilotChatList = EMPTY_COPILOT_CHATS } = useCopilotChats(
    isCopilotTabAvailable ? (activeWorkflowId ?? undefined) : undefined
  )
  const [isCopilotHistoryOpen, setIsCopilotHistoryOpen] = useState(false)

  const copilotChatTitle = useMemo(
    () =>
      copilotChatId ? (copilotChatList.find((c) => c.id === copilotChatId)?.title ?? null) : null,
    [copilotChatId, copilotChatList]
  )

  const queryClient = useQueryClient()
  const loadCopilotChats = useCallback(() => {
    if (!activeWorkflowId) return
    queryClient.invalidateQueries({ queryKey: copilotChatsKeys.list(activeWorkflowId) })
  }, [activeWorkflowId, queryClient])

  // Auto-select most recent on first list arrival per workflow, and drop a
  // selection that no longer matches anything in the current list (e.g. the
  // chat was deleted in another tab).
  const autoSelectAttemptedForRef = useRef<Set<string> | null>(null)
  const autoSelectAttemptedFor = (autoSelectAttemptedForRef.current ??= new Set())
  useEffect(() => {
    // The list query is skipped when the tab is unavailable, so an empty list
    // there means "not fetched", not "deleted elsewhere" — clearing on it would
    // discard the selection and latch the ref against ever restoring it.
    if (!activeWorkflowId || !isCopilotTabAvailable) return

    if (copilotChatId && !copilotChatList.find((c) => c.id === copilotChatId)) {
      setCopilotChatId(undefined)
      return
    }

    if (copilotChatId) return
    if (autoSelectAttemptedFor.has(activeWorkflowId)) return
    if (copilotChatList.length === 0) return
    autoSelectAttemptedFor.add(activeWorkflowId)
    setCopilotChatId(copilotChatList[0].id)
  }, [copilotChatList, copilotChatId, activeWorkflowId, isCopilotTabAvailable, setCopilotChatId])

  useEffect(() => {
    posthogRef.current = posthog
  }, [posthog])

  const handleCopilotSelectChat = useCallback(
    (chat: { id: string; title: string | null }) => {
      setCopilotChatId(chat.id)
      setIsCopilotHistoryOpen(false)
    },
    [setCopilotChatId]
  )

  const { mutate: deleteCopilotChat, isPending: isDeletingCopilotChat } = useDeleteCopilotChat()
  const handleCopilotDeleteChat = useCallback(
    (chatId: string) => {
      // Leave the chat first: its deleted event drops the open transcript, which would refetch.
      // Auto-select must not reopen it from the list while the delete is in flight.
      const wasOpen = copilotChatId === chatId
      if (wasOpen) {
        if (activeWorkflowId) autoSelectAttemptedFor.add(activeWorkflowId)
        setCopilotChatId(undefined)
      }
      deleteCopilotChat(
        {
          chatId,
          workflowId: activeWorkflowId ?? undefined,
          draftKey: copilotDraftKey(workspaceId, copilotDraftWorkflowId, chatId),
        },
        {
          onError: (err) => {
            logger.error('Failed to delete copilot chat', { error: toError(err).message, chatId })
            // The chat still exists: reopen it only while the panel shows no other chat or conversation.
            if (wasOpen && !peekCopilotChatId() && copilotPanelIdleRef.current)
              setCopilotChatId(chatId)
          },
        }
      )
    },
    [
      activeWorkflowId,
      autoSelectAttemptedFor,
      copilotChatId,
      copilotDraftWorkflowId,
      deleteCopilotChat,
      peekCopilotChatId,
      setCopilotChatId,
      workspaceId,
    ]
  )

  const handleCopilotToolResult = useCallback(
    (toolName: string, success: boolean, _output: unknown) => {
      if (!WORKFLOW_EDIT_TOOL_NAMES.has(toolName) || !success) return
      const workflowId = activeWorkflowId || useWorkflowRegistry.getState().activeWorkflowId
      if (!workflowId) return

      const baselineWorkflow = captureBaselineSnapshot(workflowId)

      requestJson(getWorkflowNormalizedStateContract, { params: { id: workflowId } })
        .then((freshState) => {
          const diffStore = useWorkflowDiffStore.getState()
          return diffStore.setProposedChanges(freshState as WorkflowState, undefined, {
            baselineWorkflow,
            skipPersist: true,
          })
        })
        .catch((err) => {
          logger.error('Failed to fetch/apply the edited workflow state', {
            error: toError(err).message,
            workflowId,
          })
        })
    },
    [activeWorkflowId]
  )

  const {
    messages: copilotMessages,
    isSending: copilotIsSending,
    isReconnecting: copilotIsReconnecting,
    sendMessage: copilotSendMessage,
    stopGeneration: copilotStopGeneration,
    resolvedChatId: copilotResolvedChatId,
    messageQueue: copilotMessageQueue,
    removeFromQueue: copilotRemoveFromQueue,
    sendNow: copilotSendNow,
    editQueuedMessage: copilotEditQueuedMessage,
    cancelQueueEdit: copilotCancelQueueEdit,
    editingQueuedId: copilotEditingQueuedId,
    dispatchingHeadId: copilotDispatchingHeadId,
  } = useChat(
    workspaceId,
    copilotChatId,
    getWorkflowCopilotUseChatOptions({
      workflowId: activeWorkflowId || undefined,
      onTitleUpdate: loadCopilotChats,
      onToolResult: handleCopilotToolResult,
      onRequestStarted: ({ requestId, userMessageId }) => {
        captureEvent(posthogRef.current, 'task_request_started', {
          workspace_id: workspaceId,
          view: 'copilot',
          request_id: requestId,
          user_message_id: userMessageId,
        })
      },
    })
  )

  const handleCopilotNewChat = useCallback(() => {
    if (!activeWorkflowId || !workspaceId) return
    requestJson(createWorkflowCopilotChatContract, {
      body: { workspaceId, workflowId: activeWorkflowId },
    })
      .then((data) => {
        // Seed the new chat into the list cache before selecting it. Without this, the
        // auto-select effect sees a selected id that isn't in the (still-stale) list and
        // deselects it, which leaves the panel detached from the freshly created row.
        queryClient.setQueryData<CopilotChatListItem[]>(
          copilotChatsKeys.list(activeWorkflowId),
          (prev) => [
            {
              id: data.id,
              title: null,
              workflowId: activeWorkflowId,
              updatedAt: new Date().toISOString(),
              activeStreamId: null,
            },
            ...(prev ?? []),
          ]
        )
        setCopilotChatId(data.id)
        loadCopilotChats()
      })
      .catch((err) => {
        logger.error('Failed to create copilot chat', { error: toError(err).message })
      })
  }, [activeWorkflowId, workspaceId, loadCopilotChats, setCopilotChatId, queryClient])

  const prevResolvedRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (
      copilotResolvedChatId &&
      copilotResolvedChatId !== prevResolvedRef.current &&
      !copilotChatId
    ) {
      prevResolvedRef.current = copilotResolvedChatId
      setCopilotChatId(copilotResolvedChatId)
      loadCopilotChats()
    } else {
      prevResolvedRef.current = copilotResolvedChatId
    }
  }, [copilotResolvedChatId, copilotChatId, loadCopilotChats, setCopilotChatId])

  useEffect(() => {
    copilotPanelIdleRef.current = !copilotIsSending && copilotMessages.length === 0
  }, [copilotIsSending, copilotMessages.length])

  const wasCopilotSendingRef = useRef(false)
  useEffect(() => {
    if (wasCopilotSendingRef.current && !copilotIsSending) {
      loadCopilotChats()
    }
    wasCopilotSendingRef.current = copilotIsSending
  }, [copilotIsSending, loadCopilotChats])

  const handleCopilotStopGeneration = useCallback(() => {
    captureEvent(posthogRef.current, 'task_generation_aborted', {
      workspace_id: workspaceId,
      view: 'copilot',
    })
    copilotStopGeneration()
  }, [copilotStopGeneration, workspaceId])

  const handleCopilotSubmit = useCallback(
    (text: string, fileAttachments?: FileAttachmentForApi[], contexts?: ChatContext[]) => {
      const trimmed = text.trim()
      if (!trimmed && !(fileAttachments && fileAttachments.length > 0)) return
      copilotSendMessage(trimmed || 'Analyze the attached file(s).', fileAttachments, contexts)
    },
    [copilotSendMessage]
  )

  const openPanel = useCallback(
    (tab: PanelTab) => {
      if (panelRef.current && getComputedStyle(panelRef.current).position === 'absolute') {
        setIsChatOpen(false)
        setVariablesOpen(false)
      }
      setIsMobilePanelOpen(true)
      setActiveTab(tab)
    },
    [setIsChatOpen, setVariablesOpen, setIsMobilePanelOpen, setActiveTab]
  )

  /**
   * Mark hydration as complete on mount
   * This allows React to take over visibility control from CSS
   */
  useEffect(() => {
    setHasHydrated(true)
  }, [setHasHydrated])

  /**
   * Only claims handoffs while the Chat tab can actually receive them. The
   * handler's `preventDefault()` is what tells `sendMothershipMessage` a host
   * consumed the message, so listening with the tab hidden would swallow it and
   * skip the caller's own fallback.
   */
  useEffect(() => {
    if (!isCopilotTabAvailable) return

    const handler = (e: Event) => {
      const detail = (e as CustomEvent<MothershipSendMessageDetail>).detail
      if (!detail?.message) return
      /** A mode-bearing send (Ask) belongs to the home chat, which has the mode; left unclaimed, it is stored for that surface. */
      if (detail.requestMode) return
      e.preventDefault()
      openPanel('copilot')
      copilotSendMessage(detail.message, detail.fileAttachments, detail.contexts, {
        ...(detail.resumeUserMessageId ? { resumeUserMessageId: detail.resumeUserMessageId } : {}),
      })
    }
    window.addEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, handler)
    return () => window.removeEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, handler)
  }, [isCopilotTabAvailable, openPanel, copilotSendMessage])

  useEffect(() => {
    if (activeTab !== 'copilot') return
    const id = window.setTimeout(() => {
      const textarea = document.querySelector<HTMLTextAreaElement>(
        "[data-tab-content='copilot'] textarea"
      )
      textarea?.focus()
    }, 0)
    return () => window.clearTimeout(id)
  }, [activeTab])

  /**
   * Handles tab click events
   */
  const handleTabClick = (tab: PanelTab) => {
    if (tab === 'code' && activeTab !== 'code' && scopedWorkflowId) {
      captureEvent(posthogRef.current, 'code_tab_opened', {
        workflow_id: scopedWorkflowId,
        workspace_id: workspaceId,
      })
    }
    setActiveTab(tab)
  }

  /**
   * Downloads a file with the given content
   */
  const downloadFile = useCallback((content: string, filename: string, mimeType: string) => {
    try {
      const blob = new Blob([content], { type: mimeType })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (error) {
      logger.error('Failed to download file:', error)
    }
  }, [])

  /**
   * Handles auto-layout of workflow blocks
   */
  const handleAutoLayout = useCallback(async () => {
    if (isExecuting || !canMutateWorkflow || isAutoLayouting) {
      return
    }

    setIsAutoLayouting(true)
    try {
      const result = await autoLayoutWithFitView()
      if (!result.success && result.error) {
        toast({ message: result.error })
      }
    } finally {
      setIsAutoLayouting(false)
    }
  }, [isExecuting, canMutateWorkflow, isAutoLayouting, autoLayoutWithFitView])

  /**
   * Handles exporting workflow as JSON
   */
  const handleExportJson = useCallback(async () => {
    if (!currentWorkflow || !activeWorkflowId) {
      logger.warn('No active workflow to export')
      return
    }

    setIsExporting(true)
    try {
      const workflow = getWorkflowWithValues(activeWorkflowId, workspaceId)

      if (!workflow || !workflow.state) {
        throw new Error('No workflow state found')
      }

      const workflowVariables = useVariablesStore
        .getState()
        .getVariablesByWorkflowId(activeWorkflowId)

      const jsonContent = generateWorkflowJson(workflow.state, {
        workflowId: activeWorkflowId,
        name: currentWorkflow.name,
        description: currentWorkflow.description,
        variables: workflowVariables.map((v) => ({
          id: v.id,
          name: v.name,
          type: v.type,
          value: v.value,
        })),
      })

      const filename = `${currentWorkflow.name.replace(/[^a-z0-9]/gi, '-')}.json`
      downloadFile(jsonContent, filename, 'application/json')
      logger.info('Workflow exported as JSON')
    } catch (error) {
      logger.error('Failed to export workflow as JSON:', error)
      toast.error('Failed to export workflow')
    } finally {
      setIsExporting(false)
      setIsMenuOpen(false)
    }
  }, [currentWorkflow, activeWorkflowId, downloadFile])

  /** Downloads the draft as the TypeScript the Code tab shows, with function code inline. */
  const handleDownloadSource = useCallback(async () => {
    if (!currentWorkflow || !activeWorkflowId) return

    setIsExporting(true)
    try {
      const source = await fetchWorkflowSourceText(queryClient, activeWorkflowId)
      const filename = `${currentWorkflow.name.replace(/[^a-z0-9]/gi, '-')}.ts`
      downloadFile(source, filename, 'text/typescript')
    } catch (error) {
      logger.error('Failed to download workflow source', { error })
      toast.error('Failed to download code')
    } finally {
      setIsExporting(false)
      setIsMenuOpen(false)
    }
  }, [currentWorkflow, activeWorkflowId, queryClient, downloadFile])

  /**
   * Handles duplicating the current workflow
   */
  const handleDuplicateWorkflow = useCallback(async () => {
    if (!activeWorkflowId || !userPermissions.canEdit || isDuplicating) {
      return
    }

    const sourceWorkflow = workflows[activeWorkflowId]
    if (!sourceWorkflow) return

    setIsDuplicating(true)
    try {
      const result = await duplicateWorkflowMutation.mutateAsync({
        workspaceId,
        sourceId: activeWorkflowId,
        name: `${sourceWorkflow.name} (Copy)`,
        description: sourceWorkflow.description,
        folderId: sourceWorkflow.folderId,
      })
      if (result?.id) {
        router.push(`/workspace/${workspaceId}/w/${result.id}`)
      }
    } catch (error) {
      logger.error('Error duplicating workflow:', error)
      toast.error(`Failed to duplicate "${sourceWorkflow.name}"`, {
        description: getErrorMessage(error, 'Try again.'),
      })
    } finally {
      setIsDuplicating(false)
      setIsMenuOpen(false)
    }
  }, [activeWorkflowId, userPermissions.canEdit, isDuplicating, workflows, router, workspaceId])

  /**
   * Toggles the locked state of all blocks in the workflow
   */
  const handleToggleWorkflowLock = useCallback(() => {
    const blocks = useWorkflowStore.getState().blocks
    const allLocked = Object.values(blocks).every((b) => b.locked)
    const ids = getWorkflowLockToggleIds(blocks, !allLocked)
    if (ids.length > 0) collaborativeBatchToggleLocked(ids)
    setIsMenuOpen(false)
  }, [collaborativeBatchToggleLocked])

  const canRun = userPermissions.canRead
  const isLoadingPermissions = userPermissions.isLoading
  const isButtonDisabled =
    !isExecuting && (isUsageGateLoading || (!canRun && !isLoadingPermissions))

  /**
   * Register global keyboard shortcuts using the central commands registry.
   *
   * - Mod+Enter: Run / cancel workflow (matches the Run button behavior)
   * - Mod+F: Focus Toolbar tab and search input
   */
  useRegisterGlobalCommands(() =>
    createCommands([
      {
        id: 'run-workflow',
        handler: () => {
          if (isExecuting) {
            void cancelWorkflow()
          } else {
            void runWorkflow()
          }
        },
        overrides: {
          allowInEditable: false,
        },
      },
      {
        id: 'focus-toolbar-search',
        handler: () => {
          openPanel('toolbar')
          toolbarRef.current?.focusSearch()
        },
        overrides: {
          allowInEditable: false,
        },
      },
    ])
  )

  return (
    <>
      <div
        className={cn(
          'absolute top-3 right-3 z-[var(--z-dropdown)] md:hidden',
          hasCanvasOverlay && 'hidden'
        )}
      >
        <Chip
          mobileCompact
          variant='border-shadow'
          aria-expanded={isMobilePanelOpen}
          aria-controls='workflow-panel'
          onClick={() => setIsMobilePanelOpen(true)}
        >
          Workflow
        </Chip>
      </div>
      {showLimitRequest && creditLimitTarget && (
        <RequestAccessModal
          scope={{ kind: 'workspace', workspaceId }}
          target={creditLimitTarget.target}
          label={creditLimitTarget.label}
          onClose={() => setShowLimitRequest(false)}
        />
      )}
      <aside
        ref={panelRef}
        id='workflow-panel'
        className={cn(
          'panel-container relative shrink-0 overflow-hidden bg-[var(--bg)] max-md:absolute max-md:inset-0 max-md:z-[var(--z-dropdown)] max-md:w-full! md:max-w-[max(290px,40vw)]',
          (!isMobilePanelOpen || hasCanvasOverlay) && 'max-md:hidden'
        )}
        aria-label='Workflow panel'
      >
        <div
          className={cn(
            'flex h-full flex-col border-[var(--border)] border-l pt-3.5 max-md:pt-1',
            isSearchingEditor && 'max-md:pt-0'
          )}
        >
          <div
            className={cn(
              'flex shrink-0 items-center justify-between px-3 md:hidden',
              isSearchingEditor && 'max-md:hidden'
            )}
          >
            <span className='text-[var(--text-body)] text-sm'>Workflow</span>
            <Button
              variant='ghost'
              size='icon'
              mobileCompact
              aria-label='Back to canvas'
              className='size-[30px]'
              onClick={() => setIsMobilePanelOpen(false)}
            >
              <X className='size-[14px]' />
            </Button>
          </div>
          {/* Header */}
          <div
            className={cn(
              'flex shrink-0 items-center justify-between px-2',
              isSearchingEditor && 'max-md:hidden'
            )}
          >
            {/* More and Chat */}
            <div className='flex gap-1.5'>
              <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <Button mobileCompact aria-label='Workflow actions' className='size-[30px]'>
                    <MoreHorizontal className='size-[14px]' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='start' side='bottom' sideOffset={8}>
                  <DropdownMenuItem
                    onSelect={handleAutoLayout}
                    disabled={
                      isExecuting || !canMutateWorkflow || isAutoLayouting || hasLockedBlocks
                    }
                    title={hasLockedBlocks ? 'Unlock blocks to use auto-layout' : undefined}
                  >
                    <Layout animate={isAutoLayouting} variant='clockwise' />
                    Auto layout
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setVariablesOpen(!isVariablesOpen)
                      setIsMobilePanelOpen(false)
                    }}
                  >
                    <VariableIcon />
                    Variables
                  </DropdownMenuItem>
                  {userPermissions.canAdmin && !isSnapshotView && (
                    <DropdownMenuItem
                      onSelect={handleToggleWorkflowLock}
                      disabled={!hasBlocks || workflowLocked}
                      title={
                        workflowLocked
                          ? 'Workflow is locked. Unlock it from the workflow notification or folder menu.'
                          : undefined
                      }
                    >
                      {allBlocksLocked ? <Unlock /> : <Lock />}
                      {allBlocksLocked ? 'Unlock workflow' : 'Lock workflow'}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={handleExportJson}
                    disabled={!userPermissions.canEdit || isExporting || !currentWorkflow}
                  >
                    <Download />
                    Export workflow
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={handleDownloadSource}
                    disabled={isExporting || !currentWorkflow}
                  >
                    <CodeIcon />
                    Download as code
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={handleDuplicateWorkflow}
                    disabled={!userPermissions.canEdit || isDuplicating || isInLockedFolder}
                    title={
                      isInLockedFolder ? 'Unlock the containing folder to duplicate' : undefined
                    }
                    className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-default'
                  >
                    <Duplicate />
                    Duplicate workflow
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      setIsDeleteModalOpen(true)
                    }}
                    disabled={!canMutateWorkflow || Object.keys(workflows).length <= 1}
                  >
                    <Trash />
                    Delete workflow
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                mobileCompact
                aria-label={isChatOpen ? 'Close chat' : 'Open chat'}
                className='size-[30px]'
                variant={isChatOpen ? 'active' : 'default'}
                onClick={() => {
                  setIsChatOpen(!isChatOpen)
                  setIsMobilePanelOpen(false)
                }}
              >
                {isChatOpen ? <BubbleChatClose /> : <BubbleChatPreview />}
              </Button>
            </div>

            {/* Deploy and Run */}
            <div className='flex gap-1.5'>
              <Deploy
                activeWorkflowId={activeWorkflowId}
                userPermissions={userPermissions}
                disabled={workflowLocked}
              />
              <Chip
                mobileCompact
                variant={isExecuting ? undefined : 'primary'}
                active={isExecuting}
                onClick={isExecuting ? cancelWorkflow : () => runWorkflow()}
                disabled={!isExecuting && isButtonDisabled}
                aria-label={isExecuting ? 'Stop' : 'Run'}
                leftAdornment={
                  <span
                    aria-hidden='true'
                    className='inline-flex size-5 shrink-0 items-center justify-center overflow-visible'
                  >
                    <ThinkingLoader
                      variant={isExecuting ? undefined : 'play'}
                      startVariant='play'
                      startHoldMs={140}
                      size={20}
                      morphDurationMs={isExecuting ? 650 : 180}
                      tone='inherit'
                    />
                  </span>
                }
              >
                <span className='inline-grid'>
                  <span aria-hidden='true' className='invisible col-start-1 row-start-1'>
                    Stop
                  </span>
                  <span className='col-start-1 row-start-1'>{isExecuting ? 'Stop' : 'Run'}</span>
                </span>
              </Chip>
            </div>
          </div>

          {/* Tabs */}
          <div
            className={cn(
              'flex shrink-0 items-center justify-between px-2 pt-3.5 max-md:pt-1.5',
              isSearchingEditor && 'max-md:hidden'
            )}
          >
            <div className='flex gap-1'>
              {isCopilotTabAvailable && (
                <Button
                  className={cn(
                    tabButtonClass(_hasHydrated && activeTab === 'copilot'),
                    'truncate'
                  )}
                  variant={_hasHydrated && activeTab === 'copilot' ? 'active' : 'ghost'}
                  onClick={() => handleTabClick('copilot')}
                  data-tab-button='copilot'
                >
                  Chat
                </Button>
              )}
              <Button
                className={tabButtonClass(_hasHydrated && activeTab === 'toolbar')}
                variant={_hasHydrated && activeTab === 'toolbar' ? 'active' : 'ghost'}
                onClick={() => handleTabClick('toolbar')}
                data-tab-button='toolbar'
              >
                Toolbar
              </Button>
              <Button
                className={tabButtonClass(_hasHydrated && activeTab === 'editor')}
                variant={_hasHydrated && activeTab === 'editor' ? 'active' : 'ghost'}
                onClick={() => handleTabClick('editor')}
                data-tab-button='editor'
              >
                Editor
              </Button>
              <Button
                className={tabButtonClass(_hasHydrated && activeTab === 'code')}
                variant={_hasHydrated && activeTab === 'code' ? 'active' : 'ghost'}
                onClick={() => handleTabClick('code')}
                data-tab-button='code'
              >
                Code
              </Button>
            </div>
          </div>

          {/*
            Tabs stay mounted once shown, hidden while inactive. Code mounts on first open
            (hasOpenedCode); Copilot only when isCopilotTabAvailable.
          */}
          <div className={cn('flex-1 overflow-hidden pt-3', isSearchingEditor && 'max-md:pt-0')}>
            {isCopilotTabAvailable && (
              <div
                className={
                  _hasHydrated && activeTab === 'copilot'
                    ? 'flex h-full flex-col'
                    : _hasHydrated
                      ? 'hidden'
                      : 'flex h-full flex-col'
                }
                data-tab-content='copilot'
              >
                {/* Copilot Header */}
                <div className='mx-[-1px] flex shrink-0 items-center justify-between gap-2 border border-[var(--border)] bg-[var(--surface-4)] px-3 py-1.5'>
                  <h2 className='min-w-0 flex-1 truncate text-[var(--text-primary)] text-sm'>
                    {copilotChatTitle || 'New Chat'}
                  </h2>
                  <div className='flex items-center gap-2'>
                    <Button
                      aria-label='New Chat'
                      variant='ghost'
                      className='p-0'
                      onClick={handleCopilotNewChat}
                    >
                      <Plus className='size-[14px]' />
                    </Button>
                    <DropdownMenu
                      open={isCopilotHistoryOpen}
                      onOpenChange={(open) => {
                        setIsCopilotHistoryOpen(open)
                        if (open) loadCopilotChats()
                      }}
                    >
                      <DropdownMenuTrigger asChild>
                        <Button variant='ghost' className='p-0' aria-label='Chat history'>
                          <BubbleChatDelay className='size-[14px]' />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align='end'
                        side='bottom'
                        sideOffset={8}
                        className='max-h-[280px] w-[220px]'
                      >
                        {copilotChatList.length === 0 ? (
                          <DropdownMenuItem disabled>No chats yet</DropdownMenuItem>
                        ) : (
                          <>
                            <DropdownMenuLabel>Recent</DropdownMenuLabel>
                            {copilotChatList.map((chat) => (
                              <DropdownMenuItem
                                key={chat.id}
                                active={copilotChatId === chat.id}
                                actionOpen={copilotChatId === chat.id}
                                onSelect={() => handleCopilotSelectChat(chat)}
                                action={
                                  <DropdownMenuItemAction
                                    aria-label='Delete chat'
                                    disabled={isDeletingCopilotChat}
                                    onClick={() => handleCopilotDeleteChat(chat.id)}
                                  >
                                    <Trash />
                                  </DropdownMenuItemAction>
                                }
                              >
                                <ConversationListItem
                                  title={chat.title || 'New Chat'}
                                  isActive={Boolean(chat.activeStreamId)}
                                  titleClassName='text-small'
                                />
                              </DropdownMenuItem>
                            ))}
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <MothershipChat
                  className='min-h-0 flex-1'
                  workspaceId={workspaceId}
                  messages={copilotMessages}
                  isSending={copilotIsSending}
                  isReconnecting={copilotIsReconnecting}
                  onSubmit={handleCopilotSubmit}
                  onStopGeneration={handleCopilotStopGeneration}
                  messageQueue={copilotMessageQueue}
                  editingQueuedId={copilotEditingQueuedId}
                  dispatchingHeadId={copilotDispatchingHeadId}
                  onRemoveQueuedMessage={copilotRemoveFromQueue}
                  onSendQueuedMessage={copilotSendNow}
                  onEditQueuedMessage={copilotEditQueuedMessage}
                  onCancelQueueEdit={copilotCancelQueueEdit}
                  userId={session?.user?.id}
                  chatId={copilotResolvedChatId}
                  draftScopeKey={copilotDraftScopeKey}
                  layout='copilot-view'
                />
              </div>
            )}
            <div
              className={
                _hasHydrated && activeTab === 'editor'
                  ? 'h-full'
                  : _hasHydrated
                    ? 'hidden'
                    : 'h-full'
              }
              data-tab-content='editor'
            >
              <Editor />
            </div>
            <div
              className={
                _hasHydrated && activeTab === 'toolbar'
                  ? 'h-full'
                  : _hasHydrated
                    ? 'hidden'
                    : 'h-full'
              }
              data-tab-content='toolbar'
            >
              <Toolbar ref={toolbarRef} isActive={activeTab === 'toolbar'} />
            </div>
            {hasOpenedCode && (
              <div
                className={_hasHydrated && activeTab === 'code' ? 'h-full' : 'hidden'}
                data-tab-content='code'
              >
                <Code
                  isActive={_hasHydrated && activeTab === 'code'}
                  workflowName={currentWorkflow?.name}
                />
              </div>
            )}
          </div>
        </div>

        {/* Resize Handle */}
        <div
          className='absolute top-0 bottom-0 left-[-4px] z-20 hidden w-[8px] cursor-ew-resize md:block'
          onPointerDown={handlePointerDown}
          role='separator'
          aria-orientation='vertical'
          aria-label='Resize panel'
        />
      </aside>

      {/* Delete Confirmation Modal */}
      <ChipConfirmModal
        open={isDeleteModalOpen}
        onOpenChange={setIsDeleteModalOpen}
        srTitle='Delete workflow'
        title='Delete workflow'
        defaultAction='dismiss'
        text={[
          'Delete ',
          { text: currentWorkflow?.name ?? 'this workflow', bold: true },
          '? ',
          {
            text: 'Its API, chat, schedules, and triggers will stop working.',
            error: true,
          },
          ' Past runs stay in Logs. You can restore it from Recently deleted in Settings, but must redeploy it.',
        ]}
        confirm={{
          label: 'Delete',
          onClick: handleDeleteWorkflow,
          pending: isDeleting,
          pendingLabel: 'Deleting...',
        }}
      />

      {/* Floating Variables Modal */}
      <Variables readOnly={workflowLocked} />
    </>
  )
})
