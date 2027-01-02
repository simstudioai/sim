'use client'

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import {
  ChipConfirmModal,
  chipContentLabelClass,
  ChipDropdown,
  type ChipDropdownOption,
  cn,
  OverflowText,
  toast,
} from '@sim/emcn'
import { ChevronDown, ChevronUp, FileText, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatCount } from '@sim/utils/formatting'
import { truncate } from '@sim/utils/string'
import dynamic from 'next/dynamic'
import { QueryLoadError, ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import { type SettingsAction, SettingsActionChip } from '@/components/settings/settings-header'
import { LoadingStatus } from '@/components/ui'
import { UnsavedChangesModal } from '@/components/unsaved-changes-modal/unsaved-changes-modal'
import { toastError } from '@/lib/api/client/error-toast'
import {
  getUserFacingErrorMessage,
  isBlockingQueryError,
  readableData,
} from '@/lib/api/client/errors'
import { countLabel } from '@/lib/core/utils/count-label'
import { matchesShortcut } from '@/lib/core/utils/keyboard'
import { formatShortcut } from '@/lib/core/utils/platform'
import { getDocumentIndexingStatus } from '@/lib/knowledge/documents/types'
import type { ChunkData } from '@/lib/knowledge/types'
import { workspaceResourcePath } from '@/lib/resources'
import { useScopedQueryStates } from '@/lib/url-state/panel-url-state'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'
import {
  folderBreadcrumbItems,
  FOLDERED_RESOURCE_HEADERS,
  folderedResourceListHref,
  useFolderAncestors,
} from '@/app/workspace/[workspaceId]/components/folders'
import {
  type BreadcrumbItem,
  PENDING_CRUMB_LABEL,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import type {
  FilterTag,
  SearchConfig,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import {
  ResourceFilterPanel,
  ResourceFilterSection,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import type {
  PaginationConfig,
  ResourceRow,
  SelectableConfig,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { resourceListState } from '@/app/workspace/[workspaceId]/components/resource/resource-list-state'
import {
  openInNewTab,
  useResourceLeaveGuard,
  useResourceLocationLabel,
  useResourceRouter,
} from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { deleteTitle } from '@/app/workspace/[workspaceId]/components/resource/selection-label'
import { useResourceRowSelection } from '@/app/workspace/[workspaceId]/components/resource/use-resource-row-selection'
import {
  copyWithToast,
  deleteAction,
  renameAction,
  tagsAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
import { SearchHighlight } from '@/app/workspace/[workspaceId]/components/search-highlight/search-highlight'
import {
  CHUNK_COLUMNS,
  CHUNKS_SEARCH_PLACEHOLDER,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/chunk-columns'
import {
  ChunkContextMenu,
  DeleteChunkModal,
  DocumentTagsModal,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/components'
import {
  documentChunkSortParams,
  documentParsers,
  documentUrlKeys,
  type EnabledFilter,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/search-params'
import { KnowledgeSelectionActions } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/selection-actions'
import { EnabledStatusText } from '@/app/workspace/[workspaceId]/knowledge/components/enabled-status-text'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { useDocument, useDocumentChunks, useKnowledgeBase } from '@/hooks/kb/use-knowledge'
import {
  useBulkChunkOperation,
  useDeleteDocument,
  useDocumentChunkSearchQuery,
  useUpdateChunk,
  useUpdateDocument,
} from '@/hooks/queries/kb/knowledge'
import { useBeforeUnloadWhile } from '@/hooks/use-before-unload-while'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'

const logger = createLogger('Document')

/**
 * The editor counts tokens exactly with `js-tiktoken`, whose BPE rank tables are ~2.5 MB gzip,
 * so it loads only when a chunk is opened or created. Hovering a chunk row or the New chunk
 * action starts the download first.
 */
const loadChunkEditor = () =>
  import('@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/components/chunk-editor/chunk-editor')
const ChunkEditor = dynamic(() => loadChunkEditor().then((m) => m.ChunkEditor), {
  loading: () => null,
})
const prefetchChunkEditor = () => {
  loadChunkEditor().catch(() => {})
}

/**
 * Debounce window for chunk-search URL writes and the query feed; the input
 * itself stays instant. Intentionally shorter than the shared
 * `SEARCH_DEBOUNCE_MS` (300) to match the chunk search's snappier feel.
 */
const CHUNK_SEARCH_DEBOUNCE_MS = 200 as const

const NO_CHANGES_REASON = 'No changes to save'

const ENABLED_FILTER_OPTIONS: ChipDropdownOption<EnabledFilter>[] = [
  { value: 'all', label: 'All' },
  { value: 'enabled', label: 'Enabled' },
  { value: 'disabled', label: 'Disabled' },
]

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

interface DocumentProps {
  workspaceId: string
  knowledgeBaseId: string
  documentId: string
  knowledgeBaseName?: string
  documentName?: string
  /**
   * Shown in the chat's resource panel, whose tab already names the knowledge base and leads back
   * to it: the page trail narrows to the document, and its rename, tags and delete stay on the page.
   */
  embedded?: boolean
}

function truncateContent(content: string, maxLength = 150, searchQuery = ''): string {
  if (content.length <= maxLength) return content

  if (searchQuery.trim()) {
    const searchTerms = searchQuery
      .trim()
      .split(/\s+/)
      .filter((term) => term.length > 0)
      .map((term) => term.toLowerCase())

    for (const term of searchTerms) {
      const matchIndex = content.toLowerCase().indexOf(term)
      if (matchIndex !== -1) {
        const contextBefore = 30
        const start = Math.max(0, matchIndex - contextBefore)
        const end = Math.min(content.length, start + maxLength)

        let result = content.substring(start, end)
        if (start > 0) result = `…${result}`
        if (end < content.length) result = `${result}…`
        return result
      }
    }
  }

  return truncate(content, maxLength)
}

/** Stable identity for the error branch's empty row set. */
const EMPTY_CHUNK_ROWS: ResourceRow[] = []

export function Document({
  workspaceId,
  knowledgeBaseId,
  documentId,
  knowledgeBaseName,
  documentName,
  embedded,
}: DocumentProps) {
  const router = useResourceRouter()
  const [
    {
      page: currentPageFromURL,
      chunk: chunkFromURL,
      search: searchQuery,
      enabled: enabledFilterParam,
    },
    setDocumentParams,
  ] = useScopedQueryStates(documentParsers, documentUrlKeys)
  const userPermissions = useUserPermissionsContext()

  const {
    knowledgeBase,
    error: knowledgeBaseError,
    isFetching: isFetchingKnowledgeBase,
    refresh: refreshKnowledgeBase,
  } = useKnowledgeBase(knowledgeBaseId)
  const documentQuery = useDocument(knowledgeBaseId, documentId)
  const {
    document: documentData,
    error: documentError,
    isNotFound: isDocumentNotFound,
  } = documentQuery

  /** The base's folder trail, so this route's header matches the base's and the list's. */
  const { ancestors: folderChain, foldersSettled } = useFolderAncestors({
    resourceType: 'knowledge_base',
    workspaceId,
    folderId: knowledgeBase?.folderId,
  })

  const [showTagsModal, setShowTagsModal] = useState(false)

  /**
   * The input is controlled directly by the instant nuqs value; only the URL
   * write is debounced. The chunk search query below reads a debounced value so
   * it doesn't refetch on every keystroke. Changing the search resets `page` in
   * the same write — a search started from a later page must land on the first
   * page of matches, and a shared search link must open there too.
   */
  const handleSearchChange = useDebouncedSearchSetter(
    (value, options) => void setDocumentParams({ search: value, page: null }, options),
    { debounceMs: CHUNK_SEARCH_DEBOUNCE_MS }
  )
  /** Raw URL value drives the input; the chunk search query always sees it trimmed. */
  const debouncedSearchQuery = useSearchFilterValue(searchQuery, CHUNK_SEARCH_DEBOUNCE_MS).trim()
  const {
    activeSort,
    onSort: onSortColumn,
    onClear: onClearSort,
  } = useUrlSort(documentChunkSortParams, documentUrlKeys)

  const {
    chunks: initialChunks,
    currentPage: initialPage,
    totalPages: initialTotalPages,
    error: initialError,
    isBlocked: isChunksBlocked,
    isLoading: isLoadingChunks,
    isPlaceholderData: isPlaceholderChunks,
    isFetching: isFetchingChunks,
    refetch: refetchChunks,
    updateChunk: initialUpdateChunk,
  } = useDocumentChunks(
    knowledgeBaseId,
    documentId,
    currentPageFromURL,
    '',
    enabledFilterParam,
    activeSort?.column === 'tokens'
      ? 'tokenCount'
      : activeSort?.column === 'status'
        ? 'enabled'
        : activeSort?.column === 'index'
          ? 'chunkIndex'
          : undefined,
    activeSort?.direction
  )

  const chunkSearch = useDocumentChunkSearchQuery(
    {
      knowledgeBaseId,
      documentId,
      search: debouncedSearchQuery,
    },
    {
      enabled: Boolean(debouncedSearchQuery),
    }
  )
  const {
    error: searchQueryError,
    isPlaceholderData: isPlaceholderSearch,
    isFetching: isFetchingSearch,
    refetch: refetchSearch,
  } = chunkSearch
  const isSearchBlocked = isBlockingQueryError(chunkSearch)
  const searchData = readableData(chunkSearch)

  const searchResults = searchData ?? []

  /**
   * Inline editor state. The open chunk is sourced directly from the URL `chunk`
   * param (single source of truth) so back/forward, deep links, and external
   * navigation drive the editor; opening/closing a chunk writes the param.
   */
  const selectedChunkId = chunkFromURL
  /** Opening a chunk is a destination (back closes it); clearing replaces. */
  const setSelectedChunkId = useCallback(
    (chunkId: string | null) => {
      void setDocumentParams({ chunk: chunkId }, chunkId !== null ? { history: 'push' } : undefined)
    },
    [setDocumentParams]
  )
  const [isCreatingNewChunk, setIsCreatingNewChunk] = useState(false)
  const [isDirty, setIsDirty] = useState(false)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [showUnsavedChangesAlert, setShowUnsavedChangesAlert] = useState(false)
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null)
  const saveRef = useRef<(() => Promise<void>) | null>(null)
  const saveStatusRef = useRef<SaveStatus>('idle')
  saveStatusRef.current = saveStatus

  const isSearching = debouncedSearchQuery.length > 0
  /** A search that matched nothing still shows its (empty) result, never the unfiltered list. */
  const showingSearch = isSearching && searchQuery.trim().length > 0 && searchData !== undefined
  const SEARCH_PAGE_SIZE = 50
  const maxSearchPages = Math.ceil(searchResults.length / SEARCH_PAGE_SIZE)
  const searchCurrentPage =
    showingSearch && maxSearchPages > 0
      ? Math.max(1, Math.min(currentPageFromURL, maxSearchPages))
      : 1
  const searchTotalPages = Math.max(1, maxSearchPages)

  /**
   * Stable chunk list for the current view. Memoized so the many downstream
   * `useMemo`/`useCallback` hooks that depend on it don't recompute every render
   * (search pagination `.slice()` otherwise yields a fresh array each time).
   */
  const displayChunks = useMemo<ChunkData[]>(() => {
    if (showingSearch) {
      const start = (searchCurrentPage - 1) * SEARCH_PAGE_SIZE
      return searchResults.slice(start, start + SEARCH_PAGE_SIZE)
    }
    return initialChunks ?? []
  }, [showingSearch, searchResults, searchCurrentPage, initialChunks])

  const currentPage = showingSearch ? searchCurrentPage : initialPage
  const totalPages = showingSearch ? searchTotalPages : initialTotalPages

  // Keep refs to displayChunks and totalPages so polling callbacks can read fresh data
  const displayChunksRef = useRef(displayChunks)
  displayChunksRef.current = displayChunks
  const totalPagesRef = useRef(totalPages)
  totalPagesRef.current = totalPages

  const goToPage = useCallback((page: number) => setDocumentParams({ page }), [setDocumentParams])

  const updateChunk = showingSearch
    ? (_id: string, _updates: Record<string, unknown>) => {}
    : initialUpdateChunk

  const [chunkToDelete, setChunkToDelete] = useState<ChunkData | null>(null)
  const [showDeleteDocumentDialog, setShowDeleteDocumentDialog] = useState(false)
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false)
  /** Kept after the confirm closes so its title holds through the exit; every open sets it. */
  const [chunksToDelete, setChunksToDelete] = useState<ChunkData[]>([])
  const [contextMenuChunkId, setContextMenuChunkId] = useState<string | null>(null)
  /**
   * The id, not the row: the chunk list polls while a document processes, and a menu that
   * captured the row on open would keep offering "Enable" for a chunk already enabled.
   */
  const contextMenuChunk = contextMenuChunkId
    ? (displayChunks.find((chunk) => chunk.id === contextMenuChunkId) ?? null)
    : null

  const { mutate: updateChunkMutation } = useUpdateChunk()
  const { mutateAsync: deleteDocument } = useDeleteDocument()
  const { mutateAsync: bulkChunkMutation, isPending: isBulkOperating } = useBulkChunkOperation()
  const { mutateAsync: updateDocumentMutation } = useUpdateDocument()

  const docRename = useInlineRename({
    onSave: (docId, filename) =>
      updateDocumentMutation({ knowledgeBaseId, documentId: docId, updates: { filename } }),
  })

  const {
    isOpen: isContextMenuOpen,
    position: contextMenuPosition,
    handleContextMenu: baseHandleContextMenu,
    closeMenu: closeContextMenu,
  } = useContextMenu()

  const isConnectorDocument = Boolean(documentData?.connectorId)
  const chunksReadOnly = !userPermissions.hasEditRole || isConnectorDocument
  const effectiveDocumentName = documentData?.filename || documentName || 'Document'
  useResourceLocationLabel(documentData?.filename)
  /**
   * Breadcrumb labels. Fall back to the canonical `PENDING_CRUMB_LABEL` placeholder while names
   * load (mirroring loading.tsx) instead of the generic "Knowledge Base" /
   * "Document" labels used elsewhere.
   */
  const knowledgeBaseCrumbLabel = knowledgeBase?.name || knowledgeBaseName || PENDING_CRUMB_LABEL
  const documentCrumbLabel = documentData?.filename || documentName || PENDING_CRUMB_LABEL
  const isCompleted = documentData?.processingStatus === 'completed'
  /** The chunk list's search, checkbox lane and actions lane, also kept while the document loads so nothing shifts when it arrives. */
  const showsChunkControls = isCompleted || !documentData
  /** A completed image with no chunks held nothing searchable, such as a logo or an icon. */
  const isImageWithNothingToIndex =
    isCompleted && documentData.mimeType.startsWith('image/') && documentData.chunkCount === 0

  /**
   * Kept separate from `documentError`: without the document there is no page to draw,
   * while a failed chunk read still has one to frame it.
   *
   * A document that is not `completed` is excluded, because the chunk read rejects for
   * those by design — `requireChunkReadable` throws `KnowledgeDocumentNotReadyError`
   * before it queries anything. That is the document's state, not a failure, and
   * `chunkRows` already renders a row saying which state it is in.
   */
  const chunkError = isCompleted ? (initialError ?? searchQueryError ?? null) : null
  const isChunkViewBlocked = isCompleted && (isChunksBlocked || isSearchBlocked)

  const isInEditorView = selectedChunkId !== null || isCreatingNewChunk

  /** No checkboxes for a reader or a synced document, whose chunks nobody here can change. */
  const canSelectChunks = showsChunkControls && userPermissions.hasEditRole && !isConnectorDocument
  const visibleChunkIds = useMemo(() => displayChunks.map((chunk) => chunk.id), [displayChunks])
  const {
    selectedRowIds: selectedChunks,
    selectable: chunkSelectable,
    replaceSelection,
    clearSelection,
  } = useResourceRowSelection({
    visibleRowIds: visibleChunkIds,
    isKeyboardBlocked: () =>
      !canSelectChunks || !documentData || isChunkViewBlocked || isInEditorView,
    onDeleteSelected: () => handleBulkDelete(),
  })

  const currentChunkIndex = selectedChunkId
    ? displayChunks.findIndex((chunk) => chunk.id === selectedChunkId)
    : -1
  const selectedChunk = currentChunkIndex >= 0 ? displayChunks[currentChunkIndex] : null
  const canNavigatePrev = currentChunkIndex > 0 || currentPage > 1
  const canNavigateNext = currentChunkIndex < displayChunks.length - 1 || currentPage < totalPages

  const closeEditor = useCallback(() => {
    setSelectedChunkId(null)
    setIsCreatingNewChunk(false)
    setIsDirty(false)
    setSaveStatus('idle')
  }, [setSelectedChunkId])

  const guardDirtyAction = useCallback(
    (action: () => void) => {
      if (isDirty) {
        setPendingAction(() => action)
        setShowUnsavedChangesAlert(true)
      } else {
        action()
      }
    },
    [isDirty]
  )

  const handleBackAttempt = useCallback(() => {
    guardDirtyAction(closeEditor)
  }, [guardDirtyAction, closeEditor])

  const handleSave = useCallback(async () => {
    if (!saveRef.current || !isDirty || saveStatusRef.current === 'saving') return
    if (isCreatingNewChunk) {
      setSaveStatus('saving')
      try {
        await saveRef.current()
        setSaveStatus('saved')
      } catch {
        setSaveStatus('error')
        setTimeout(() => setSaveStatus('idle'), 2000)
      }
    } else {
      await saveRef.current()
    }
  }, [isDirty, isCreatingNewChunk])

  const handleUnsavedChangesOpenChange = (open: boolean) => {
    if (!open) {
      setShowUnsavedChangesAlert(false)
      setPendingAction(null)
    }
  }

  const handleDiscardChanges = () => {
    setShowUnsavedChangesAlert(false)
    const action = pendingAction
    setPendingAction(null)
    if (action) {
      setIsDirty(false)
      action()
    } else {
      closeEditor()
    }
  }

  const handleSaveEvent = useEffectEvent(handleSave)

  useEffect(() => {
    if (!isInEditorView) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (matchesShortcut(e, 's')) {
        e.preventDefault()
        handleSaveEvent()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isInEditorView])

  useBeforeUnloadWhile(isDirty)

  const navigateToChunk = useCallback(
    async (direction: 'prev' | 'next') => {
      if (!selectedChunk) return

      if (direction === 'prev') {
        if (currentChunkIndex > 0) {
          setSelectedChunkId(displayChunks[currentChunkIndex - 1].id)
        } else if (currentPage > 1) {
          await goToPage(currentPage - 1)
          // Use ref to read fresh displayChunks after page change
          let retries = 0
          const checkAndSelect = () => {
            const chunks = displayChunksRef.current
            if (chunks.length > 0 && chunks !== displayChunks) {
              setSelectedChunkId(chunks[chunks.length - 1].id)
            } else if (retries < 50) {
              retries++
              setTimeout(checkAndSelect, 100)
            }
          }
          setTimeout(checkAndSelect, 0)
        }
      } else {
        if (currentChunkIndex < displayChunks.length - 1) {
          setSelectedChunkId(displayChunks[currentChunkIndex + 1].id)
        } else if (currentPage < totalPages) {
          await goToPage(currentPage + 1)
          let retries = 0
          const checkAndSelect = () => {
            const chunks = displayChunksRef.current
            if (chunks.length > 0 && chunks !== displayChunks) {
              setSelectedChunkId(chunks[0].id)
            } else if (retries < 50) {
              retries++
              setTimeout(checkAndSelect, 100)
            }
          }
          setTimeout(checkAndSelect, 0)
        }
      }
    },
    [
      selectedChunk,
      currentChunkIndex,
      displayChunks,
      currentPage,
      totalPages,
      goToPage,
      setSelectedChunkId,
    ]
  )

  const handleNavigateChunk = useCallback(
    (direction: 'prev' | 'next') => {
      guardDirtyAction(() => void navigateToChunk(direction))
    },
    [guardDirtyAction, navigateToChunk]
  )

  /**
   * Confirms before a crumb navigates away from an unsaved chunk — a route change unmounts the
   * editor, so the edit is gone with no way back.
   *
   * Gated on the editor being open rather than on `isDirty` alone: `UnsavedChangesModal` mounts
   * only alongside the editor, but `isDirty` outlives a URL-driven unmount (browser Back off an
   * edited chunk), where guarding would raise a modal nothing renders and deaden the crumb.
   */
  const guardRouteChange = useCallback(
    (navigate: () => void) => {
      if (isCreatingNewChunk || selectedChunkId) guardDirtyAction(navigate)
      else navigate()
    },
    [isCreatingNewChunk, selectedChunkId, guardDirtyAction]
  )
  useResourceLeaveGuard(guardRouteChange)

  const handleNavToFolder = useCallback(
    (folderId: string | null) => {
      guardRouteChange(() =>
        router.push(folderedResourceListHref('knowledge_base', workspaceId, folderId))
      )
    },
    [guardRouteChange, router, workspaceId]
  )

  const handleNavToKBDetail = useCallback(() => {
    guardRouteChange(() =>
      router.push(
        workspaceResourcePath({ workspaceId, type: 'knowledgebase', id: knowledgeBaseId })
      )
    )
  }, [guardRouteChange, router, workspaceId, knowledgeBaseId])

  /**
   * `Knowledge Base / …the base's folders / <base> / <last>`. Every view on this route is that
   * trail with a different last crumb — the document, a chunk, a loading placeholder
   * — so it is built once here rather than restated per view.
   */
  const documentTrail = useCallback(
    (last: BreadcrumbItem, onDocumentClick?: () => void): BreadcrumbItem[] => {
      /** Omitted when the document IS the last crumb — you are already on it. */
      const documentCrumbs = [
        ...(onDocumentClick ? [{ label: documentCrumbLabel, onClick: onDocumentClick }] : []),
        last,
      ]
      if (embedded) return documentCrumbs
      return folderBreadcrumbItems({
        rootLabel: FOLDERED_RESOURCE_HEADERS.knowledge_base.rootLabel,
        breadcrumbs: folderChain,
        onNavigate: handleNavToFolder,
        trailing: [
          { label: knowledgeBaseCrumbLabel, onClick: handleNavToKBDetail },
          ...documentCrumbs,
        ],
      })
    },
    [
      embedded,
      folderChain,
      handleNavToFolder,
      handleNavToKBDetail,
      knowledgeBaseCrumbLabel,
      documentCrumbLabel,
    ]
  )

  const handleStartDocRename = useCallback(() => {
    docRename.startRename(documentId, effectiveDocumentName)
  }, [docRename.startRename, documentId, effectiveDocumentName])

  const handleShowTags = useCallback(() => setShowTagsModal(true), [])
  const handleShowDeleteDoc = useCallback(() => setShowDeleteDocumentDialog(true), [])
  const handleClearSelectedChunk = useCallback(() => setSelectedChunkId(null), [setSelectedChunkId])

  /** The trail lands in one piece: the leaf waits for the document, its base and the folders. */
  const trailReady =
    documentData != null &&
    knowledgeBase != null &&
    (knowledgeBase.folderId == null || foldersSettled)

  const breadcrumbs = useMemo<BreadcrumbItem[]>(
    () =>
      documentTrail({
        label: trailReady ? documentCrumbLabel : PENDING_CRUMB_LABEL,
        editing: docRename.editingId
          ? {
              isEditing: true,
              value: docRename.editValue,
              onChange: docRename.setEditValue,
              onSubmit: docRename.submitRename,
              onCancel: docRename.cancelRename,
              saving: docRename.isSaving,
            }
          : undefined,
      }),
    [
      documentTrail,
      trailReady,
      documentCrumbLabel,
      docRename.editingId,
      docRename.editValue,
      docRename.setEditValue,
      docRename.submitRename,
      docRename.cancelRename,
      docRename.isSaving,
    ]
  )

  const trailActions = useMemo(
    (): SettingsAction[] =>
      userPermissions.hasEditRole
        ? [
            renameAction(handleStartDocRename),
            tagsAction(handleShowTags),
            deleteAction(handleShowDeleteDoc),
          ]
        : [],
    [userPermissions.hasEditRole, handleStartDocRename, handleShowTags, handleShowDeleteDoc]
  )

  const handleNewChunk = useCallback(() => {
    guardDirtyAction(() => {
      setIsCreatingNewChunk(true)
      setSelectedChunkId(null)
      setIsDirty(false)
      setSaveStatus('idle')
    })
  }, [guardDirtyAction, setSelectedChunkId])

  const handleChunkCreated = useCallback(
    async (chunkId: string) => {
      setIsCreatingNewChunk(false)
      setIsDirty(false)
      setSaveStatus('idle')

      // New chunks append at the end — navigate to last page so the chunk is visible.
      // totalPages in the closure may be stale if the new chunk creates a new page,
      // so we start at the current last page, then poll displayChunksRef. If the chunk
      // isn't found, totalPagesRef will have the updated count after React Query refetches,
      // so we navigate to the new last page and keep polling.
      await goToPage(totalPages)
      let retries = 0
      let navigatedToNewPage = false
      const checkAndSelect = () => {
        const found = displayChunksRef.current.some((c) => c.id === chunkId)
        if (found) {
          setSelectedChunkId(chunkId)
        } else if (!navigatedToNewPage && totalPagesRef.current > totalPages) {
          navigatedToNewPage = true
          retries = 0
          void goToPage(totalPagesRef.current)
          setTimeout(checkAndSelect, 100)
        } else if (retries < 50) {
          retries++
          setTimeout(checkAndSelect, 100)
        }
      }
      setTimeout(checkAndSelect, 0)
    },
    [goToPage, totalPages, setSelectedChunkId]
  )

  const searchConfig: SearchConfig | undefined = showsChunkControls
    ? {
        value: searchQuery,
        onChange: handleSearchChange,
        placeholder: CHUNKS_SEARCH_PLACEHOLDER,
      }
    : undefined

  /** Sets the status filter and returns to the first page in the same write. */
  const setEnabledFilter = useCallback(
    (enabled: EnabledFilter) => {
      void setDocumentParams({ enabled: enabled === 'all' ? null : enabled, page: null })
      clearSelection()
    },
    [setDocumentParams, clearSelection]
  )

  const filterContent = useMemo(
    () => (
      <ResourceFilterPanel
        onClear={enabledFilterParam !== 'all' ? () => setEnabledFilter('all') : undefined}
      >
        <ResourceFilterSection label='Status'>
          <ChipDropdown
            aria-label='Status'
            options={ENABLED_FILTER_OPTIONS}
            value={enabledFilterParam}
            onChange={setEnabledFilter}
            align='start'
            fullWidth
          />
        </ResourceFilterSection>
      </ResourceFilterPanel>
    ),
    [enabledFilterParam, setEnabledFilter]
  )

  const filterTags: FilterTag[] = useMemo(
    () =>
      enabledFilterParam === 'all'
        ? []
        : [
            {
              label: `Status: ${enabledFilterParam === 'enabled' ? 'Enabled' : 'Disabled'}`,
              onRemove: () => setEnabledFilter('all'),
            },
          ],
    [enabledFilterParam, setEnabledFilter]
  )

  const handleChunkClick = useCallback(
    (rowId: string) => {
      setSelectedChunkId(rowId)
    },
    [setSelectedChunkId]
  )

  const handleToggleEnabled = (chunkId: string) => {
    const chunk = displayChunks.find((c) => c.id === chunkId)
    if (!chunk) return

    const newEnabled = !chunk.enabled
    updateChunk(chunkId, { enabled: newEnabled })
    updateChunkMutation(
      { knowledgeBaseId, documentId, chunkId, enabled: newEnabled },
      {
        onError: (error) => {
          updateChunk(chunkId, { enabled: chunk.enabled })
          toastError(newEnabled ? "Couldn't enable chunk" : "Couldn't disable chunk", error)
        },
      }
    )
  }

  const handleDeleteChunk = (chunkId: string) => {
    const chunk = displayChunks.find((c) => c.id === chunkId)
    if (chunk) setChunkToDelete(chunk)
  }

  const handleCloseDeleteModal = () => {
    if (chunkToDelete && selectedChunks.has(chunkToDelete.id)) {
      replaceSelection([...selectedChunks].filter((chunkId) => chunkId !== chunkToDelete.id))
    }
    setChunkToDelete(null)
  }

  const handleDeleteDocument = async () => {
    if (!documentData) return
    await deleteDocument({ knowledgeBaseId, documentId })
    router.push(workspaceResourcePath({ workspaceId, type: 'knowledgebase', id: knowledgeBaseId }))
  }

  const performBulkChunkOperation = async (
    operation: 'enable' | 'disable' | 'delete',
    chunks: ChunkData[]
  ) => {
    if (chunks.length === 0) return

    const result = await bulkChunkMutation({
      knowledgeBaseId,
      documentId,
      operation,
      chunkIds: chunks.map((chunk) => chunk.id),
    })
    if (operation !== 'delete' && result.errorCount === 0) {
      chunks.forEach((chunk) => {
        updateChunk(chunk.id, { enabled: operation === 'enable' })
      })
    }
    logger.info('Bulk chunk operation finished', {
      operation,
      successCount: result.successCount,
      errorCount: result.errorCount,
    })
    if (result.errorCount > 0) {
      toast.error(`Couldn't ${operation} ${countLabel(result.errorCount, 'chunk')}`)
    }
    clearSelection()
  }

  const toggleChunks = (operation: 'enable' | 'disable', chunks: ChunkData[]) => {
    performBulkChunkOperation(operation, chunks).catch((error) =>
      toastError(`Couldn't ${operation} chunks`, error)
    )
  }

  const handleBulkEnable = () => {
    toggleChunks(
      'enable',
      displayChunks.filter((chunk) => selectedChunks.has(chunk.id) && !chunk.enabled)
    )
  }

  const handleBulkDisable = () => {
    toggleChunks(
      'disable',
      displayChunks.filter((chunk) => selectedChunks.has(chunk.id) && chunk.enabled)
    )
  }

  const handleBulkDelete = () => {
    const selected = displayChunks.filter((chunk) => selectedChunks.has(chunk.id))
    if (selected.length === 0) return
    setChunksToDelete(selected)
    setShowBulkDeleteModal(true)
  }

  let enabledCount = 0
  let disabledCount = 0
  for (const chunk of displayChunks) {
    if (selectedChunks.has(chunk.id)) {
      if (chunk.enabled) enabledCount++
      else disabledCount++
    }
  }

  const handleChunkContextMenu = useCallback(
    (e: React.MouseEvent, rowId: string) => {
      const chunk = displayChunks.find((c) => c.id === rowId)
      if (!chunk) return

      if (userPermissions.hasEditRole && !isConnectorDocument) {
        const isCurrentlySelected = selectedChunks.has(chunk.id)

        if (!isCurrentlySelected) replaceSelection([chunk.id])
      }

      setContextMenuChunkId(chunk.id)
      baseHandleContextMenu(e)
    },
    [
      displayChunks,
      selectedChunks,
      replaceSelection,
      baseHandleContextMenu,
      userPermissions.hasEditRole,
      isConnectorDocument,
    ]
  )

  const cannotAddChunk = documentData?.processingStatus === 'failed' || isConnectorDocument

  /** A new chunk is the only empty-space action, so anyone who can't add one gets no menu. */
  const handleEmptyContextMenu = (e: React.MouseEvent) => {
    if (!userPermissions.hasEditRole || cannotAddChunk) return
    setContextMenuChunkId(null)
    baseHandleContextMenu(e)
  }

  const handleContextMenuClose = () => {
    closeContextMenu()
    setContextMenuChunkId(null)
  }

  const selectableConfig: SelectableConfig | undefined = canSelectChunks
    ? { ...chunkSelectable, disabled: !documentData }
    : undefined

  const paginationConfig: PaginationConfig | undefined =
    isCompleted && totalPages > 1
      ? {
          currentPage,
          totalPages,
          onPageChange: goToPage,
        }
      : undefined

  /**
   * A failed read paged nothing, so the bar would be counting pages that were never
   * fetched. Read by the table and by the action bar's offset, which has to agree.
   */
  const tablePagination = isChunkViewBlocked ? undefined : paginationConfig

  const chunkListState = resourceListState({
    rowCount: displayChunks.length,
    isLoading: isLoadingChunks,
    isPlaceholderData: showingSearch ? isPlaceholderSearch : isPlaceholderChunks,
    error: chunkError,
    search: showingSearch ? debouncedSearchQuery : '',
    filterCount: showingSearch || enabledFilterParam === 'all' ? 0 : 1,
  })

  const sortConfig: SortConfig = useMemo(
    () => ({
      options: [
        { id: 'index', label: 'Index' },
        { id: 'tokens', label: 'Tokens' },
        { id: 'status', label: 'Status' },
      ],
      active: activeSort,
      /** Sorting (or clearing the sort) resets pagination to the first page. */
      onSort: (column, direction) => {
        onSortColumn(column, direction)
        void goToPage(1)
      },
      onClear: () => {
        onClearSort()
        void goToPage(1)
      },
    }),
    [activeSort, onSortColumn, onClearSort, goToPage]
  )

  const hasDocumentData = documentData !== null
  const processingStatus = documentData ? getDocumentIndexingStatus(documentData) : undefined
  const processingError = documentData?.processingError

  const chunkRows: ResourceRow[] = useMemo(() => {
    /**
     * No document yet is "not known", not "not ready". Falling through to the status row
     * flashed `Document not ready` on every open, for the frame between mount and the
     * document query resolving — a claim about a document nothing had read yet.
     */
    if (!hasDocumentData) return []

    if (!isCompleted) {
      return [
        {
          id: 'processing-status',
          cells: {
            content: {
              content: (
                <div className='flex items-center gap-2'>
                  <FileText className='size-5 shrink-0 text-[var(--text-muted)]' />
                  <span className='text-[var(--text-muted)] italic'>
                    {processingStatus === 'pending' && 'Waiting to process…'}
                    {processingStatus === 'processing' && 'Processing document…'}
                    {processingStatus === 'failed' && 'Processing failed'}
                    {processingStatus === 'skipped' &&
                      (processingError ? `Skipped · ${processingError}` : 'Document skipped')}
                    {!processingStatus && 'Document not ready'}
                  </span>
                </div>
              ),
            },
            index: { label: null },
            tokens: { label: null },
            status: { label: null },
          },
        },
      ]
    }

    return displayChunks.map((chunk: ChunkData) => {
      const previewContent = truncateContent(chunk.content, 150, searchQuery)

      return {
        id: chunk.id,
        cells: {
          content: {
            content: (
              <OverflowText
                label={previewContent}
                className='block text-control text-[var(--text-primary)]'
              >
                <SearchHighlight text={previewContent} searchQuery={searchQuery} />
              </OverflowText>
            ),
          },
          index: {
            content: (
              <span
                className={cn(
                  'tabular-nums',
                  chipContentLabelClass,
                  'text-control text-[var(--text-muted)]'
                )}
              >
                {chunk.chunkIndex}
              </span>
            ),
          },
          tokens: {
            label: formatCount(chunk.tokenCount),
          },
          status: { content: <EnabledStatusText enabled={chunk.enabled} /> },
        },
      }
    })
  }, [isCompleted, hasDocumentData, processingStatus, processingError, displayChunks, searchQuery])

  const saveLabel =
    saveStatus === 'saving'
      ? isCreatingNewChunk
        ? 'Creating…'
        : 'Saving…'
      : saveStatus === 'saved'
        ? isCreatingNewChunk
          ? 'Created'
          : 'Saved'
        : saveStatus === 'error'
          ? isCreatingNewChunk
            ? 'Create failed'
            : 'Save failed'
          : isCreatingNewChunk
            ? 'Create chunk'
            : 'Save'

  const newChunkBreadcrumbs = useMemo<BreadcrumbItem[]>(
    () => documentTrail({ label: 'New chunk' }, handleBackAttempt),
    [documentTrail, handleBackAttempt]
  )

  const editChunkBreadcrumbs = useMemo<BreadcrumbItem[]>(
    () =>
      documentTrail(
        { label: selectedChunk ? `Chunk #${selectedChunk.chunkIndex}` : '' },
        handleBackAttempt
      ),
    [documentTrail, handleBackAttempt, selectedChunk]
  )

  const loadingBreadcrumbs = useMemo<BreadcrumbItem[]>(
    () => documentTrail({ label: PENDING_CRUMB_LABEL }, handleClearSelectedChunk),
    [documentTrail, handleClearSelectedChunk]
  )

  const handleSaveClick = useCallback(() => {
    void handleSave()
  }, [handleSave])

  const handleNavigatePrev = useCallback(() => handleNavigateChunk('prev'), [handleNavigateChunk])

  const handleNavigateNextChunk = useCallback(
    () => handleNavigateChunk('next'),
    [handleNavigateChunk]
  )

  const createActions = useMemo<SettingsAction[]>(
    () => [
      {
        id: 'save',
        label: saveLabel,
        onSelect: handleSaveClick,
        shortcut: formatShortcut('S'),
        disabled: !isDirty || saveStatus === 'saving',
        disabledReason: saveStatus === 'saving' ? undefined : NO_CHANGES_REASON,
      },
    ],
    [saveLabel, handleSaveClick, isDirty, saveStatus]
  )

  /** Where an open chunk's Tokenizer and token count sit on its control bar, before Save. */
  const [chunkStatusElement, setChunkStatusElement] = useState<HTMLElement | null>(null)
  const chunkStatusSlot = useMemo(
    () => <div ref={setChunkStatusElement} className='contents' />,
    []
  )

  /** Previous and Next lead the open chunk's control bar; Save ends it. */
  const chunkNavigation = useMemo(
    () => (
      <>
        <SettingsActionChip
          action={{
            label: 'Previous chunk',
            icon: ChevronUp,
            onSelect: handleNavigatePrev,
            disabled: !canNavigatePrev,
            disabledReason: 'Already first',
          }}
          mobileIconOnly
          edge='start'
        />
        <SettingsActionChip
          action={{
            label: 'Next chunk',
            icon: ChevronDown,
            onSelect: handleNavigateNextChunk,
            disabled: !canNavigateNext,
            disabledReason: 'Already last',
          }}
          mobileIconOnly
        />
      </>
    ),
    [handleNavigatePrev, canNavigatePrev, handleNavigateNextChunk, canNavigateNext]
  )

  const editorActions = useMemo<SettingsAction[]>(
    () =>
      userPermissions.hasEditRole && !isConnectorDocument
        ? [
            {
              id: 'save',
              label: saveLabel,
              onSelect: handleSaveClick,
              shortcut: formatShortcut('S'),
              disabled: !isDirty || saveStatus === 'saving',
              disabledReason: saveStatus === 'saving' ? undefined : NO_CHANGES_REASON,
            },
          ]
        : [],
    [
      userPermissions.hasEditRole,
      isConnectorDocument,
      saveLabel,
      handleSaveClick,
      isDirty,
      saveStatus,
    ]
  )

  /**
   * Ahead of the editor branches on purpose — `selectedChunkId` renders the chunk editor
   * without checking for a document, so a document that failed to load has to
   * short-circuit before it. Mirrors the base page's 'not found' screen one level up.
   */
  if (isDocumentNotFound) {
    return <ErrorShell title='Document not found' />
  }

  const loadErrors = (
    <>
      {documentError && <QueryLoadError query={documentQuery} fallback="Couldn't load document" />}
      {knowledgeBaseError && (
        <ResourceLoadError
          message={getUserFacingErrorMessage(knowledgeBaseError, "Couldn't load knowledge base")}
          isRetrying={isFetchingKnowledgeBase}
          onRetry={() => void refreshKnowledgeBase()}
        />
      )}
      {chunkError && (
        <ResourceLoadError
          message={getUserFacingErrorMessage(
            chunkError,
            initialError ? "Couldn't load chunks" : "Couldn't search chunks"
          )}
          isRetrying={initialError ? isFetchingChunks : isFetchingSearch}
          onRetry={() => void (initialError ? refetchChunks() : refetchSearch())}
        />
      )}
    </>
  )

  /** Embedded, the panel's tab names the base, so only a trail below the document is drawn. */
  const documentHeader = (crumbs: BreadcrumbItem[], actions?: SettingsAction[]) =>
    embedded && crumbs.length < 2 ? null : (
      <Resource.Header breadcrumbs={crumbs} trailActions={embedded ? undefined : actions} />
    )

  if (documentError && !documentData) {
    return (
      <Resource>
        {documentHeader(loadingBreadcrumbs)}
        <Resource.Options inert />
        {loadErrors}
      </Resource>
    )
  }

  if (isCreatingNewChunk && documentData) {
    return (
      <>
        <Resource>
          {documentHeader(newChunkBreadcrumbs)}
          <Resource.Options trailing={chunkStatusSlot} actions={createActions} />
          {loadErrors}
          <ChunkEditor
            key='new-chunk'
            mode='create'
            document={documentData}
            knowledgeBaseId={knowledgeBaseId}
            canEdit
            maxChunkSize={knowledgeBase?.chunkingConfig?.maxSize}
            onDirtyChange={setIsDirty}
            onSaveStatusChange={setSaveStatus}
            saveRef={saveRef}
            onCreated={handleChunkCreated}
            statusSlot={chunkStatusElement}
          />
        </Resource>

        <UnsavedChangesModal
          open={showUnsavedChangesAlert}
          onOpenChange={handleUnsavedChangesOpenChange}
          onDiscard={handleDiscardChanges}
        />
      </>
    )
  }

  if (selectedChunkId) {
    if (!selectedChunk || !documentData) {
      return (
        <Resource>
          {documentHeader(loadingBreadcrumbs)}
          <Resource.Options inert aside={chunkNavigation} />
          {loadErrors}
          {isChunkViewBlocked ? null : <LoadingStatus>Loading chunk…</LoadingStatus>}
        </Resource>
      )
    }

    return (
      <>
        <Resource>
          {documentHeader(editChunkBreadcrumbs)}
          <Resource.Options
            aside={chunkNavigation}
            trailing={chunkStatusSlot}
            actions={editorActions}
          />
          {loadErrors}
          <ChunkEditor
            key={selectedChunk.id}
            chunk={selectedChunk}
            document={documentData}
            knowledgeBaseId={knowledgeBaseId}
            canEdit={userPermissions.hasEditRole && !isConnectorDocument}
            maxChunkSize={knowledgeBase?.chunkingConfig?.maxSize}
            onDirtyChange={setIsDirty}
            onSaveStatusChange={setSaveStatus}
            saveRef={saveRef}
            statusSlot={chunkStatusElement}
          />
        </Resource>

        <UnsavedChangesModal
          open={showUnsavedChangesAlert}
          onOpenChange={handleUnsavedChangesOpenChange}
          onDiscard={handleDiscardChanges}
        />
      </>
    )
  }

  const newChunkAction: SettingsAction = {
    label: 'New chunk',
    icon: Plus,
    onSelect: handleNewChunk,
    onPrefetch: cannotAddChunk ? undefined : prefetchChunkEditor,
    disabled: !documentData || cannotAddChunk,
    disabledReason: !documentData
      ? "The document hasn't loaded"
      : cannotAddChunk
        ? isConnectorDocument
          ? 'Synced documents are read-only'
          : 'Processing failed'
        : undefined,
  }

  return (
    <>
      <Resource onContextMenu={handleEmptyContextMenu}>
        {documentHeader(breadcrumbs, trailActions)}
        <Resource.Options
          inert={!documentData}
          search={searchConfig}
          sort={sortConfig}
          filterTags={filterTags}
          filter={{ content: filterContent }}
          selection={
            <KnowledgeSelectionActions
              selectedCount={selectedChunks.size}
              onEnable={!isConnectorDocument ? handleBulkEnable : undefined}
              onDisable={!isConnectorDocument ? handleBulkDisable : undefined}
              onDelete={!isConnectorDocument ? handleBulkDelete : undefined}
              enabledCount={enabledCount}
              disabledCount={disabledCount}
              isLoading={isBulkOperating}
            />
          }
          actions={userPermissions.hasEditRole ? [newChunkAction] : undefined}
        />
        {loadErrors}
        <Resource.Table
          columns={CHUNK_COLUMNS}
          rows={isChunkViewBlocked ? EMPTY_CHUNK_ROWS : chunkRows}
          emptyState={
            chunkError ? undefined : isImageWithNothingToIndex ? (
              'This image has no searchable content'
            ) : !isCompleted ? undefined : chunkListState === 'empty' ? (
              'No chunks yet'
            ) : chunkListState === 'no-results' ? (
              <ResourceNoResults
                noun='chunks'
                search={showingSearch ? debouncedSearchQuery : ''}
                filterCount={showingSearch || enabledFilterParam === 'all' ? 0 : 1}
                onClear={() => void setDocumentParams({ search: null, enabled: null, page: null })}
              />
            ) : undefined
          }
          selectable={
            isChunkViewBlocked && selectableConfig
              ? { ...selectableConfig, disabled: true }
              : selectableConfig
          }
          onRowClick={isCompleted ? handleChunkClick : undefined}
          onRowHover={isCompleted ? prefetchChunkEditor : undefined}
          onRowContextMenu={showsChunkControls ? handleChunkContextMenu : undefined}
          pagination={tablePagination}
        />
      </Resource>

      <DocumentTagsModal
        open={showTagsModal}
        onOpenChange={setShowTagsModal}
        knowledgeBaseId={knowledgeBaseId}
        documentId={documentId}
        documentData={documentData}
      />

      <DeleteChunkModal
        chunk={chunkToDelete}
        knowledgeBaseId={knowledgeBaseId}
        documentId={documentId}
        open={chunkToDelete !== null}
        onOpenChange={(open) => !open && handleCloseDeleteModal()}
      />

      <ChipConfirmModal
        open={showBulkDeleteModal}
        onOpenChange={setShowBulkDeleteModal}
        title={deleteTitle(
          chunksToDelete.length,
          `chunk #${chunksToDelete[0]?.chunkIndex ?? ''}`,
          'chunks'
        )}
        text='This cannot be undone'
        confirm={{
          label: 'Delete',
          onClick: () => performBulkChunkOperation('delete', chunksToDelete),
          pendingLabel: 'Deleting…',
        }}
      />

      <ChipConfirmModal
        open={showDeleteDocumentDialog}
        onOpenChange={setShowDeleteDocumentDialog}
        title={`Delete ${documentData?.filename ?? 'document'}`}
        text={[
          {
            text: documentData?.connectorId
              ? 'It is excluded from search and future syncs. To only hide it from search, disable it instead'
              : 'This cannot be undone',
          },
        ]}
        confirm={{
          label: 'Delete',
          onClick: handleDeleteDocument,
          pendingLabel: 'Deleting…',
        }}
      />

      <ChunkContextMenu
        isOpen={isContextMenuOpen}
        position={contextMenuPosition}
        onClose={handleContextMenuClose}
        hasChunk={contextMenuChunk !== null}
        isChunkEnabled={contextMenuChunk?.enabled ?? true}
        selectedCount={selectedChunks.size}
        enabledCount={enabledCount}
        disabledCount={disabledCount}
        onOpenInNewTab={
          contextMenuChunk
            ? () => {
                openInNewTab(
                  workspaceResourcePath({
                    workspaceId,
                    type: 'knowledgebase',
                    id: knowledgeBaseId,
                    subpath: [documentId],
                    query: `chunk=${encodeURIComponent(contextMenuChunk.id)}`,
                  })
                )
              }
            : undefined
        }
        onEdit={
          contextMenuChunk
            ? () => {
                setSelectedChunkId(contextMenuChunk.id)
              }
            : undefined
        }
        onCopyContent={
          contextMenuChunk
            ? () => void copyWithToast(contextMenuChunk.content, 'content')
            : undefined
        }
        onToggleEnabled={
          contextMenuChunk && !chunksReadOnly
            ? selectedChunks.size > 1
              ? () => {
                  if (disabledCount > 0) {
                    handleBulkEnable()
                  } else {
                    handleBulkDisable()
                  }
                }
              : () => handleToggleEnabled(contextMenuChunk.id)
            : undefined
        }
        onDelete={
          contextMenuChunk && !chunksReadOnly
            ? selectedChunks.size > 1
              ? handleBulkDelete
              : () => handleDeleteChunk(contextMenuChunk.id)
            : undefined
        }
        onAddChunk={handleNewChunk}
        readOnly={chunksReadOnly}
      />
    </>
  )
}
