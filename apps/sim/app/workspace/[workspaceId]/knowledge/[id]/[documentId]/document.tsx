'use client'

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Badge, ChipCombobox, ChipConfirmModal, chipContentLabelClass, cn } from '@sim/emcn'
import {
  ChevronDown,
  ChevronUp,
  Database,
  FileText,
  FileX,
  Pencil,
  Plus,
  TagIcon,
  Trash,
  TriangleAlert,
} from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { truncate } from '@sim/utils/string'
import dynamic from 'next/dynamic'
import { useParams, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { getDocumentIndexingStatus } from '@/lib/knowledge/documents/types'
import type { ChunkData } from '@/lib/knowledge/types'
import { formatTokenCount } from '@/lib/tokenization'
import {
  FOLDERED_RESOURCE_HEADERS,
  folderBreadcrumbItems,
  folderedResourceListHref,
  useFolderAncestors,
} from '@/app/workspace/[workspaceId]/components/folders'
import type {
  BreadcrumbItem,
  ResourceAction,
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
  ResourceColumn,
  ResourceRow,
  SelectableConfig,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  EMPTY_CELL_PLACEHOLDER,
  Resource,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { ResourceNotFound } from '@/app/workspace/[workspaceId]/components/resource/resource-not-found'
import { SearchHighlight } from '@/app/workspace/[workspaceId]/components/search-highlight/search-highlight'
import {
  ChunkContextMenu,
  DeleteChunkModal,
  DocumentTagsModal,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/components'
import {
  documentChunkSortParams,
  documentParsers,
  documentUrlKeys,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/search-params'
import { ActionBar } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/action-bar'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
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
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { useUrlSort } from '@/hooks/use-url-sort'

const logger = createLogger('Document')

/**
 * The editor counts tokens exactly with `js-tiktoken`, whose BPE rank tables are ~2.5 MB gzip,
 * so it loads only when a chunk is opened or created. Hovering a chunk row or the New chunk
 * action starts the download first.
 */
const loadChunkEditor = () =>
  import(
    '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/components/chunk-editor/chunk-editor'
  )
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

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

interface UnsavedChangesModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDiscard: () => void
}

function UnsavedChangesModal({ open, onOpenChange, onDiscard }: UnsavedChangesModalProps) {
  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      srTitle='Unsaved Changes'
      title='Unsaved Changes'
      text='You have unsaved changes. Are you sure you want to discard them?'
      dismissLabel='Keep editing'
      confirm={{ label: 'Discard Changes', onClick: onDiscard }}
    />
  )
}

interface DocumentProps {
  knowledgeBaseId: string
  documentId: string
  knowledgeBaseName?: string
  documentName?: string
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
        if (start > 0) result = `...${result}`
        if (end < content.length) result = `${result}...`
        return result
      }
    }
  }

  return truncate(content, maxLength)
}

const CHUNK_COLUMNS: ResourceColumn[] = [
  { id: 'content', header: 'Content' },
  { id: 'index', header: 'Index', widthMultiplier: 0.6 },
  { id: 'tokens', header: 'Tokens', widthMultiplier: 0.6 },
  { id: 'status', header: 'Status', widthMultiplier: 0.75 },
]

/** Stable identity for the error branch's empty row set. */
const EMPTY_CHUNK_ROWS: ResourceRow[] = []

/** Longer than this and a server message pushes the frame taller than the table body. */
const ERROR_MESSAGE_MAX_LENGTH = 160

interface ChunkLoadErrorProps {
  message: string
  /**
   * Which read failed. A failed search leaves the loaded chunks intact, so saying the
   * chunks could not be loaded would be untrue — it is the search that did not run.
   */
  kind: 'load' | 'search'
}

/**
 * A failed read, drawn where the rows would have been.
 *
 * The table keeps its chrome and its controls — the headers still render, and the search
 * box stays so a search that triggered the failure can be cleared. Only the body says
 * what went wrong, instead of the page going silently blank.
 *
 * Tinted with the error token: at the muted weight the other empty states use, a failure
 * is indistinguishable from "nothing here yet", which is the confusion this exists to end.
 */
function ChunkLoadError({ message, kind }: ChunkLoadErrorProps) {
  return (
    <EmptyState
      graphic={<TriangleAlert className='size-[24px] text-[var(--text-error)]' />}
      title={kind === 'search' ? 'Search failed' : "Couldn't load chunks"}
      description={truncate(message, ERROR_MESSAGE_MAX_LENGTH)}
    />
  )
}

export function Document({
  knowledgeBaseId,
  documentId,
  knowledgeBaseName,
  documentName,
}: DocumentProps) {
  const workspaceId = useParams().workspaceId as string
  const router = useRouter()
  const [
    {
      page: currentPageFromURL,
      chunk: chunkFromURL,
      search: searchQuery,
      enabled: enabledFilterParam,
    },
    setDocumentParams,
  ] = useQueryStates(documentParsers, documentUrlKeys)
  const userPermissions = useUserPermissionsContext()

  const { knowledgeBase } = useKnowledgeBase(knowledgeBaseId)
  const { document: documentData, error: documentError } = useDocument(knowledgeBaseId, documentId)

  /** The base's folder trail, so this route's header matches the base's and the list's. */
  const { ancestors: folderChain } = useFolderAncestors({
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
  const debouncedSearchQuery = useDebounce(searchQuery, CHUNK_SEARCH_DEBOUNCE_MS).trim()
  const {
    activeSort,
    onSort: onSortColumn,
    onClear: onClearSort,
  } = useUrlSort(documentChunkSortParams, documentUrlKeys)

  /** Multi-select UI view of the scalar `enabled` param (`all` ↔ nothing selected). */
  const enabledFilter = useMemo<string[]>(
    () => (enabledFilterParam === 'all' ? [] : [enabledFilterParam]),
    [enabledFilterParam]
  )

  /**
   * Collapses the dropdown's multi-select values to the scalar param (one value
   * filters; none or both mean `all`) and resets `page` in the same write so a
   * filter change always lands on the first page.
   */
  const setEnabledFilter = useCallback(
    (values: string[]) => {
      void setDocumentParams({
        enabled: values.length === 1 ? (values[0] as 'enabled' | 'disabled') : null,
        page: null,
      })
    },
    [setDocumentParams]
  )

  const {
    chunks: initialChunks,
    currentPage: initialPage,
    totalPages: initialTotalPages,
    error: initialError,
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

  const { data: searchResults = [], error: searchQueryError } = useDocumentChunkSearchQuery(
    {
      knowledgeBaseId,
      documentId,
      search: debouncedSearchQuery,
    },
    {
      enabled: Boolean(debouncedSearchQuery),
    }
  )

  const searchError = searchQueryError ? getErrorMessage(searchQueryError) : null

  const [selectedChunks, setSelectedChunks] = useState<Set<string>>(() => new Set())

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
  const showingSearch = isSearching && searchQuery.trim().length > 0 && searchResults.length > 0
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
  const [contextMenuChunkId, setContextMenuChunkId] = useState<string | null>(null)
  /**
   * The id, not the row: the chunk list polls while a document processes, and a menu that
   * captured the row on open would keep offering "Enable" for a chunk already enabled.
   */
  const contextMenuChunk = contextMenuChunkId
    ? (displayChunks.find((chunk) => chunk.id === contextMenuChunkId) ?? null)
    : null

  const { mutate: updateChunkMutation } = useUpdateChunk()
  const { mutate: deleteDocumentMutation, isPending: isDeletingDocument } = useDeleteDocument()
  const { mutate: bulkChunkMutation, isPending: isBulkOperating } = useBulkChunkOperation()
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
  const effectiveDocumentName = documentData?.filename || documentName || 'Document'
  /**
   * Breadcrumb labels. Fall back to the canonical '…' placeholder while names
   * load (mirroring loading.tsx) instead of the generic "Knowledge Base" /
   * "Document" labels used elsewhere.
   */
  const knowledgeBaseCrumbLabel = knowledgeBase?.name || knowledgeBaseName || '…'
  const documentCrumbLabel = documentData?.filename || documentName || '…'
  const ConnectorIcon = documentData?.connectorType
    ? CONNECTOR_META_REGISTRY[documentData.connectorType]?.icon
    : null
  const DocumentIcon =
    ConnectorIcon || getDocumentIcon(documentData?.mimeType ?? '', effectiveDocumentName)
  const isCompleted = documentData?.processingStatus === 'completed'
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
  const chunkError = isCompleted ? initialError || searchError : null
  const canEdit = userPermissions.canEdit === true

  const isInEditorView = selectedChunkId !== null || isCreatingNewChunk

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
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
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

  const handleNavToFolder = useCallback(
    (folderId: string | null) => {
      guardRouteChange(() =>
        router.push(folderedResourceListHref('knowledge_base', workspaceId, folderId))
      )
    },
    [guardRouteChange, router, workspaceId]
  )

  const handleNavToKBDetail = useCallback(() => {
    guardRouteChange(() => router.push(`/workspace/${workspaceId}/knowledge/${knowledgeBaseId}`))
  }, [guardRouteChange, router, workspaceId, knowledgeBaseId])

  /**
   * `Knowledge Base / …the base's folders / <base> / <last>`. Every view on this route is that
   * trail with a different last crumb — the document, a chunk, a loading placeholder
   * — so it is built once here rather than restated per view.
   */
  const documentTrail = useCallback(
    (last: BreadcrumbItem, onDocumentClick?: () => void): BreadcrumbItem[] =>
      folderBreadcrumbItems({
        rootLabel: FOLDERED_RESOURCE_HEADERS.knowledge_base.rootLabel,
        rootIcon: FOLDERED_RESOURCE_HEADERS.knowledge_base.rootIcon,
        breadcrumbs: folderChain,
        onNavigate: handleNavToFolder,
        trailing: [
          { label: knowledgeBaseCrumbLabel, icon: Database, onClick: handleNavToKBDetail },
          /** Omitted when the document IS the last crumb — you are already on it. */
          ...(onDocumentClick
            ? [{ label: documentCrumbLabel, icon: DocumentIcon, onClick: onDocumentClick }]
            : []),
          last,
        ],
      }),
    [
      folderChain,
      handleNavToFolder,
      handleNavToKBDetail,
      knowledgeBaseCrumbLabel,
      documentCrumbLabel,
      DocumentIcon,
    ]
  )

  const handleStartDocRename = useCallback(() => {
    docRename.startRename(documentId, effectiveDocumentName)
  }, [docRename.startRename, documentId, effectiveDocumentName])

  const handleShowTags = useCallback(() => setShowTagsModal(true), [])
  const handleShowDeleteDoc = useCallback(() => setShowDeleteDocumentDialog(true), [])
  const handleClearSelectedChunk = useCallback(() => setSelectedChunkId(null), [setSelectedChunkId])

  const breadcrumbs = useMemo<BreadcrumbItem[]>(
    () =>
      documentTrail({
        label: documentCrumbLabel,
        icon: DocumentIcon,
        editing: docRename.editingId
          ? {
              isEditing: true,
              value: docRename.editValue,
              onChange: docRename.setEditValue,
              onSubmit: docRename.submitRename,
              onCancel: docRename.cancelRename,
              disabled: docRename.isSaving,
            }
          : undefined,
        dropdownItems: [
          ...(userPermissions.canEdit
            ? [
                { label: 'Rename', icon: Pencil, onClick: handleStartDocRename },
                { label: 'Tags', icon: TagIcon, onClick: handleShowTags },
                { label: 'Delete', icon: Trash, onClick: handleShowDeleteDoc },
              ]
            : []),
        ],
      }),
    [
      documentTrail,
      documentCrumbLabel,
      DocumentIcon,
      docRename.editingId,
      docRename.editValue,
      docRename.setEditValue,
      docRename.submitRename,
      docRename.cancelRename,
      docRename.isSaving,
      userPermissions.canEdit,
      handleStartDocRename,
      handleShowTags,
      handleShowDeleteDoc,
    ]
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

  const createAction = useMemo(
    () => ({
      label: 'New chunk',
      onClick: handleNewChunk,
      disabled:
        documentData?.processingStatus === 'failed' ||
        !userPermissions.canEdit ||
        isConnectorDocument,
    }),
    [handleNewChunk, documentData?.processingStatus, userPermissions.canEdit, isConnectorDocument]
  )

  const searchConfig: SearchConfig | undefined = isCompleted
    ? {
        value: searchQuery,
        onChange: handleSearchChange,
        placeholder: 'Search chunks...',
      }
    : undefined

  const enabledDisplayLabel =
    enabledFilter.length === 0 ? 'All' : enabledFilter[0] === 'enabled' ? 'Enabled' : 'Disabled'

  const filterContent = useMemo(
    () => (
      <ResourceFilterPanel>
        <ResourceFilterSection
          label='Status'
          labelClassName='text-[var(--text-secondary)] text-caption'
        >
          <ChipCombobox
            options={[
              { value: 'enabled', label: 'Enabled' },
              { value: 'disabled', label: 'Disabled' },
            ]}
            multiSelect
            multiSelectValues={enabledFilter}
            onMultiSelectChange={(values) => {
              setEnabledFilter(values)
              setSelectedChunks(new Set())
            }}
            overlayLabel={enabledDisplayLabel}
            overlayContent={enabledDisplayLabel}
            showAllOption
            allOptionLabel='All'
            className='w-full'
          />
        </ResourceFilterSection>
        {enabledFilter.length > 0 && (
          <button
            type='button'
            onClick={() => {
              setEnabledFilter([])
              setSelectedChunks(new Set())
            }}
            className='flex h-[32px] w-full items-center justify-center rounded-md text-[var(--text-secondary)] text-caption transition-colors hover-hover:bg-[var(--surface-active)]'
          >
            Clear all filters
          </button>
        )}
      </ResourceFilterPanel>
    ),
    [enabledFilter, setEnabledFilter]
  )

  const filterTags: FilterTag[] = useMemo(
    () =>
      enabledFilter.map((value) => ({
        label: `Status: ${value === 'enabled' ? 'Enabled' : 'Disabled'}`,
        onRemove: () => {
          setEnabledFilter(enabledFilter.filter((v) => v !== value))
          setSelectedChunks(new Set())
        },
      })),
    [enabledFilter, setEnabledFilter]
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
      { onError: () => updateChunk(chunkId, { enabled: chunk.enabled }) }
    )
  }

  const handleDeleteChunk = (chunkId: string) => {
    const chunk = displayChunks.find((c) => c.id === chunkId)
    if (chunk) setChunkToDelete(chunk)
  }

  const handleCloseDeleteModal = () => {
    if (chunkToDelete) {
      setSelectedChunks((prev) => {
        const newSet = new Set(prev)
        newSet.delete(chunkToDelete.id)
        return newSet
      })
    }
    setChunkToDelete(null)
  }

  const handleSelectChunk = (chunkId: string, checked: boolean) => {
    setSelectedChunks((prev) => {
      const newSet = new Set(prev)
      if (checked) {
        newSet.add(chunkId)
      } else {
        newSet.delete(chunkId)
      }
      return newSet
    })
  }

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedChunks(new Set(displayChunks.map((chunk: ChunkData) => chunk.id)))
    } else {
      setSelectedChunks(new Set())
    }
  }

  const handleDeleteDocument = () => {
    if (!documentData) return

    deleteDocumentMutation(
      { knowledgeBaseId, documentId },
      {
        onSuccess: () => {
          router.push(`/workspace/${workspaceId}/knowledge/${knowledgeBaseId}`)
        },
      }
    )
  }

  const performBulkChunkOperation = (
    operation: 'enable' | 'disable' | 'delete',
    chunks: ChunkData[]
  ) => {
    if (chunks.length === 0) return

    bulkChunkMutation(
      {
        knowledgeBaseId,
        documentId,
        operation,
        chunkIds: chunks.map((chunk) => chunk.id),
      },
      {
        onSuccess: (result) => {
          if (operation !== 'delete' && result.errorCount === 0) {
            chunks.forEach((chunk) => {
              updateChunk(chunk.id, { enabled: operation === 'enable' })
            })
          }
          logger.info(`Successfully ${operation}d ${result.successCount} chunks`)
          setSelectedChunks(new Set())
        },
      }
    )
  }

  const handleBulkEnable = () => {
    const chunksToEnable = displayChunks.filter(
      (chunk) => selectedChunks.has(chunk.id) && !chunk.enabled
    )
    performBulkChunkOperation('enable', chunksToEnable)
  }

  const handleBulkDisable = () => {
    const chunksToDisable = displayChunks.filter(
      (chunk) => selectedChunks.has(chunk.id) && chunk.enabled
    )
    performBulkChunkOperation('disable', chunksToDisable)
  }

  const handleBulkDelete = () => {
    const chunksToDelete = displayChunks.filter((chunk) => selectedChunks.has(chunk.id))
    performBulkChunkOperation('delete', chunksToDelete)
  }

  let enabledCount = 0
  let disabledCount = 0
  for (const chunk of displayChunks) {
    if (selectedChunks.has(chunk.id)) {
      if (chunk.enabled) enabledCount++
      else disabledCount++
    }
  }

  const isAllSelected = displayChunks.length > 0 && selectedChunks.size === displayChunks.length

  const handleChunkContextMenu = useCallback(
    (e: React.MouseEvent, rowId: string) => {
      const chunk = displayChunks.find((c) => c.id === rowId)
      if (!chunk) return

      if (userPermissions.canEdit && !isConnectorDocument) {
        const isCurrentlySelected = selectedChunks.has(chunk.id)

        if (!isCurrentlySelected) {
          setSelectedChunks(new Set([chunk.id]))
        }
      }

      setContextMenuChunkId(chunk.id)
      baseHandleContextMenu(e)
    },
    [
      displayChunks,
      selectedChunks,
      baseHandleContextMenu,
      userPermissions.canEdit,
      isConnectorDocument,
    ]
  )

  const handleEmptyContextMenu = (e: React.MouseEvent) => {
    setContextMenuChunkId(null)
    baseHandleContextMenu(e)
  }

  const handleContextMenuClose = () => {
    closeContextMenu()
    setContextMenuChunkId(null)
  }

  const selectableConfig: SelectableConfig | undefined = isCompleted
    ? {
        selectedIds: selectedChunks,
        onSelectRow: handleSelectChunk,
        onSelectAll: handleSelectAll,
        isAllSelected,
        disabled: !userPermissions.canEdit || isConnectorDocument,
      }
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
  const tablePagination = chunkError ? undefined : paginationConfig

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
                  <span className='text-[var(--text-muted)] text-sm italic'>
                    {processingStatus === 'pending' && 'Document processing pending...'}
                    {processingStatus === 'processing' && 'Document processing in progress...'}
                    {processingStatus === 'failed' && 'Document processing failed'}
                    {processingStatus === 'skipped' &&
                      (processingError ? `Skipped · ${processingError}` : 'Document skipped')}
                    {!processingStatus && 'Document not ready'}
                  </span>
                </div>
              ),
            },
            index: { label: EMPTY_CELL_PLACEHOLDER },
            tokens: { label: EMPTY_CELL_PLACEHOLDER },
            status: { label: EMPTY_CELL_PLACEHOLDER },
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
              <span className={cn('block', chipContentLabelClass)}>
                <SearchHighlight text={previewContent} searchQuery={searchQuery} />
              </span>
            ),
          },
          index: {
            content: (
              <span className={cn('font-mono', chipContentLabelClass)}>{chunk.chunkIndex}</span>
            ),
          },
          tokens: {
            label: formatTokenCount(chunk.tokenCount),
          },
          status: {
            content: (
              <Badge variant={chunk.enabled ? 'green' : 'gray'} size='sm'>
                {chunk.enabled ? 'Enabled' : 'Disabled'}
              </Badge>
            ),
          },
        },
      }
    })
  }, [isCompleted, hasDocumentData, processingStatus, processingError, displayChunks, searchQuery])

  const saveLabel =
    saveStatus === 'saving'
      ? isCreatingNewChunk
        ? 'Creating...'
        : 'Saving...'
      : saveStatus === 'saved'
        ? isCreatingNewChunk
          ? 'Created'
          : 'Saved'
        : saveStatus === 'error'
          ? isCreatingNewChunk
            ? 'Create failed'
            : 'Save failed'
          : isCreatingNewChunk
            ? 'Create Chunk'
            : 'Save'

  const newChunkBreadcrumbs = useMemo<BreadcrumbItem[]>(
    () => documentTrail({ label: 'New Chunk', terminal: true }, handleBackAttempt),
    [documentTrail, handleBackAttempt]
  )

  const editChunkBreadcrumbs = useMemo<BreadcrumbItem[]>(
    () =>
      documentTrail(
        { label: selectedChunk ? `Chunk #${selectedChunk.chunkIndex}` : '', terminal: true },
        handleBackAttempt
      ),
    [documentTrail, handleBackAttempt, selectedChunk]
  )

  const loadingBreadcrumbs = useMemo<BreadcrumbItem[]>(
    () => documentTrail({ label: '…', terminal: true }, handleClearSelectedChunk),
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

  const createActions = useMemo<ResourceAction[]>(
    () => [
      {
        text: saveLabel,
        onSelect: handleSaveClick,
        disabled: !isDirty || saveStatus === 'saving',
      },
    ],
    [saveLabel, handleSaveClick, isDirty, saveStatus]
  )

  const editorActions = useMemo<ResourceAction[]>(() => {
    const actions: ResourceAction[] = [
      {
        text: 'Previous chunk',
        icon: ChevronUp,
        onSelect: handleNavigatePrev,
        disabled: !canNavigatePrev,
      },
      {
        text: 'Next chunk',
        icon: ChevronDown,
        onSelect: handleNavigateNextChunk,
        disabled: !canNavigateNext,
      },
    ]
    if (canEdit && !isConnectorDocument) {
      actions.push({
        text: saveLabel,
        onSelect: handleSaveClick,
        disabled: !isDirty || saveStatus === 'saving',
      })
    }
    return actions
  }, [
    handleNavigatePrev,
    canNavigatePrev,
    handleNavigateNextChunk,
    canNavigateNext,
    canEdit,
    isConnectorDocument,
    saveLabel,
    handleSaveClick,
    isDirty,
    saveStatus,
  ])

  /**
   * Ahead of the editor branches on purpose — `selectedChunkId` renders the chunk editor
   * without checking for a document, so a document that failed to load has to
   * short-circuit before it. Mirrors the base page's 'not found' screen one level up.
   */
  if (documentError && !documentData) {
    return (
      <ResourceNotFound
        icon={FileX}
        title='Document not found'
        description='This document may have been deleted or moved'
      />
    )
  }

  if (isCreatingNewChunk && documentData) {
    return (
      <>
        <Resource>
          <Resource.Header
            icon={FileText}
            breadcrumbs={newChunkBreadcrumbs}
            actions={createActions}
          />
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
          <Resource.Header icon={FileText} breadcrumbs={loadingBreadcrumbs} />
          <div className='flex flex-1 items-center justify-center'>
            <span className='text-[var(--text-muted)] text-sm'>Loading chunk…</span>
          </div>
        </Resource>
      )
    }

    return (
      <>
        <Resource>
          <Resource.Header
            icon={FileText}
            breadcrumbs={editChunkBreadcrumbs}
            actions={editorActions}
          />
          <ChunkEditor
            key={selectedChunk.id}
            chunk={selectedChunk}
            document={documentData}
            knowledgeBaseId={knowledgeBaseId}
            canEdit={canEdit && !isConnectorDocument}
            maxChunkSize={knowledgeBase?.chunkingConfig?.maxSize}
            onDirtyChange={setIsDirty}
            onSaveStatusChange={setSaveStatus}
            saveRef={saveRef}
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

  return (
    <>
      <Resource onContextMenu={handleEmptyContextMenu}>
        <Resource.Header
          icon={FileText}
          title={effectiveDocumentName}
          breadcrumbs={breadcrumbs}
          actions={[
            {
              text: createAction.label,
              icon: Plus,
              onSelect: createAction.onClick,
              onPrefetch: createAction.disabled ? undefined : prefetchChunkEditor,
              disabled: createAction.disabled,
              variant: 'primary',
            },
          ]}
        />
        <Resource.Options
          search={searchConfig}
          sort={sortConfig}
          filterTags={filterTags}
          filter={{ content: filterContent }}
        />
        <Resource.Table
          columns={CHUNK_COLUMNS}
          rows={chunkError ? EMPTY_CHUNK_ROWS : chunkRows}
          emptyState={
            chunkError ? (
              <ChunkLoadError message={chunkError} kind={initialError ? 'load' : 'search'} />
            ) : isImageWithNothingToIndex ? (
              <EmptyState
                graphic={<FileX className='size-[24px] text-[var(--text-icon)]' />}
                title='Nothing to index'
                description='This image holds no searchable information, such as a logo or an icon.'
              />
            ) : undefined
          }
          selectable={chunkError ? undefined : selectableConfig}
          onRowClick={isCompleted ? handleChunkClick : undefined}
          onRowHover={isCompleted ? prefetchChunkEditor : undefined}
          onRowContextMenu={isCompleted ? handleChunkContextMenu : undefined}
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
        isOpen={chunkToDelete !== null}
        onClose={handleCloseDeleteModal}
      />

      <ActionBar
        className={tablePagination ? 'bottom-[max(72px,env(safe-area-inset-bottom))]' : undefined}
        selectedCount={selectedChunks.size}
        onEnable={disabledCount > 0 && !isConnectorDocument ? handleBulkEnable : undefined}
        onDisable={enabledCount > 0 && !isConnectorDocument ? handleBulkDisable : undefined}
        onDelete={!isConnectorDocument ? handleBulkDelete : undefined}
        enabledCount={enabledCount}
        disabledCount={disabledCount}
        isLoading={isBulkOperating}
      />

      <ChipConfirmModal
        open={showDeleteDocumentDialog}
        onOpenChange={setShowDeleteDocumentDialog}
        srTitle='Delete Document'
        title='Delete Document'
        text={[
          'Are you sure you want to delete ',
          { text: effectiveDocumentName, bold: true },
          '? ',
          {
            text: `This will permanently delete the document and all ${documentData?.chunkCount ?? 0} chunk${documentData?.chunkCount === 1 ? '' : 's'} within it.`,
            error: true,
          },
          ' ',
          documentData?.connectorId
            ? {
                text: 'This document is synced from a connector. Deleting it will permanently exclude it from future syncs. To temporarily hide it from search, disable it instead.',
                error: true,
              }
            : 'This action cannot be undone.',
        ]}
        confirm={{
          label: 'Delete Document',
          onClick: handleDeleteDocument,
          pending: isDeletingDocument,
          pendingLabel: 'Deleting...',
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
                const url = `/workspace/${workspaceId}/knowledge/${knowledgeBaseId}/${documentId}?chunk=${contextMenuChunk.id}`
                window.open(url, '_blank')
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
            ? () => {
                navigator.clipboard.writeText(contextMenuChunk.content)
              }
            : undefined
        }
        onToggleEnabled={
          contextMenuChunk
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
          contextMenuChunk
            ? selectedChunks.size > 1
              ? handleBulkDelete
              : () => handleDeleteChunk(contextMenuChunk.id)
            : undefined
        }
        onAddChunk={handleNewChunk}
        disableToggleEnabled={!userPermissions.canEdit || isConnectorDocument}
        disableDelete={!userPermissions.canEdit || isConnectorDocument}
        disableEdit={!userPermissions.canEdit || isConnectorDocument}
        disableAddChunk={
          !userPermissions.canEdit ||
          documentData?.processingStatus === 'failed' ||
          isConnectorDocument
        }
        isConnectorDocument={isConnectorDocument}
      />
    </>
  )
}
