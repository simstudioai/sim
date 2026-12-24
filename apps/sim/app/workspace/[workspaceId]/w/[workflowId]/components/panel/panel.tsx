'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BubbleChatClose,
  BubbleChatPreview,
  Button,
  Chip,
  ChipSwitch,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemAction,
  DropdownMenuLabel,
  DropdownMenuStatus,
  DropdownMenuTrigger,
  Layout,
  MENU_STYLES,
  MenuActionItems,
  MoreHorizontal,
  PanelResizer,
  Spinner,
  toast,
  Trash,
} from '@sim/emcn'
import { BubbleChatDelay, Code, Download, Play, Plus, X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { SOURCE_ENTRY_FILE } from '@sim/workflow-code/limits'
import { useQueryClient } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'
import { creditLimitTargetKind } from '@/components/access-requests/credit-limit-request-action'
import {
  RequestAccessModal,
  REQUESTED_BY_ANOTHER_ADMIN,
} from '@/components/access-requests/request-access-action'
import { VariableIcon } from '@/components/icons'
import { getMyAccessRequestHref } from '@/lib/access-requests/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { createWorkflowCopilotChatContract } from '@/lib/api/contracts/copilot'
import { getWorkflowSourceContract } from '@/lib/api/contracts/workflow-source'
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
import { useChatErrorToast } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-error-toast'
import type { FileAttachmentForApi } from '@/app/workspace/[workspaceId]/home/types'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { createCommands } from '@/app/workspace/[workspaceId]/utils/commands'
import {
  Deploy,
  DeployStatus,
  Editor,
  Toolbar,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components'
import {
  useCopilotChatSync,
  usePanelResize,
  useUsageLimits,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/hooks'
import { Variables } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/variables/variables'
import { useAutoLayout } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-auto-layout'
import { useWorkflowExecution } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-workflow-execution'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'
import { useCopilotChatSelection } from '@/hooks/queries/copilot-chat-selection'
import {
  type CopilotChatListItem,
  copilotChatsKeys,
  useCopilotChats,
  useDeleteCopilotChat,
} from '@/hooks/queries/copilot-chats'
import { useFolderMap } from '@/hooks/queries/folders'
import { isWorkflowEffectivelyLocked } from '@/hooks/queries/utils/folder-tree'
import { useWorkflowMap } from '@/hooks/queries/workflows'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { usePostHog } from '@/hooks/use-posthog'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { useChatStore } from '@/stores/chat/store'
import { useVariablesModalStore } from '@/stores/modals/variables/store'
import type { ChatContext, PanelTab } from '@/stores/panel'
import { usePanelStore } from '@/stores/panel'
import { useVariablesStore } from '@/stores/variables/store'
import { useWorkflowSearchReplaceStore } from '@/stores/workflow-search-replace/store'
import { getWorkflowWithValues } from '@/stores/workflows'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

const logger = createLogger('Panel')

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

/** The panel's left-edge resize handle, apart so a width change re-renders only the handle. */
function PanelWidthResizer() {
  const { handlePointerDown, handleStep, width, minWidth, maxWidth } = usePanelResize()
  return (
    <PanelResizer
      aria-label='Resize panel'
      value={width}
      aria-valuemin={minWidth}
      aria-valuemax={Math.round(maxWidth)}
      onStep={handleStep}
      onPointerDown={handlePointerDown}
      className='absolute top-0 bottom-0 -left-1 z-20 hidden w-2 md:block'
    />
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
 * Tabs stay mounted once shown, hidden while inactive. Copilot mounts only when
 * isCopilotTabAvailable.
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
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  const { handleAutoLayout: autoLayoutWithFitView } = useAutoLayout(activeWorkflowId || null)

  // Check for locked blocks (disables auto-layout)
  const hasLockedBlocks = useWorkflowStore((state) =>
    Object.values(state.blocks).some((block) => block.locked)
  )

  const { navigateToSettings } = useSettingsNavigation()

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
          toast.error("Couldn't run workflow", { description: REQUESTED_BY_ANOTHER_ADMIN })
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
        toast.error("Couldn't run workflow", { description: action.message })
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

  const isSearchOpen = useWorkflowSearchReplaceStore((state) => state.isOpen)
  const isSearchingEditor = isSearchOpen && activeTab === 'editor'

  const currentWorkflow = activeWorkflowId ? workflows[activeWorkflowId] : null
  const workflowLocked = isWorkflowEffectivelyLocked(currentWorkflow, folders)
  /** Role-gated: offline editors keep the commands, disabled with `editPausedReason`. */
  const canEditWorkflow = userPermissions.hasEditRole && !workflowLocked
  const autoLayoutBlockedReason =
    userPermissions.editPausedReason ??
    (hasLockedBlocks
      ? 'Unlock blocks to use auto layout'
      : isExecuting
        ? 'Workflow is running'
        : undefined)

  const {
    chatId: copilotChatId,
    setChatId: setCopilotChatId,
    peekChatId: peekCopilotChatId,
  } = useCopilotChatSelection(activeWorkflowId ?? undefined)
  /** No transcript and no send in flight, read by callbacks that outlive the render that made them. */
  const copilotPanelIdleRef = useRef(true)

  const copilotDraftWorkflowId = activeWorkflowId ?? scopedWorkflowId ?? undefined
  const copilotDraftScopeKey = copilotDraftKey(workspaceId, copilotDraftWorkflowId, copilotChatId)

  const copilotChatsQuery = useCopilotChats(
    isCopilotTabAvailable ? (activeWorkflowId ?? undefined) : undefined
  )
  const copilotChatList = readableData(copilotChatsQuery) ?? EMPTY_COPILOT_CHATS
  const isCopilotChatListLoading = copilotChatsQuery.isLoading
  const isCopilotChatListFailed = isBlockingQueryError(copilotChatsQuery)
  const refetchCopilotChatList = copilotChatsQuery.refetch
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

  const {
    messages: copilotMessages,
    retryChatHistory: retryCopilotChatHistory,
    isRetryingChatHistory: isRetryingCopilotChatHistory,
    error: copilotError,
    isSending: copilotIsSending,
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
  useChatErrorToast({ error: copilotError })

  const { listChat, skipAutoSelect } = useCopilotChatSync({
    workflowId: activeWorkflowId ?? undefined,
    enabled: isCopilotTabAvailable,
    chats: copilotChatsRead,
    chatId: copilotChatId,
    resolvedChatId: copilotResolvedChatId,
    setChatId: setCopilotChatId,
  })

  const { mutate: deleteCopilotChat, isPending: isDeletingCopilotChat } = useDeleteCopilotChat()
  const handleCopilotDeleteChat = useCallback(
    (chatId: string) => {
      // Leave the chat first: its deleted event drops the open transcript, which would refetch.
      // Auto-select must not reopen it from the list while the delete is in flight.
      const wasOpen = copilotChatId === chatId
      if (wasOpen) {
        skipAutoSelect()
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
      skipAutoSelect,
      copilotChatId,
      copilotDraftWorkflowId,
      deleteCopilotChat,
      peekCopilotChatId,
      setCopilotChatId,
      workspaceId,
    ]
  )

  const handleCopilotNewChat = useCallback(() => {
    if (!activeWorkflowId || !workspaceId) return
    requestJson(createWorkflowCopilotChatContract, {
      body: { workspaceId, workflowId: activeWorkflowId },
    })
      .then((data) => {
        listChat(data.id)
        setCopilotChatId(data.id)
      })
      .catch((err) => {
        logger.error('Failed to create copilot chat', { error: toError(err).message })
      })
  }, [activeWorkflowId, workspaceId, listChat, setCopilotChatId])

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
  const panelTabOptions: { value: PanelTab; label: string }[] = [
    ...(isCopilotTabAvailable ? [{ value: 'copilot' as const, label: 'Chat' }] : []),
    { value: 'toolbar', label: 'Toolbar' },
    { value: 'editor', label: 'Editor' },
  ]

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
    if (isExecuting || !canEditWorkflow || autoLayoutBlockedReason || isAutoLayouting) {
      return
    }

    setIsAutoLayouting(true)
    try {
      const result = await autoLayoutWithFitView()
      if (!result.success && result.error) {
        toast.error("Couldn't auto layout workflow", { description: result.error })
      }
    } finally {
      setIsAutoLayouting(false)
    }
  }, [
    isExecuting,
    canEditWorkflow,
    autoLayoutBlockedReason,
    isAutoLayouting,
    autoLayoutWithFitView,
  ])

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
      toastError("Couldn't export workflow", error)
    } finally {
      setIsExporting(false)
      setIsMenuOpen(false)
    }
  }, [currentWorkflow, activeWorkflowId, downloadFile])

  /** Downloads the draft as one TypeScript file, function code inline. */
  const handleDownloadSource = useCallback(async () => {
    if (!currentWorkflow || !activeWorkflowId) return

    setIsExporting(true)
    try {
      const { data } = await requestJson(getWorkflowSourceContract, {
        params: { id: activeWorkflowId },
        query: { functionCode: 'inline' },
      })
      const filename = `${currentWorkflow.name.replace(/[^a-z0-9]/gi, '-')}.ts`
      downloadFile(data.files[SOURCE_ENTRY_FILE] ?? '', filename, 'text/typescript')
    } catch (error) {
      logger.error('Failed to download workflow source', { error })
      toastError("Couldn't download code", error)
    } finally {
      setIsExporting(false)
      setIsMenuOpen(false)
    }
  }, [currentWorkflow, activeWorkflowId, downloadFile])

  /**
   * An editor run sends the draft, which the server accepts only from someone who can edit, so
   * the run controls show by role and pause, with a reason, while the connection is down.
   */
  const canRun = userPermissions.hasEditRole
  const runPausedReason = userPermissions.editPausedReason
  /** The test chat renders only for someone who can run, whatever its stored open state. */
  const hasCanvasOverlay = (canRun && isChatOpen) || isVariablesOpen

  /**
   * Register global keyboard shortcuts using the central commands registry.
   *
   * - Mod+Enter: Run / cancel workflow (matches the Run button, so a reader gets neither)
   * - Mod+F: Focus Toolbar tab and search input
   */
  useRegisterGlobalCommands(() =>
    createCommands([
      {
        id: 'run-workflow',
        handler: () => {
          if (!canRun) return
          if (isExecuting) {
            void cancelWorkflow()
          } else if (!runPausedReason) {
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
            'flex h-full flex-col border-l border-[var(--border)] pt-3.5 max-md:pt-1',
            isSearchingEditor && 'max-md:pt-0'
          )}
        >
          <div
            className={cn(
              'flex shrink-0 items-center justify-between px-3 md:hidden',
              isSearchingEditor && 'max-md:hidden'
            )}
          >
            <span className='text-sm text-[var(--text-primary)]'>Workflow</span>
            <Button
              variant='ghost'
              size='icon'
              mobileCompact
              aria-label='Close'
              onClick={() => setIsMobilePanelOpen(false)}
            >
              <X className='size-3.5' />
            </Button>
          </div>
          {/* Header: one height whichever controls the role shows. */}
          <div
            className={cn(
              'flex min-h-8 shrink-0 items-center justify-between px-2',
              isSearchingEditor && 'max-md:hidden'
            )}
          >
            {/* More, Chat and Variables */}
            <div className='flex gap-1.5'>
              <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <Button variant='quiet' size='icon' mobileCompact aria-label='Workflow actions'>
                    <MoreHorizontal className='size-3.5' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='start' side='bottom' sideOffset={8} width='menu'>
                  <MenuActionItems
                    actions={() => [
                      userPermissions.hasEditRole &&
                        !workflowLocked && {
                          label: 'Auto layout',
                          icon: Layout,
                          onSelect: handleAutoLayout,
                          disabled: Boolean(autoLayoutBlockedReason) || isAutoLayouting,
                          disabledReason: autoLayoutBlockedReason,
                        },
                      {
                        label: 'Export',
                        icon: Download,
                        onSelect: handleExportJson,
                        disabled: isExporting || !currentWorkflow,
                      },
                      {
                        label: 'Download as code',
                        icon: Code,
                        onSelect: handleDownloadSource,
                        disabled: isExporting || !currentWorkflow,
                      },
                    ]}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
              {canRun && (
                <Button
                  size='icon'
                  mobileCompact
                  aria-label={isChatOpen ? 'Close test chat' : 'Open test chat'}
                  variant={isChatOpen ? 'active' : 'quiet'}
                  disabled={!isChatOpen && Boolean(runPausedReason)}
                  disabledReason={isChatOpen ? undefined : runPausedReason}
                  onClick={() => {
                    setIsChatOpen(!isChatOpen)
                    setIsMobilePanelOpen(false)
                  }}
                >
                  {isChatOpen ? <BubbleChatClose /> : <BubbleChatPreview />}
                </Button>
              )}
              <Button
                size='icon'
                mobileCompact
                aria-label={isVariablesOpen ? 'Close variables' : 'Open variables'}
                variant={isVariablesOpen ? 'active' : 'quiet'}
                onClick={() => {
                  setVariablesOpen(!isVariablesOpen)
                  setIsMobilePanelOpen(false)
                }}
              >
                <VariableIcon className='size-3.5' />
              </Button>
            </div>

            {/* Deploy and Run */}
            <div className='flex gap-1.5'>
              {userPermissions.hasAdminRole ? (
                <Deploy
                  activeWorkflowId={activeWorkflowId}
                  disabled={workflowLocked}
                  pausedReason={userPermissions.editPausedReason}
                />
              ) : (
                <DeployStatus activeWorkflowId={activeWorkflowId} />
              )}
              {canRun && (
                <Chip
                  mobileCompact
                  variant='border-shadow'
                  onClick={isExecuting ? cancelWorkflow : () => runWorkflow()}
                  disabled={!isExecuting && (isUsageGateLoading || Boolean(runPausedReason))}
                  disabledReason={isExecuting ? undefined : runPausedReason}
                  aria-label={isExecuting ? 'Stop' : 'Run'}
                  leftAdornment={
                    <span
                      aria-hidden='true'
                      className='inline-flex size-5 shrink-0 items-center justify-center overflow-visible'
                    >
                      {isExecuting ? <Spinner /> : <Play className='size-2.5' />}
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
              )}
            </div>
          </div>

          {/* Tabs */}
          <div
            className={cn(
              'flex shrink-0 items-center justify-between px-2 pt-3.5 max-md:pt-1.5',
              isSearchingEditor && 'max-md:hidden'
            )}
          >
            {/* `data-panel-tabs` lets the pre-hydration CSS paint the persisted tab. */}
            <div data-panel-tabs className='min-w-0'>
              <ChipSwitch
                aria-label='Panel view'
                options={panelTabOptions}
                value={activeTab}
                onChange={setActiveTab}
              />
            </div>
          </div>

          {/*
            Tabs stay mounted once shown, hidden while inactive. Copilot mounts only when
            isCopilotTabAvailable.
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
                  <h2 className='min-w-0 flex-1 truncate text-sm text-[var(--text-primary)]'>
                    {copilotChatTitle || 'New chat'}
                  </h2>
                  <div className='flex items-center gap-0.5'>
                    <Button
                      aria-label='New chat'
                      variant='quiet'
                      size='icon-sm'
                      onClick={handleCopilotNewChat}
                    >
                      <Plus className='size-3.5' />
                    </Button>
                    <DropdownMenu
                      open={isCopilotHistoryOpen}
                      onOpenChange={(open) => {
                        setIsCopilotHistoryOpen(open)
                        if (open) loadCopilotChats()
                      }}
                    >
                      <DropdownMenuTrigger asChild>
                        <Button variant='quiet' size='icon-sm' aria-label='Chat history'>
                          <BubbleChatDelay className='size-3.5' />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align='end'
                        side='bottom'
                        sideOffset={8}
                        width='menu'
                        className='max-h-[280px]'
                      >
                        <DropdownMenuStatus
                          loading={isCopilotChatListLoading}
                          error={isCopilotChatListFailed ? "Couldn't load chats" : null}
                          onRetry={refetchCopilotChatList}
                        >
                          {copilotChatList.length === 0 ? (
                            <div className={MENU_STYLES.empty}>No chats yet</div>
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
                                      aria-label={`Delete ${chat.title || 'New chat'}`}
                                      disabled={isDeletingCopilotChat}
                                      onClick={() => handleCopilotDeleteChat(chat.id)}
                                    >
                                      <Trash />
                                    </DropdownMenuItemAction>
                                  }
                                >
                                  <ConversationListItem
                                    title={chat.title || 'New chat'}
                                    isActive={Boolean(chat.activeStreamId)}
                                    titleClassName='text-control'
                                  />
                                </DropdownMenuItem>
                              ))}
                            </>
                          )}
                        </DropdownMenuStatus>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <MothershipChat
                  className='min-h-0 flex-1'
                  workspaceId={workspaceId}
                  messages={copilotMessages}
                  isSending={copilotIsSending}
                  onRetryLoad={retryCopilotChatHistory}
                  isRetryingLoad={isRetryingCopilotChatHistory}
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
              <Toolbar
                ref={toolbarRef}
                isActive={activeTab === 'toolbar'}
                canAddBlocks={canEditWorkflow}
                addPausedReason={userPermissions.editPausedReason}
              />
            </div>
          </div>
        </div>

        <PanelWidthResizer />
      </aside>

      {/* Floating Variables Modal */}
      <Variables canEdit={canEditWorkflow} pausedReason={userPermissions.editPausedReason} />
    </>
  )
})
