'use client'

import type React from 'react'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Chip, cn, Tooltip, toast } from '@sim/emcn'
import { Paperclip, Plus, Slash } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useParams } from 'next/navigation'
import { getMothershipAttachmentPreviewUrl } from '@/lib/mothership/chat/attachment-preview'
import { UNAVAILABLE_CONTEXT_NOTICE } from '@/lib/mothership/chat/context'
import { MOTHERSHIP_ADD_CONTEXT_EVENT } from '@/lib/mothership/events'
import { SIM_RESOURCE_DRAG_TYPE, SIM_RESOURCES_DRAG_TYPE } from '@/lib/mothership/resource-types'
import { MOTHERSHIP_ACCEPT_ATTRIBUTE } from '@/lib/uploads/utils/validation'
import { inter } from '@/app/_styles/fonts/inter/inter'
import { useChatSurface } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import {
  AnimatedPlaceholderEffect,
  AttachedFilesList,
  DropOverlay,
  MicButton,
  MicrophonePermissionHelp,
  PromptEditor,
  SendButton,
  usePromptEditor,
} from '@/app/workspace/[workspaceId]/home/components/user-input/components'
import { InputToolbar } from '@/app/workspace/[workspaceId]/home/components/user-input/components/input-toolbar'
import type { ModelSelectorOptions } from '@/app/workspace/[workspaceId]/home/components/user-input/components/model-selector'
import { usePromptHistory } from '@/app/workspace/[workspaceId]/home/components/user-input/hooks/use-prompt-history'
import { handleMothershipAddContextEvent } from '@/app/workspace/[workspaceId]/home/components/user-input/mothership-context-event'
import { useChatPlanRequired } from '@/app/workspace/[workspaceId]/home/hooks/use-chat-plan-required'
import type {
  ChatMessage,
  FileAttachmentForApi,
  MothershipResource,
  QueuedMessage,
} from '@/app/workspace/[workspaceId]/home/types'
import { useFileAttachments } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/copilot/components/user-input/hooks'
import type { AttachedFile } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/copilot/components/user-input/hooks/use-file-attachments'
import { mentionifyIntegrations } from '@/blocks/integration-matcher'
import { useChatInputFocus } from '@/hooks/use-chat-input-focus'
import { useComposerSubmission } from '@/hooks/use-composer-submission'
import { useHydrated } from '@/hooks/use-hydrated'
import { isMobileViewport } from '@/hooks/use-is-mobile'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { useVoiceInput } from '@/hooks/use-voice-input'
import { useChatPlanModalStore } from '@/stores/modals/chat-plan/store'
import { type DraftPayload, useMothershipDraftsStore } from '@/stores/mothership-drafts/store'
import type { ChatContext, ChatQuoteContext } from '@/stores/panel'

export type { FileAttachmentForApi } from '@/app/workspace/[workspaceId]/home/types'

const logger = createLogger('UserInput')

interface UserInputProps {
  fileDropTarget?: React.RefObject<HTMLElement | null>
  attachments?: React.ReactNode
  resourceActions?: React.ReactNode
  toolbarActions?: React.ReactNode
  modelSelectorOptions?: ModelSelectorOptions
  requestMode?: 'agent' | 'plan'
  onPlanChange?: () => void
  defaultValue?: string
  draftScopeKey?: string
  /** Returning false synchronously preserves the draft when a surface rejects submission. */
  onSubmit: (
    text: string,
    fileAttachments?: FileAttachmentForApi[],
    contexts?: ChatContext[]
  ) => unknown
  isSending: boolean
  onStopGeneration: () => void
  isInitialView?: boolean
  onSendQueuedHead?: () => void
  onEditQueuedTail?: () => boolean
  getMessages?: () => readonly ChatMessage[]
}

export interface UserInputHandle {
  loadQueuedMessage: (msg: QueuedMessage) => void
  /** Populates the textarea with a CURATED prompt (suggested action, template,
   * etc. — never free-form user prose), running it through `mentionifyIntegrations`
   * (bare `Slack` → `@Slack`) and then auto-mention chipification so integration
   * names chip with brand icons. Focuses the input and places the caret at the
   * end. Does NOT submit. Safe to call with the same text twice in a row. */
  populatePrompt: (text: string) => void
  /** Attaches an excerpt of an earlier chat message for the next message to reply to,
   * then focuses the input. Attaching the same excerpt again is a no-op. */
  attachQuote: (quote: ChatQuoteContext) => void
  /** Focuses the input with the caret after any draft already typed. */
  focus: () => void
}

function isChatQuote(context: ChatContext): context is ChatQuoteContext {
  return context.kind === 'chat_quote'
}

/**
 * The chat input: the {@link PromptEditor} editing core wrapped with the
 * chat-specific chrome — file attachments (browse, drag-drop, paste), voice
 * input, draft persistence, queued-message recall, and the send/stop button.
 */
const UserInputImpl = forwardRef<UserInputHandle, UserInputProps>(function UserInput(
  {
    fileDropTarget,
    attachments,
    resourceActions,
    toolbarActions,
    modelSelectorOptions,
    requestMode = 'agent',
    onPlanChange,
    defaultValue = '',
    draftScopeKey,
    onSubmit,
    isSending,
    onStopGeneration,
    isInitialView = true,
    onSendQueuedHead,
    onEditQueuedTail,
    getMessages,
  },
  ref
) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const { navigateToSettings } = useSettingsNavigation()
  const { userId, onContextAdd, onContextRemove } = useChatSurface()
  // Server HTML cannot see the stored draft; hydration renders without it and the mount restore applies it.
  const canReadStoredDraft = useHydrated()
  const [initialValue] = useState(() => {
    if (defaultValue) return defaultValue
    if (!canReadStoredDraft || !draftScopeKey) return ''
    const text = useMothershipDraftsStore.getState().drafts[draftScopeKey]?.text
    return typeof text === 'string' ? text : ''
  })

  const prevDefaultValueRef = useRef(defaultValue)

  const { pending: preparingSubmission, accept: acceptSubmission } = useComposerSubmission({
    scope: draftScopeKey,
    mode: requestMode,
  })
  const files = useFileAttachments({
    fileDropTarget,
    userId,
    workspaceId,
    disabled: preparingSubmission,
  })
  const hasFiles = files.attachedFiles.some((f) => !f.uploading && f.key)
  const hasUploadingFiles = files.attachedFiles.some((f) => f.uploading)

  const filesRef = useRef(files)
  filesRef.current = files

  const handlePasteFiles = useCallback((pasted: FileList) => {
    filesRef.current.processFiles(pasted)
  }, [])

  const editor = usePromptEditor({
    workspaceId,
    initialValue,
    onContextAdd,
    onPasteFiles: handlePasteFiles,
  })
  const history = usePromptHistory({
    editor,
    attachedFiles: files.attachedFiles,
    restoreAttachedFiles: files.restoreAttachedFiles,
    getMessages,
  })
  const editorRef = useRef(editor)
  editorRef.current = editor
  const textareaRef = editor.textareaRef
  useChatInputFocus({ textareaRef })

  /**
   * Attaches context chips pushed from elsewhere in the app (browser/terminal
   * selection actions, the highlight-to-chat action in the file/table
   * viewers). `preventDefault` claims the event so the producer knows a live
   * input consumed it and skips its persist-and-navigate fallback.
   */
  useEffect(() => {
    const handleAddContext = (event: Event) => {
      handleMothershipAddContextEvent(event, editorRef.current)
    }

    window.addEventListener(MOTHERSHIP_ADD_CONTEXT_EVENT, handleAddContext)
    return () => window.removeEventListener(MOTHERSHIP_ADD_CONTEXT_EVENT, handleAddContext)
  }, [])

  const draftScopeKeyRef = useRef(draftScopeKey)
  draftScopeKeyRef.current = draftScopeKey

  const hasRestoredDraftRef = useRef(false)
  useEffect(() => {
    if (hasRestoredDraftRef.current || !draftScopeKey) return
    hasRestoredDraftRef.current = true
    let restoredContexts: ChatContext[] | null = null
    let restoredFiles: AttachedFile[] | null = null
    let caretText: string | null = null
    try {
      const draft = useMothershipDraftsStore.getState().drafts[draftScopeKey]
      if (!draft) return
      if (draft.contexts?.length) {
        restoredContexts = draft.contexts
      }
      if (draft.fileAttachments?.length) {
        restoredFiles = draft.fileAttachments.map((a) => ({
          id: a.id,
          name: a.filename,
          size: a.size,
          type: a.media_type,
          path: a.path ?? '',
          key: a.key,
          uploading: false,
          previewUrl: getMothershipAttachmentPreviewUrl(a),
        }))
      }
      if (typeof draft.text === 'string' && draft.text.length > 0) {
        caretText = draft.text
      }
    } catch (err) {
      logger.error('Failed to read draft, clearing', { err })
      useMothershipDraftsStore.getState().clearDraft(draftScopeKey)
      return
    }
    if (restoredContexts) editor.setContexts(restoredContexts)
    if (restoredFiles) files.restoreAttachedFiles(restoredFiles)
    // Text typed before hydration wins over the saved draft, caret included.
    const typedBeforeHydration = initialValue === '' && editor.getValue() !== ''
    if (caretText !== null && !typedBeforeHydration) {
      if (initialValue === '') editor.setValue(caretText, { seed: true })
      const textarea = textareaRef.current
      if (textarea) {
        if (!isMobileViewport()) textarea.focus()
        textarea.setSelectionRange(caretText.length, caretText.length)
      }
    }
  }, []) // intentional mount-only restore

  const isFirstSaveRef = useRef(true)
  const draftSaveTimerRef = useRef<number | null>(null)
  const pendingDraftRef = useRef<{ key: string; payload: DraftPayload } | null>(null)
  const persistedDraftScopeRef = useRef(draftScopeKey)
  useEffect(() => {
    const previousKey = persistedDraftScopeRef.current
    if (previousKey !== draftScopeKey) {
      if (draftSaveTimerRef.current !== null) {
        window.clearTimeout(draftSaveTimerRef.current)
        draftSaveTimerRef.current = null
      }
      if (previousKey && draftScopeKey)
        useMothershipDraftsStore.getState().migrateDraft(previousKey, draftScopeKey)
      pendingDraftRef.current = null
      persistedDraftScopeRef.current = draftScopeKey
    }
    if (isFirstSaveRef.current) {
      isFirstSaveRef.current = false
      return
    }
    if (!draftScopeKeyRef.current) return
    const fileAttachments = files.attachedFiles
      .filter((f) => !f.uploading && f.key)
      .map((f) => ({
        id: f.id,
        key: f.key!,
        filename: f.name,
        media_type: f.type,
        size: f.size,
        ...(f.path ? { path: f.path } : {}),
      }))
    pendingDraftRef.current = {
      key: draftScopeKeyRef.current,
      payload: {
        text: editor.value,
        fileAttachments: fileAttachments.length > 0 ? fileAttachments : undefined,
        contexts: editor.contexts.length > 0 ? editor.contexts : undefined,
      },
    }
    if (draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current)
    draftSaveTimerRef.current = window.setTimeout(() => {
      const pending = pendingDraftRef.current
      if (pending) useMothershipDraftsStore.getState().setDraft(pending.key, pending.payload)
      pendingDraftRef.current = null
      draftSaveTimerRef.current = null
    }, 200)
  }, [draftScopeKey, editor.value, files.attachedFiles, editor.contexts])

  useEffect(
    () => () => {
      if (draftSaveTimerRef.current !== null) window.clearTimeout(draftSaveTimerRef.current)
      const pending = pendingDraftRef.current
      if (pending) useMothershipDraftsStore.getState().setDraft(pending.key, pending.payload)
    },
    []
  )

  const onContextRemoveRef = useRef(onContextRemove)
  onContextRemoveRef.current = onContextRemove

  const prevSelectedContextsRef = useRef<ChatContext[]>([])
  useEffect(() => {
    const prev = prevSelectedContextsRef.current
    const curr = editor.contexts
    const contextId = (ctx: ChatContext): string => {
      switch (ctx.kind) {
        case 'browser_page':
          return `browser_page:${ctx.snapshot.id}`
        case 'workflow':
        case 'current_workflow':
          return `${ctx.kind}:${ctx.workflowId}`
        case 'knowledge':
          return `knowledge:${ctx.knowledgeId ?? ''}`
        case 'table':
          return `table:${ctx.tableId}`
        case 'dashboard':
          return `dashboard:${ctx.dashboardId}`
        case 'file':
          return `file:${ctx.fileId}`
        case 'folder':
          return `folder:${ctx.folderId}`
        case 'past_chat':
          return `past_chat:${ctx.chatId}`
        default:
          return `${ctx.kind}:${ctx.label}`
      }
    }
    const removed = prev.filter((p) => !curr.some((c) => contextId(c) === contextId(p)))
    if (removed.length > 0) removed.forEach((ctx) => onContextRemoveRef.current?.(ctx, curr))
    prevSelectedContextsRef.current = curr
  }, [editor.contexts])

  const hasAdditionalAttachments = Boolean(attachments)
  const chatPlanRequired = useChatPlanRequired()
  const canSubmit =
    (editor.value.trim().length > 0 || hasFiles || hasAdditionalAttachments) &&
    !isSending &&
    !hasUploadingFiles

  /**
   * Sync the editor when the `defaultValue` prop changes post-mount — e.g.
   * the user clicks a different template while UserInput is already mounted.
   * `setValue` chipifies integration `@`-mentions consistently with the
   * paste / draft restore flows.
   *
   * Deliberately does NOT run `mentionifyIntegrations` here: `defaultValue` is
   * seeded from `LandingPromptStorage`, whose producers include the free-form
   * landing prompt panel as well as curated CTAs. Curated producers opt their
   * bare names in at the store seam (`storeCuratedPrompt`), so prose seeded here
   * is never bare-chipped (the scunthorpe constraint).
   * An empty seed must not erase a queued message loaded for editing.
   */
  useEffect(() => {
    if (defaultValue === prevDefaultValueRef.current) return
    prevDefaultValueRef.current = defaultValue
    if (defaultValue) editorRef.current.setValue(defaultValue)
  }, [defaultValue])

  function handleUsageLimitExceeded(message?: string, isMemberLimit?: boolean) {
    // A per-member cap can only be raised by an org admin, so don't offer Upgrade
    // (the member can't act on it) — the message already tells them to ask an admin.
    toast.error(
      message || 'You are out of credits.',
      isMemberLimit
        ? undefined
        : {
            action: {
              label: 'Upgrade',
              onClick: () => navigateToSettings({ section: 'billing' }),
            },
          }
    )
  }

  const {
    audioLevels,
    isListening,
    isSupported: isSttSupported,
    toggleListening,
    resetTranscript,
    permissionHelpOpen,
    setPermissionHelpOpen,
  } = useVoiceInput({
    workspaceId,
    getValue: () => editorRef.current.getValue(),
    onChange: (value) => editorRef.current.setValue(value),
    onUsageLimitExceeded: handleUsageLimitExceeded,
  })

  const onSendQueuedHeadRef = useRef(onSendQueuedHead)
  onSendQueuedHeadRef.current = onSendQueuedHead
  const onEditQueuedTailRef = useRef(onEditQueuedTail)
  onEditQueuedTailRef.current = onEditQueuedTail
  const isSendingRef = useRef(isSending)
  isSendingRef.current = isSending
  const wasSendingRef = useRef(false)
  const composerOwnsFocusRef = useRef(false)

  useImperativeHandle(
    ref,
    () => ({
      loadQueuedMessage: (msg: QueuedMessage) => {
        const currentEditor = editorRef.current
        history.reset()
        const { hasUnavailableContexts } = currentEditor.restorePrompt(msg.content, msg.contexts)
        if (hasUnavailableContexts) toast.info(UNAVAILABLE_CONTEXT_NOTICE)
        const restored: AttachedFile[] = (msg.fileAttachments ?? []).map((a) => ({
          id: a.id,
          name: a.filename,
          size: a.size,
          type: a.media_type,
          path: a.path ?? '',
          key: a.key,
          uploading: false,
          previewUrl: getMothershipAttachmentPreviewUrl(a),
        }))
        filesRef.current.restoreAttachedFiles(restored)
        currentEditor.focusAtEnd()
      },
      populatePrompt: (text: string) => {
        // `text` is a curated prompt, so opt its bare integration names into
        // `@`-mention form before chipification (the auto-mention pipeline only
        // chips already-`@`-prefixed names). Curated prompts arriving via the
        // `defaultValue` seed are mentionified at their producer instead, since
        // that path is also reused for free-form landing prose.
        editorRef.current.setValue(mentionifyIntegrations(text))
        editorRef.current.focusAtEnd()
      },
      attachQuote: (quote: ChatQuoteContext) => editorRef.current.attachQuote(quote),
      focus: () => editorRef.current.focusAtEnd(),
    }),
    []
  )

  const handleFileSelectStable = useCallback(() => {
    filesRef.current.handleFileSelect()
  }, [])

  const handleFileClick = useCallback((file: AttachedFile) => {
    filesRef.current.handleFileClick(file)
  }, [])

  const handleRemoveFile = useCallback((id: string) => {
    filesRef.current.removeFile(id)
  }, [])

  const quotes = useMemo(() => editor.contexts.filter(isChatQuote), [editor.contexts])
  const handleRemoveQuote = useCallback((quote: ChatQuoteContext) => {
    editorRef.current.removeContext(quote)
  }, [])

  const handleContainerDragOver = useCallback((e: React.DragEvent) => {
    if (
      e.dataTransfer.types.includes(SIM_RESOURCE_DRAG_TYPE) ||
      e.dataTransfer.types.includes(SIM_RESOURCES_DRAG_TYPE)
    ) {
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
      return
    }
    filesRef.current.handleDragOver(e)
  }, [])

  const handleContainerDrop = useCallback(
    (e: React.DragEvent) => {
      const resourcesJson = e.dataTransfer.getData(SIM_RESOURCES_DRAG_TYPE)
      if (resourcesJson) {
        e.preventDefault()
        e.stopPropagation()
        try {
          const resources = JSON.parse(resourcesJson) as MothershipResource[]
          editorRef.current.insertResources(resources)
        } catch {}
        textareaRef.current?.focus()
        return
      }
      const resourceJson = e.dataTransfer.getData(SIM_RESOURCE_DRAG_TYPE)
      if (resourceJson) {
        e.preventDefault()
        e.stopPropagation()
        try {
          const resource = JSON.parse(resourceJson) as MothershipResource
          editorRef.current.insertResources([resource])
        } catch {}
        textareaRef.current?.focus()
        return
      }
      filesRef.current.handleDrop(e)
      requestAnimationFrame(() => textareaRef.current?.focus())
    },
    [textareaRef]
  )

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    const isResourceDrag =
      e.dataTransfer.types.includes(SIM_RESOURCE_DRAG_TYPE) ||
      e.dataTransfer.types.includes(SIM_RESOURCES_DRAG_TYPE)
    if (!isResourceDrag) filesRef.current.handleDragEnter(e)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    const isResourceDrag =
      e.dataTransfer.types.includes(SIM_RESOURCE_DRAG_TYPE) ||
      e.dataTransfer.types.includes(SIM_RESOURCES_DRAG_TYPE)
    if (!isResourceDrag) filesRef.current.handleDragLeave(e)
  }, [])

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    filesRef.current.handleFileChange(e)
  }, [])

  useEffect(() => {
    if (
      wasSendingRef.current &&
      !isSending &&
      composerOwnsFocusRef.current &&
      document.hasFocus()
    ) {
      textareaRef.current?.focus()
    }
    wasSendingRef.current = isSending
  }, [isSending, textareaRef])

  /**
   * Portaled dialogs and menus still bubble clicks through the React tree;
   * they must keep focus rather than returning it to the composer.
   */
  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, [role="dialog"], [role="menu"]')) return
    textareaRef.current?.focus()
  }

  /** Empties the text, chips, attachments, transcript, and the saved draft in one step. */
  const clearComposer = useCallback(() => {
    history.reset()
    editorRef.current.clear()
    if (draftSaveTimerRef.current !== null) {
      window.clearTimeout(draftSaveTimerRef.current)
      draftSaveTimerRef.current = null
    }
    pendingDraftRef.current = null
    if (draftScopeKeyRef.current) {
      useMothershipDraftsStore.getState().clearDraft(draftScopeKeyRef.current)
    }
    /** The chips are gone with the text, and clearing is not a removal to report. */
    prevSelectedContextsRef.current = []
    resetTranscript()
    filesRef.current.clearAttachedFiles()
    filesRef.current = { ...filesRef.current, attachedFiles: [] }
  }, [resetTranscript, history.reset])

  const handleSubmit = useCallback(() => {
    if (chatPlanRequired) {
      useChatPlanModalStore.getState().open(workspaceId)
      return
    }
    const currentFiles = filesRef.current
    const currentEditor = editorRef.current

    const fileAttachmentsForApi: FileAttachmentForApi[] = currentFiles.attachedFiles
      .filter((f) => !f.uploading && f.key)
      .map((f) => ({
        id: f.id,
        key: f.key!,
        filename: f.name,
        media_type: f.type,
        size: f.size,
        ...(f.path ? { path: f.path } : {}),
      }))

    // getPlainValue restores skill chips' EM SPACE sentinel to a literal '/'
    // so the message reads as clean `/skill-name` (skills travel via contexts
    // regardless). Only the submitted copy is converted; the live input is not.
    const activeContexts = currentEditor.getActiveContexts()
    const raw = currentEditor.getValue()
    acceptSubmission(
      () =>
        onSubmit(
          currentEditor.getPlainValue(),
          fileAttachmentsForApi.length > 0 ? fileAttachmentsForApi : undefined,
          activeContexts.length > 0 ? activeContexts : undefined
        ),
      clearComposer,
      () =>
        editorRef.current.getValue() === raw &&
        filesRef.current.attachedFiles === currentFiles.attachedFiles,
      currentEditor.textareaRef.current
    )
  }, [chatPlanRequired, workspaceId, onSubmit, clearComposer, acceptSubmission])

  /**
   * Enter policy for the editor: mirror canSubmit's uploading guard (Enter
   * reads refs, not rendered state), queue the head message when Enter lands
   * on an empty input mid-stream, and otherwise submit.
   */
  const handleEnterSubmit = useCallback(() => {
    if (filesRef.current.attachedFiles.some((f) => f.uploading)) return
    const hasSubmitPayload =
      editorRef.current.getValue().trim().length > 0 ||
      hasAdditionalAttachments ||
      filesRef.current.attachedFiles.some((file) => !file.uploading && file.key)
    if (!hasSubmitPayload) {
      if (isSendingRef.current) {
        onSendQueuedHeadRef.current?.()
      }
      return
    }
    handleSubmit()
  }, [handleSubmit, hasAdditionalAttachments])

  /**
   * ArrowUp-on-empty policy: recall the queued tail message for editing. Only
   * claims the key when there are no attachments or quotes and a queue handler exists.
   */
  const handleArrowUpOnEmpty = useCallback((): boolean => {
    if (
      hasAdditionalAttachments ||
      filesRef.current.attachedFiles.length > 0 ||
      editorRef.current.contexts.some(isChatQuote)
    )
      return false
    const onEditQueuedTail = onEditQueuedTailRef.current
    if (!onEditQueuedTail) return false
    return onEditQueuedTail()
  }, [hasAdditionalAttachments])

  const handlePlusClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    editorRef.current.openResourceMenu({ left: rect.left, top: rect.top })
  }, [])

  const handleSlashTriggerClick = useCallback(() => {
    editorRef.current.insertSlashTrigger()
  }, [])

  return (
    <div
      onClick={handleContainerClick}
      onFocusCapture={() => {
        composerOwnsFocusRef.current = true
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          composerOwnsFocusRef.current = false
        }
      }}
      className={cn(
        'relative z-10 mx-auto w-full max-w-chat cursor-text rounded-2xl border border-[var(--border-1)] bg-[var(--white)] px-2.5 py-2 dark:bg-[var(--surface-4)]',
        inter.className,
        isInitialView && 'shadow-ambient'
      )}
      aria-busy={preparingSubmission || undefined}
      inert={preparingSubmission}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleContainerDragOver}
      onDrop={handleContainerDrop}
    >
      <AnimatedPlaceholderEffect textareaRef={textareaRef} isInitialView={isInitialView} />

      <AttachedFilesList
        attachedFiles={files.attachedFiles}
        additionalAttachments={attachments}
        onFileClick={handleFileClick}
        onRemoveFile={handleRemoveFile}
        quotes={quotes}
        onRemoveQuote={handleRemoveQuote}
      />

      <PromptEditor
        editor={editor}
        resourceActions={resourceActions}
        aria-label='Message'
        placeholder='Ask Sim to '
        onSubmit={handleEnterSubmit}
        onArrowUpOnEmpty={handleArrowUpOnEmpty}
        onNavigateHistory={hasAdditionalAttachments ? undefined : history.navigate}
        className={cn(
          'max-h-[200px] max-md:max-h-[min(200px,calc(var(--mobile-viewport-height,100dvh)*0.25))]',
          isInitialView && 'min-h-[56px] max-md:min-h-0'
        )}
      />

      <InputToolbar
        plan={requestMode === 'plan'}
        leadingControls={
          <>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <Chip
                  shape='round'
                  leftIcon={Plus}
                  onClick={handlePlusClick}
                  aria-label='Add resources'
                />
              </Tooltip.Trigger>
              <Tooltip.Content side='top'>Add resources</Tooltip.Content>
            </Tooltip.Root>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <Chip
                  shape='round'
                  leftIcon={Paperclip}
                  onClick={handleFileSelectStable}
                  aria-label='Attach file'
                />
              </Tooltip.Trigger>
              <Tooltip.Content side='top'>Attach file</Tooltip.Content>
            </Tooltip.Root>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <Chip
                  shape='round'
                  leftIcon={Slash}
                  onClick={handleSlashTriggerClick}
                  aria-label='Skills'
                />
              </Tooltip.Trigger>
              <Tooltip.Content side='top'>Skills</Tooltip.Content>
            </Tooltip.Root>
            {toolbarActions}
            {onPlanChange && (
              <Chip
                shape='round'
                active={requestMode === 'plan'}
                aria-pressed={requestMode === 'plan'}
                onClick={onPlanChange}
              >
                Plan
              </Chip>
            )}
          </>
        }
        modelSelectorOptions={modelSelectorOptions}
        voiceControl={
          isSttSupported && (
            <MicButton
              audioLevels={audioLevels}
              isListening={isListening}
              onToggle={toggleListening}
            />
          )
        }
        submitControl={
          <SendButton
            isSending={isSending}
            canSubmit={canSubmit}
            onSubmit={handleSubmit}
            onStopGeneration={onStopGeneration}
          />
        }
      />

      <input
        ref={files.fileInputRef}
        type='file'
        onChange={handleFileChange}
        className='hidden'
        accept={MOTHERSHIP_ACCEPT_ATTRIBUTE}
        multiple
      />

      {files.isDragging && <DropOverlay />}

      <MicrophonePermissionHelp open={permissionHelpOpen} onOpenChange={setPermissionHelpOpen} />
    </div>
  )
})

/**
 * Memoized so streaming ticks in the parent transcript — which re-render
 * {@link MothershipChat} on every chunk — do not re-render the entire input
 * toolbar. Relies on callers passing stable callbacks (see `MothershipChat`).
 */
export const UserInput = memo(UserInputImpl)
