'use client'

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  cellIconNodeClass,
  Chip,
  ChipConfirmModal,
  chipContentGap,
  chipContentLabelClass,
  ChipDatePicker,
  ChipDropdown,
  type ChipDropdownOption,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalHeader,
  cn,
  FloatingTooltip,
  isTextClipped,
  Spinner,
  toast,
  Tooltip,
  useFloatingTooltip,
} from '@sim/emcn'
import { FileText, OperatorGlyph, Pencil, Plus, TagIcon, Trash, Upload, X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { formatCount, formatDate } from '@sim/utils/formatting'
import { generateId } from '@sim/utils/id'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState, useQueryStates } from 'nuqs'
import { useKnowledgeConnectorAccess } from '@/components/access-requests/use-knowledge-connector-access'
import { EmptyState } from '@/components/empty-state/empty-state'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { BulkDocumentFilter } from '@/lib/api/contracts/knowledge'
import { ALL_TAG_SLOTS, type AllTagSlot, getFieldTypeForSlot } from '@/lib/knowledge/constants'
import {
  type DocumentSortField,
  getDocumentIndexingStatus,
  type SortOrder,
} from '@/lib/knowledge/documents/types'
import { type FilterFieldType, getOperatorsForFieldType } from '@/lib/knowledge/filters/types'
import type { DocumentData } from '@/lib/knowledge/types'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'
import {
  folderBreadcrumbItems,
  FOLDERED_RESOURCE_HEADERS,
  folderedResourceListHref,
  useFolderAncestors,
} from '@/app/workspace/[workspaceId]/components/folders'
import { FloatingOverflowText } from '@/app/workspace/[workspaceId]/components/resource/components/floating-overflow-text'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import type {
  FilterTag,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import {
  FILTER_SECTION_LABEL_CLASS,
  ResourceFilterSection,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { StatusText } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import type {
  ResourceCell,
  ResourceRow,
  SelectableConfig,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { resourceListState } from '@/app/workspace/[workspaceId]/components/resource/resource-list-state'
import { copyRecordId } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SearchHighlight } from '@/app/workspace/[workspaceId]/components/search-highlight/search-highlight'
import { DocumentTagsModal } from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/components'
import {
  AddConnectorModal,
  AddDocumentsModal,
  BaseTagsModal,
  ConnectorsSection,
  DocumentContextMenu,
  KnowledgeSelectionActions,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components'
import { DOCUMENT_COLUMNS } from '@/app/workspace/[workspaceId]/knowledge/[id]/document-columns'
import {
  addConnectorParam,
  documentFiltersParsers,
  documentFiltersUrlKeys,
  kbDocumentSortParams,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/search-params'
import {
  DeleteKnowledgeBaseModal,
  EditKnowledgeBaseModal,
} from '@/app/workspace/[workspaceId]/knowledge/components'
import { canDeleteKnowledgeBase } from '@/app/workspace/[workspaceId]/knowledge/permissions'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { BrandIcon } from '@/blocks/brand-icon'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import {
  hasProcessingDocuments,
  useKnowledgeBase,
  useKnowledgeBaseDocuments,
} from '@/hooks/kb/use-knowledge'
import {
  type TagDefinition,
  useKnowledgeBaseTagDefinitions,
} from '@/hooks/kb/use-knowledge-base-tag-definitions'
import type { ConnectorData } from '@/hooks/queries/kb/connectors'
import {
  isConnectorSyncingOrPending,
  useConnectorList,
  useRestorableConnectorList,
} from '@/hooks/queries/kb/connectors'
import type { DocumentTagFilter } from '@/hooks/queries/kb/knowledge'
import {
  useBulkDocumentOperation,
  useDeleteDocument,
  useDeleteKnowledgeBase,
  useUpdateDocument,
  useUpdateKnowledgeBase,
} from '@/hooks/queries/kb/knowledge'
import { useCaptureWhenReady } from '@/hooks/use-capture-when-ready'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { useLegacySearchParam } from '@/hooks/use-legacy-search-param'
import { useOAuthReturnForKBConnectors } from '@/hooks/use-oauth-return'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useUrlSort } from '@/hooks/use-url-sort'

const logger = createLogger('KnowledgeBase')

const DOCUMENTS_PER_PAGE = 50

/** Stable identity so an absent connector list does not re-fire list-dependent effects. */
const EMPTY_CONNECTORS: ConnectorData[] = []

/** Cadence while a document is still indexing — its own status is what moves. */
const PROCESSING_POLL_INTERVAL_MS = 3000

/** Slower cadence while only a connector sync is running: rows arrive in batches. */
const CONNECTOR_SYNC_DOCUMENT_POLL_INTERVAL_MS = 5000

const STATUS_FILTER_OPTIONS: ChipDropdownOption[] = [
  { value: 'all', label: 'All' },
  { value: 'enabled', label: 'Enabled' },
  { value: 'disabled', label: 'Disabled' },
]

interface KnowledgeBaseProps {
  id: string
  knowledgeBaseName?: string
  workspaceId?: string
  /**
   * Rendered as a chat resource tab: no page header and no page actions, as the table does. The
   * tab row carries the knowledge base's commands.
   */
  embedded?: boolean
}

/** A document's indexing state as {@link StatusText}: processing moves, a failure needs a look. */
function DocumentStatusText({ doc }: { doc: DocumentData }) {
  const status = getDocumentIndexingStatus(doc)
  const label =
    status === 'completed'
      ? doc.enabled
        ? 'Enabled'
        : 'Disabled'
      : (DOCUMENT_STATUS_LABELS[status] ?? 'Unknown')
  const tone = status === 'processing' ? 'active' : status === 'failed' ? 'failed' : 'settled'
  return <StatusText tone={tone}>{label}</StatusText>
}

const DOCUMENT_STATUS_LABELS: Partial<Record<string, string>> = {
  pending: 'Pending',
  processing: 'Processing',
  skipped: 'Skipped',
  failed: 'Failed',
}

interface TagValue {
  slot: AllTagSlot
  displayName: string
  value: string
}

/**
 * Tags cell for the documents table. Shows the joined tag values inline and
 * reveals the full `name: value` breakdown only when the inline text is
 * actually clipped — an un-truncated cell already says everything the tooltip
 * would.
 */
function DocumentTagsCell({ tags }: { tags: TagValue[] }) {
  const { state, handlers } = useFloatingTooltip(isTextClipped)

  return (
    <>
      <span
        role='presentation'
        className='block max-w-full truncate text-caption text-[var(--text-muted)]'
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        {...handlers}
      >
        {tags.map((tag) => tag.value).join(', ')}
      </span>
      <FloatingTooltip state={state} className='max-w-[240px]'>
        <div className='flex flex-col gap-0.5'>
          {tags.map((tag) => (
            <div key={tag.slot} className='truncate text-caption'>
              <span className='opacity-70'>{tag.displayName}:</span> {tag.value}
            </div>
          ))}
        </div>
      </FloatingTooltip>
    </>
  )
}

/**
 * Computes tag values for a document
 */
function getDocumentTags(doc: DocumentData, definitions: TagDefinition[]): TagValue[] {
  const result: TagValue[] = []
  const defsBySlot = new Map(definitions.map((d) => [d.tagSlot, d]))

  for (const slot of ALL_TAG_SLOTS) {
    const raw = doc[slot]
    if (raw == null) continue

    const def = defsBySlot.get(slot)
    const fieldType = def?.fieldType || getFieldTypeForSlot(slot) || 'text'

    let value: string
    if (fieldType === 'date') {
      const date = new Date(raw as string)
      value = Number.isNaN(date.getTime()) ? String(raw) : formatDate(date)
    } else if (fieldType === 'boolean') {
      value = raw ? 'Yes' : 'No'
    } else if (fieldType === 'number' && typeof raw === 'number') {
      value = formatCount(raw)
    } else {
      value = String(raw)
    }

    if (value) {
      result.push({ slot, displayName: def?.displayName || slot, value })
    }
  }

  return result
}

export function KnowledgeBase({
  id,
  knowledgeBaseName: passedKnowledgeBaseName,
  workspaceId: propWorkspaceId,
  embedded,
}: KnowledgeBaseProps) {
  const params = useParams()
  const workspaceId = propWorkspaceId || (params.workspaceId as string)
  const router = useRouter()
  const [addConnectorType, setAddConnectorType] = useQueryState(
    addConnectorParam.key,
    addConnectorParam.parser
  )
  useCaptureWhenReady(
    'knowledge_base_opened',
    { knowledge_base_id: id, knowledge_base_name: passedKnowledgeBaseName ?? 'Unknown' },
    id
  )

  useOAuthReturnForKBConnectors(id)
  const userPermissions = useUserPermissionsContext()
  const { isCapabilityAllowed } = usePermissionConfig()
  const { hasChoices: canAddConnector } = useKnowledgeConnectorAccess({
    scope: { kind: 'workspace', workspaceId },
    enabled: userPermissions.hasEditRole,
  })
  const canUploadDocuments = isCapabilityAllowed('knowledge.upload')

  const { mutate: updateDocumentMutation, mutateAsync: updateDocumentAsync } = useUpdateDocument()
  const { mutateAsync: deleteDocument } = useDeleteDocument()
  const { mutateAsync: deleteKnowledgeBase, isPending: isDeleting } = useDeleteKnowledgeBase()
  const { mutateAsync: updateKnowledgeBaseMutation } = useUpdateKnowledgeBase()

  const kbRename = useInlineRename({
    onSave: (kbId, name) =>
      updateKnowledgeBaseMutation({ knowledgeBaseId: kbId, updates: { name } }),
  })
  const { mutate: bulkDocumentMutation, isPending: isBulkOperating } = useBulkDocumentOperation()

  const [showTagsModal, setShowTagsModal] = useState(false)
  const [tagFilterEntries, setTagFilterEntries] = useState<
    {
      id: string
      tagName: string
      tagSlot: string
      fieldType: FilterFieldType
      operator: string
      value: string
      valueTo: string
    }[]
  >([])

  const activeTagFilters: DocumentTagFilter[] = useMemo(
    () =>
      tagFilterEntries.reduce<DocumentTagFilter[]>((acc, f) => {
        if (!f.tagSlot || !f.value.trim()) return acc
        // A `between` filter only applies once both bounds are set. Sending it
        // with just the lower bound would be rejected at the API boundary and
        // break the whole list while the user is still entering the range.
        if (f.operator === 'between' && !f.valueTo.trim()) return acc
        acc.push({
          tagSlot: f.tagSlot,
          fieldType: f.fieldType,
          operator: f.operator,
          value: f.value,
          ...(f.operator === 'between' ? { valueTo: f.valueTo } : {}),
        })
        return acc
      }, []),
    [tagFilterEntries]
  )

  const [selectedDocuments, setSelectedDocuments] = useState<Set<string>>(() => new Set())
  const [isSelectAllMode, setIsSelectAllMode] = useState(false)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [showAddDocumentsModal, setShowAddDocumentsModal] = useState(false)
  const [showDeleteDocumentModal, setShowDeleteDocumentModal] = useState(false)
  const [documentToDelete, setDocumentToDelete] = useState<string | null>(null)
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false)
  const [showConnectorsModal, setShowConnectorsModal] = useState(false)
  useLegacySearchParam({ enabled: !embedded })
  const [{ search: searchQuery, enabled: enabledFilter, page: currentPage }, setDocumentFilters] =
    useQueryStates(documentFiltersParsers, documentFiltersUrlKeys)

  /** Page 1 is the group's default, so it strips from the URL rather than lingering as `?page=1`. */
  const setCurrentPage = useCallback(
    (page: number) => void setDocumentFilters({ page }),
    [setDocumentFilters]
  )

  /**
   * The input is controlled directly by the instant nuqs value; only the URL
   * write is debounced. The document query below reads a debounced value so it
   * doesn't refetch on every keystroke. Changing the search resets pagination.
   */
  const handleSearchChange = useDebouncedSearchSetter((value, options) => {
    void setDocumentFilters({ search: value, page: 1 }, options)
  })
  const debouncedSearchQuery = useDebounce(searchQuery, SEARCH_DEBOUNCE_MS)
  /** Raw URL value drives the input; matching/highlighting always sees it trimmed. */
  const highlightQuery = searchQuery.trim()

  const {
    sort: sortColumn,
    dir: sortDirection,
    activeSort,
    onSort: onSortColumn,
    onClear: onClearSort,
  } = useUrlSort(kbDocumentSortParams, documentFiltersUrlKeys)

  /**
   * A selection belongs to the rows it was made from, so changing what the
   * list shows drops it. The raw and debounced search both count: a selection
   * made in between would be of rows about to be replaced.
   */
  const listView = JSON.stringify([
    id,
    searchQuery.trim(),
    debouncedSearchQuery.trim(),
    enabledFilter,
    activeTagFilters,
    currentPage,
    sortColumn,
    sortDirection,
  ])
  const [selectionView, setSelectionView] = useState(listView)
  if (selectionView !== listView) {
    setSelectionView(listView)
    setSelectedDocuments(new Set())
    setIsSelectAllMode(false)
    setShowBulkDeleteModal(false)
  }
  const bulkFilter: BulkDocumentFilter = {
    enabledFilter,
    search: debouncedSearchQuery.trim(),
    tagFilters: activeTagFilters,
  }

  const setEnabledFilter = useCallback(
    (value: 'all' | 'enabled' | 'disabled') => {
      void setDocumentFilters({ enabled: value, page: 1 })
    },
    [setDocumentFilters]
  )

  const [contextMenuDocumentId, setContextMenuDocumentId] = useState<string | null>(null)
  const [showDescriptionModal, setShowDescriptionModal] = useState(false)
  const [showDocumentTagsModal, setShowDocumentTagsModal] = useState(false)
  const [documentForTagsId, setDocumentForTagsId] = useState<string | null>(null)
  const showAddConnectorModal = addConnectorType != null
  const updateAddConnectorParam = useCallback(
    (value: string | null) => {
      void setAddConnectorType(value, { history: 'replace', scroll: false })
    },
    [setAddConnectorType]
  )
  const setShowAddConnectorModal = useCallback(
    (open: boolean) => updateAddConnectorParam(open ? '' : null),
    [updateAddConnectorParam]
  )

  const {
    isOpen: isContextMenuOpen,
    position: contextMenuPosition,
    handleContextMenu: baseHandleContextMenu,
    closeMenu: closeContextMenu,
  } = useContextMenu()

  const {
    knowledgeBase,
    error: knowledgeBaseError,
    isNotFound: isKnowledgeBaseNotFound,
    isFetching: isFetchingKnowledgeBase,
    refresh: refreshKnowledgeBase,
  } = useKnowledgeBase(id)
  const canDeleteBase = canDeleteKnowledgeBase(knowledgeBase, userPermissions)
  const showDeleteBase = canDeleteKnowledgeBase(knowledgeBase, {
    canEdit: userPermissions.hasEditRole,
    canAdmin: userPermissions.hasAdminRole,
  })
  const { editPausedReason } = userPermissions
  const editPaused = useMemo(
    () => ({ disabled: Boolean(editPausedReason), disabledReason: editPausedReason }),
    [editPausedReason]
  )

  const connectorsQuery = useConnectorList(id)
  const restorableConnectorsQuery = useRestorableConnectorList(id)
  const { isLoading: isLoadingConnectors, isFetching: isFetchingConnectors } = connectorsQuery
  const { isFetching: isFetchingRestorable } = restorableConnectorsQuery
  const connectorsBlocked =
    isBlockingQueryError(connectorsQuery) || isBlockingQueryError(restorableConnectorsQuery)
  const connectorsError = connectorsQuery.error ?? restorableConnectorsQuery.error
  const connectors = (connectorsBlocked ? undefined : connectorsQuery.data) ?? EMPTY_CONNECTORS
  const restorableConnectors =
    (connectorsBlocked ? undefined : restorableConnectorsQuery.data) ?? EMPTY_CONNECTORS
  /** A connector moving between the lists can leave both empty until the slower one refetches. */
  const isSettlingConnectors =
    connectors.length === 0 &&
    restorableConnectors.length === 0 &&
    (isFetchingConnectors || isFetchingRestorable)
  const hasSyncingConnectors = connectors.some(isConnectorSyncingOrPending)
  const hasSyncingConnectorsRef = useRef(hasSyncingConnectors)
  hasSyncingConnectorsRef.current = hasSyncingConnectors

  const {
    documents,
    pagination,
    isLoading: isLoadingDocuments,
    isFetching: isFetchingDocuments,
    isPlaceholderData: isPlaceholderDocuments,
    error: documentsError,
    updateDocument,
    refreshDocuments,
  } = useKnowledgeBaseDocuments(id, {
    search: debouncedSearchQuery.trim() || undefined,
    limit: DOCUMENTS_PER_PAGE,
    offset: (currentPage - 1) * DOCUMENTS_PER_PAGE,
    sortBy: sortColumn as DocumentSortField,
    sortOrder: sortDirection as SortOrder,
    // rq-lint-allow: ends when each document settles or is processingStalled (a run Trigger.dev accepted has no TTL, so that one polls until it settles); a sync ends when the scheduler reclaims its lease
    refetchInterval: (data) => {
      if (isDeleting) return false
      if (hasProcessingDocuments(data?.documents ?? [])) return PROCESSING_POLL_INTERVAL_MS
      if (hasSyncingConnectorsRef.current) return CONNECTOR_SYNC_DOCUMENT_POLL_INTERVAL_MS
      return false
    },
    enabledFilter: enabledFilter,
    tagFilters: activeTagFilters.length > 0 ? activeTagFilters : undefined,
  })

  const documentRename = useInlineRename({
    onSave: async (documentId, filename) => {
      try {
        await updateDocumentAsync({ knowledgeBaseId: id, documentId, updates: { filename } })
      } catch (renameError) {
        toastError("Couldn't rename document", renameError)
        throw renameError
      }
      updateDocument(documentId, { filename })
    },
  })

  const { tagDefinitions } = useKnowledgeBaseTagDefinitions(id)

  /**
   * The id, not the row: the document list polls every few seconds while anything is
   * processing, so a menu holding the row it opened on would offer actions against a status
   * that has since moved on.
   */
  const contextMenuDocument = contextMenuDocumentId
    ? (documents.find((doc) => doc.id === contextMenuDocumentId) ?? null)
    : null
  const contextMenuStatus = contextMenuDocument
    ? getDocumentIndexingStatus(contextMenuDocument)
    : undefined

  const prevHadSyncingRef = useRef(false)
  useEffect(() => {
    if (prevHadSyncingRef.current && !hasSyncingConnectors) {
      refreshKnowledgeBase()
      refreshDocuments()
    }
    prevHadSyncingRef.current = hasSyncingConnectors
  }, [hasSyncingConnectors, refreshKnowledgeBase, refreshDocuments])

  const knowledgeBaseName = knowledgeBase?.name || passedKnowledgeBaseName || 'Knowledge base'
  /**
   * The base's own folder trail, so the header reads `Knowledge Base / Research / Papers`
   * exactly as the list does one level up.
   */
  const { ancestors: folderChain, foldersSettled } = useFolderAncestors({
    resourceType: 'knowledge_base',
    workspaceId,
    folderId: knowledgeBase?.folderId,
  })
  /** The trail lands in one piece: the leaf waits for the base and for its folder chain. */
  const trailReady = knowledgeBase != null && (knowledgeBase.folderId == null || foldersSettled)

  const handleNavigateToFolder = useCallback(
    (folderId: string | null) => {
      router.push(folderedResourceListHref('knowledge_base', workspaceId, folderId))
    },
    [router, workspaceId]
  )

  const totalPages = Math.ceil(pagination.total / pagination.limit)

  const handleToggleEnabled = (docId: string) => {
    const document = documents.find((doc) => doc.id === docId)
    if (!document) return

    const newEnabled = !document.enabled

    updateDocument(docId, { enabled: newEnabled })

    updateDocumentMutation(
      {
        knowledgeBaseId: id,
        documentId: docId,
        updates: { enabled: newEnabled },
      },
      {
        onError: () => {
          updateDocument(docId, { enabled: !newEnabled })
        },
      }
    )
  }

  const handleRetryDocument = (docId: string) => {
    updateDocument(docId, {
      processingStatus: 'pending',
      processingStalled: false,
      processingError: null,
      processingStartedAt: null,
      processingCompletedAt: null,
    })

    updateDocumentMutation(
      {
        knowledgeBaseId: id,
        documentId: docId,
        updates: { retryProcessing: true },
      },
      {
        onSuccess: () => {
          logger.info(`Document retry initiated successfully for: ${docId}`)
        },
        onError: (err) => {
          logger.error('Error retrying document:', err)
          updateDocument(docId, {
            processingStatus: 'failed',
            processingError: getErrorMessage(err, "Couldn't retry processing. Try again."),
          })
        },
      }
    )
  }

  /**
   * Opens the document tags modal
   */
  const handleViewDocumentTags = (doc: DocumentData) => {
    setDocumentForTagsId(doc.id)
    setShowDocumentTagsModal(true)
  }

  /**
   * Opens the delete document confirmation modal
   */
  const handleDeleteDocument = (docId: string) => {
    setDocumentToDelete(docId)
    setShowDeleteDocumentModal(true)
  }

  /**
   * Confirms and executes the deletion of a single document
   */
  const confirmDeleteDocument = async () => {
    if (!documentToDelete) return
    await deleteDocument({ knowledgeBaseId: id, documentId: documentToDelete })
    setSelectedDocuments((prev) => {
      const newSet = new Set(prev)
      newSet.delete(documentToDelete)
      return newSet
    })
  }

  /**
   * Handles selecting/deselecting a document
   */
  const handleSelectDocument = (docId: string, checked: boolean) => {
    setIsSelectAllMode(false)
    setSelectedDocuments((prev) => {
      const newSet = new Set(prev)
      if (checked) {
        newSet.add(docId)
      } else {
        newSet.delete(docId)
      }
      return newSet
    })
  }

  /**
   * Handles selecting/deselecting all documents
   */
  const handleSelectAll = (checked: boolean) => {
    setIsSelectAllMode(false)
    setSelectedDocuments(new Set(checked ? documents.map((doc) => doc.id) : []))
  }

  const isAllSelected =
    documents.length > 0 && documents.every((doc) => selectedDocuments.has(doc.id))

  /**
   * Handles clicking on a document row to navigate to detail view
   */
  const handleDocumentClick = (docId: string) => {
    if (documentRename.editingId === docId) return
    const document = documents.find((doc) => doc.id === docId)
    if (document?.processingStatus !== 'completed') return
    const urlParams = new URLSearchParams({
      kbName: knowledgeBaseName,
      docName: document?.filename || 'Document',
    })
    router.push(`/workspace/${workspaceId}/knowledge/${id}/${docId}?${urlParams.toString()}`)
  }

  /** Returns the delete's promise, so the dialog shows a failure inline; then opens the base's folder. */
  const handleDeleteKnowledgeBase = async () => {
    if (!knowledgeBase || !canDeleteBase) return
    await deleteKnowledgeBase({ knowledgeBaseId: id })
    router.push(
      folderedResourceListHref('knowledge_base', workspaceId, knowledgeBase.folderId ?? null)
    )
  }

  const documentPendingDelete = documents.find((doc) => doc.id === documentToDelete)

  const handleAddDocuments = () => {
    setShowAddDocumentsModal(true)
  }

  useRegisterGlobalCommands(() => [
    { id: 'knowledge-base-new-documents', handler: () => setShowAddDocumentsModal(true) },
    { id: 'knowledge-base-new-connector', handler: () => setShowAddConnectorModal(true) },
    { id: 'knowledge-base-rename', handler: () => kbRename.startRename(id, knowledgeBaseName) },
    { id: 'knowledge-base-tags', handler: () => setShowTagsModal(true) },
    {
      id: 'knowledge-base-delete',
      handler: () => {
        if (!knowledgeBase) return
        if (!showDeleteBase) {
          toast.error("Couldn't delete knowledge base", {
            description: 'Only an admin can delete this knowledge base',
          })
          return
        }
        setShowDeleteDialog(true)
      },
    },
  ])

  /**
   * Handles bulk enabling of selected documents
   */
  const handleBulkEnable = () => {
    if (isSelectAllMode) {
      bulkDocumentMutation(
        {
          knowledgeBaseId: id,
          operation: 'enable',
          filter: bulkFilter,
        },
        {
          onSuccess: (result) => {
            logger.info(`Successfully enabled ${result.successCount} documents`)
            setSelectedDocuments(new Set())
            setIsSelectAllMode(false)
          },
        }
      )
      return
    }

    const documentsToEnable = documents.filter(
      (doc) => selectedDocuments.has(doc.id) && !doc.enabled
    )

    if (documentsToEnable.length === 0) return

    bulkDocumentMutation(
      {
        knowledgeBaseId: id,
        operation: 'enable',
        documentIds: documentsToEnable.map((doc) => doc.id),
      },
      {
        onSuccess: (result) => {
          result.updatedDocuments?.forEach((updatedDoc) => {
            updateDocument(updatedDoc.id, { enabled: updatedDoc.enabled })
          })
          logger.info(`Successfully enabled ${result.successCount} documents`)
          setSelectedDocuments(new Set())
        },
      }
    )
  }

  /**
   * Handles bulk disabling of selected documents
   */
  const handleBulkDisable = () => {
    if (isSelectAllMode) {
      bulkDocumentMutation(
        {
          knowledgeBaseId: id,
          operation: 'disable',
          filter: bulkFilter,
        },
        {
          onSuccess: (result) => {
            logger.info(`Successfully disabled ${result.successCount} documents`)
            setSelectedDocuments(new Set())
            setIsSelectAllMode(false)
          },
        }
      )
      return
    }

    const documentsToDisable = documents.filter(
      (doc) => selectedDocuments.has(doc.id) && doc.enabled
    )

    if (documentsToDisable.length === 0) return

    bulkDocumentMutation(
      {
        knowledgeBaseId: id,
        operation: 'disable',
        documentIds: documentsToDisable.map((doc) => doc.id),
      },
      {
        onSuccess: (result) => {
          result.updatedDocuments?.forEach((updatedDoc) => {
            updateDocument(updatedDoc.id, { enabled: updatedDoc.enabled })
          })
          logger.info(`Successfully disabled ${result.successCount} documents`)
          setSelectedDocuments(new Set())
        },
      }
    )
  }

  const handleBulkDelete = () => {
    if (selectedDocumentCount === 0) return
    setShowBulkDeleteModal(true)
  }

  const confirmBulkDelete = () => {
    if (isSelectAllMode) {
      bulkDocumentMutation(
        {
          knowledgeBaseId: id,
          operation: 'delete',
          filter: bulkFilter,
        },
        {
          onSuccess: (result) => {
            logger.info(`Successfully deleted ${result.successCount} documents`)
            setSelectedDocuments(new Set())
            setIsSelectAllMode(false)
          },
          onSettled: () => {
            setShowBulkDeleteModal(false)
          },
        }
      )
      return
    }

    const documentsToDelete = documents.filter((doc) => selectedDocuments.has(doc.id))

    if (documentsToDelete.length === 0) {
      setShowBulkDeleteModal(false)
      return
    }

    bulkDocumentMutation(
      {
        knowledgeBaseId: id,
        operation: 'delete',
        documentIds: documentsToDelete.map((doc) => doc.id),
      },
      {
        onSuccess: (result) => {
          logger.info(`Successfully deleted ${result.successCount} documents`)
          setSelectedDocuments(new Set())
        },
        onSettled: () => {
          setShowBulkDeleteModal(false)
        },
      }
    )
  }

  const selectedDocumentsList = documents.filter((doc) => selectedDocuments.has(doc.id))
  const enabledCount = isSelectAllMode
    ? enabledFilter === 'disabled'
      ? 0
      : pagination.total
    : selectedDocumentsList.filter((doc) => doc.enabled).length
  const disabledCount = isSelectAllMode
    ? enabledFilter === 'enabled'
      ? 0
      : pagination.total
    : selectedDocumentsList.filter((doc) => !doc.enabled).length
  const selectedDocumentCount = isSelectAllMode ? pagination.total : selectedDocumentsList.length

  const handleDocumentContextMenu = useCallback(
    (e: React.MouseEvent, docId: string) => {
      const doc = documents.find((d) => d.id === docId)
      if (!doc) return

      const isCurrentlySelected = selectedDocuments.has(doc.id)

      if (!isCurrentlySelected) {
        setIsSelectAllMode(false)
        setSelectedDocuments(new Set([doc.id]))
      }

      setContextMenuDocumentId(doc.id)
      baseHandleContextMenu(e)
    },
    [documents, selectedDocuments, baseHandleContextMenu]
  )

  /** Uploading is the only empty-space action, so a viewer who can't upload gets no menu. */
  const handleEmptyContextMenu = (e: React.MouseEvent) => {
    if (!userPermissions.hasEditRole || !canUploadDocuments) return
    setContextMenuDocumentId(null)
    baseHandleContextMenu(e)
  }

  const handleContextMenuClose = () => {
    closeContextMenu()
    setContextMenuDocumentId(null)
  }

  const breadcrumbs: BreadcrumbItem[] = useMemo(
    () =>
      folderBreadcrumbItems({
        rootLabel: FOLDERED_RESOURCE_HEADERS.knowledge_base.rootLabel,
        breadcrumbs: folderChain,
        onNavigate: handleNavigateToFolder,
        trailing: [
          {
            label: trailReady ? knowledgeBaseName : '…',
            editing: kbRename.editingId
              ? {
                  isEditing: true,
                  value: kbRename.editValue,
                  onChange: kbRename.setEditValue,
                  onSubmit: kbRename.submitRename,
                  onCancel: kbRename.cancelRename,
                  disabled: kbRename.isSaving,
                }
              : undefined,
          },
        ],
      }),
    [
      folderChain,
      handleNavigateToFolder,
      trailReady,
      knowledgeBaseName,
      kbRename.editingId,
      kbRename.editValue,
      kbRename.isSaving,
      kbRename.setEditValue,
      kbRename.submitRename,
      kbRename.cancelRename,
    ]
  )

  const trailActions: SettingsAction[] = useMemo(
    () => [
      ...(userPermissions.hasEditRole
        ? [
            {
              label: 'Rename',
              icon: Pencil,
              onSelect: () => kbRename.startRename(id, knowledgeBaseName),
              ...editPaused,
            },
            {
              label: 'Description',
              icon: FileText,
              onSelect: () => setShowDescriptionModal(true),
              ...editPaused,
            },
            {
              label: 'Tags',
              icon: TagIcon,
              onSelect: () => setShowTagsModal(true),
              ...editPaused,
            },
          ]
        : []),
      ...(showDeleteBase
        ? [
            {
              id: 'delete',
              label: 'Delete',
              icon: Trash,
              destructive: true,
              onSelect: () => setShowDeleteDialog(true),
              ...editPaused,
            },
          ]
        : []),
    ],
    [
      userPermissions.hasEditRole,
      editPaused,
      kbRename.startRename,
      id,
      knowledgeBaseName,
      showDeleteBase,
    ]
  )

  const pageActions: SettingsAction[] = useMemo(
    () => [
      ...(canAddConnector && userPermissions.hasEditRole && knowledgeBase
        ? [
            {
              label: 'Add source',
              icon: Plus,
              onSelect: () => setShowAddConnectorModal(true),
              ...editPaused,
            },
          ]
        : []),
      ...(canUploadDocuments && userPermissions.hasEditRole && knowledgeBase
        ? [
            {
              label: 'Upload documents',
              icon: Upload,
              onSelect: handleAddDocuments,
              ...editPaused,
            },
          ]
        : []),
    ],
    [
      canUploadDocuments,
      canAddConnector,
      userPermissions.hasEditRole,
      editPaused,
      knowledgeBase,
      setShowAddConnectorModal,
      handleAddDocuments,
    ]
  )

  const sortConfig: SortConfig = useMemo(
    () => ({
      options: [
        { id: 'filename', label: 'Name' },
        { id: 'fileSize', label: 'Size' },
        { id: 'tokenCount', label: 'Tokens' },
        { id: 'chunkCount', label: 'Chunks' },
        { id: 'uploadedAt', label: 'Uploaded' },
        { id: 'enabled', label: 'Status' },
      ],
      active: activeSort,
      /** Sorting (or clearing the sort) resets pagination to the first page. */
      onSort: (column, direction) => {
        onSortColumn(column, direction)
        setCurrentPage(1)
      },
      onClear: () => {
        onClearSort()
        setCurrentPage(1)
      },
    }),
    [activeSort, onSortColumn, onClearSort, setCurrentPage]
  )

  const filterContent = useMemo(
    () => (
      <AutoWidthPanel>
        <ResourceFilterSection label='Status'>
          <ChipDropdown
            aria-label='Status'
            options={STATUS_FILTER_OPTIONS}
            value={enabledFilter}
            onChange={(value) => {
              if (value !== 'all' && value !== 'enabled' && value !== 'disabled') return
              setEnabledFilter(value)
            }}
            align='start'
            fullWidth
          />
        </ResourceFilterSection>
        <TagFilterSection
          tagDefinitions={tagDefinitions}
          entries={tagFilterEntries}
          onChange={(entries) => {
            setTagFilterEntries(entries)
            setCurrentPage(1)
          }}
        />
        {(enabledFilter !== 'all' || tagFilterEntries.length > 0) && (
          <Chip
            fullWidth
            className='justify-center'
            onClick={() => {
              setTagFilterEntries([])
              setEnabledFilter('all')
            }}
          >
            Clear filters
          </Chip>
        )}
      </AutoWidthPanel>
    ),
    [enabledFilter, tagDefinitions, tagFilterEntries]
  )

  const connectorBadges =
    connectors.length > 0 || restorableConnectors.length > 0 ? (
      <>
        {connectors.map((connector) => {
          const def = CONNECTOR_META_REGISTRY[connector.connectorType]
          const ConnectorIcon = def?.icon
          const syncInFlight = isConnectorSyncingOrPending(connector)
          return (
            <Chip
              key={connector.id}
              onClick={() => setShowConnectorsModal(true)}
              className='max-w-[180px]'
              leftAdornment={
                <span className='relative flex size-3.5 shrink-0 items-center justify-center'>
                  {syncInFlight ? (
                    <Spinner />
                  ) : (
                    ConnectorIcon && <BrandIcon icon={ConnectorIcon} className='size-3.5' />
                  )}
                  {connector.status !== 'active' && !syncInFlight && (
                    <span
                      className={cn(
                        'absolute -top-0.5 -right-0.5 size-1.5 rounded-full border border-[var(--surface-2)]',
                        connector.status === 'error'
                          ? 'bg-[var(--text-error)]'
                          : connector.status === 'disabled'
                            ? 'bg-[var(--caution)]'
                            : 'bg-[var(--text-muted)]'
                      )}
                    />
                  )}
                </span>
              }
            >
              {def?.name || connector.connectorType}
            </Chip>
          )
        })}
        {restorableConnectors.length > 0 && (
          <Chip onClick={() => setShowConnectorsModal(true)}>Removed</Chip>
        )}
      </>
    ) : null

  const filterTags: FilterTag[] = useMemo(
    () => [
      ...(enabledFilter !== 'all'
        ? [
            {
              label: `Status: ${enabledFilter === 'enabled' ? 'Enabled' : 'Disabled'}`,
              onRemove: () => {
                setEnabledFilter('all')
              },
            },
          ]
        : []),
      ...tagFilterEntries.reduce<{ label: string; onRemove: () => void }[]>((acc, f) => {
        if (!f.tagSlot || !f.value.trim()) return acc
        acc.push({
          label: `${f.tagName}: ${f.value}`,
          onRemove: () => {
            const updated = tagFilterEntries.filter((e) => e.id !== f.id)
            setTagFilterEntries(updated)
            setCurrentPage(1)
          },
        })
        return acc
      }, []),
    ],
    [enabledFilter, tagFilterEntries]
  )

  /**
   * The empty line is for a base that holds no documents — not a search or a
   * filter that matched nothing, and not a page past the last one. Counts on the
   * server's `total` rather than the visible rows, because this list is paginated:
   * an empty page 2 is a paging position, not an empty base.
   *
   * The remaining gates mirror the workspace resource pages — the list must have
   * arrived, must not be serving the previous query key's rows, and must not have
   * failed. This list has no folders, so the folder arguments are omitted.
   */
  const listState = resourceListState({
    rowCount: pagination.total,
    isLoading: isLoadingDocuments,
    isPlaceholderData: isPlaceholderDocuments,
    error: documentsError,
    search: debouncedSearchQuery,
    filterCount: filterTags.length,
  })

  const selectableConfig: SelectableConfig = {
    selectedIds: selectedDocuments,
    onSelectRow: handleSelectDocument,
    onSelectAll: handleSelectAll,
    isAllSelected,
    disabled: isPlaceholderDocuments || !userPermissions.canEdit,
    disabledReason: userPermissions.editPausedReason,
  }

  const documentRows: ResourceRow[] = useMemo(
    () =>
      documents.map((doc) => {
        const ConnectorIcon = doc.connectorType
          ? CONNECTOR_META_REGISTRY[doc.connectorType]?.icon
          : null
        const DocIcon = ConnectorIcon || getDocumentIcon(doc.mimeType, doc.filename)

        const tags = getDocumentTags(doc, tagDefinitions)

        const statusCell: ResourceCell =
          doc.processingStatus === 'failed' && doc.processingError
            ? {
                content: (
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <div className='cursor-help'>
                        <DocumentStatusText doc={doc} />
                      </div>
                    </Tooltip.Trigger>
                    <Tooltip.Content className='max-w-xs'>{doc.processingError}</Tooltip.Content>
                  </Tooltip.Root>
                ),
              }
            : { content: <DocumentStatusText doc={doc} /> }

        const tagsCell: ResourceCell =
          tags.length === 0 ? { label: null } : { content: <DocumentTagsCell tags={tags} /> }

        return {
          id: doc.id,
          cells: {
            name: {
              content: (
                <span className={cn('flex min-w-0 items-center', chipContentGap)}>
                  <span className={cellIconNodeClass}>
                    <DocIcon className='size-3.5' />
                  </span>
                  <FloatingOverflowText
                    label={doc.filename}
                    className={cn('block', chipContentLabelClass, 'text-control')}
                  >
                    <SearchHighlight text={doc.filename} searchQuery={highlightQuery} />
                  </FloatingOverflowText>
                </span>
              ),
            },
            size: { label: formatFileSize(doc.fileSize) },
            tokens: {
              label: doc.processingStatus === 'completed' ? formatCount(doc.tokenCount) : null,
            },
            chunks: {
              label: doc.processingStatus === 'completed' ? formatCount(doc.chunkCount) : null,
            },
            uploaded: timeCell(doc.uploadedAt),
            status: statusCell,
            tags: tagsCell,
          },
        }
      }),
    [documents, tagDefinitions, highlightQuery]
  )

  /** Rename is layered over the built rows so a keystroke in the field doesn't rebuild every row. */
  const rows: ResourceRow[] = useMemo(() => {
    if (!documentRename.editingId) return documentRows
    return documentRows.map((row) =>
      row.id === documentRename.editingId
        ? {
            ...row,
            cells: {
              ...row.cells,
              name: {
                ...row.cells.name,
                editing: {
                  value: documentRename.editValue,
                  onChange: documentRename.setEditValue,
                  onSubmit: documentRename.submitRename,
                  onCancel: documentRename.cancelRename,
                  disabled: documentRename.isSaving,
                },
              },
            },
          }
        : row
    )
  }, [
    documentRows,
    documentRename.editingId,
    documentRename.editValue,
    documentRename.isSaving,
    documentRename.setEditValue,
    documentRename.submitRename,
    documentRename.cancelRename,
  ])

  if (isKnowledgeBaseNotFound) {
    return embedded ? (
      <EmptyState title='Knowledge base not found' />
    ) : (
      <ErrorShell title='Knowledge base not found' />
    )
  }

  return (
    <>
      <Resource onContextMenu={handleEmptyContextMenu}>
        {!embedded && <Resource.Header breadcrumbs={breadcrumbs} trailActions={trailActions} />}
        <Resource.Options
          inert={!knowledgeBase}
          search={{
            value: searchQuery,
            onChange: handleSearchChange,
            placeholder: 'Search documents…',
          }}
          sort={sortConfig}
          filter={filterContent ? { content: filterContent } : undefined}
          filterTags={filterTags}
          aside={connectorBadges}
          selection={
            <KnowledgeSelectionActions
              selectedCount={selectedDocumentsList.length}
              onEnable={disabledCount > 0 ? handleBulkEnable : undefined}
              onDisable={enabledCount > 0 ? handleBulkDisable : undefined}
              onDelete={handleBulkDelete}
              enabledCount={enabledCount}
              disabledCount={disabledCount}
              isLoading={isBulkOperating}
              totalCount={pagination.total}
              isAllPageSelected={isAllSelected}
              isAllSelected={isSelectAllMode}
              onSelectAll={isPlaceholderDocuments ? undefined : () => setIsSelectAllMode(true)}
              onClearSelectAll={() => {
                setIsSelectAllMode(false)
                setSelectedDocuments(new Set())
              }}
            />
          }
          actions={embedded ? undefined : pageActions}
        />
        {knowledgeBaseError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(knowledgeBaseError, "Couldn't load knowledge base")}
            isRetrying={isFetchingKnowledgeBase}
            onRetry={() => void refreshKnowledgeBase()}
          />
        )}
        {connectorsError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(connectorsError, "Couldn't load connected sources")}
            isRetrying={isFetchingConnectors || isFetchingRestorable}
            onRetry={() => {
              void connectorsQuery.refetch()
              void restorableConnectorsQuery.refetch()
            }}
          />
        )}
        {documentsError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(documentsError, "Couldn't load documents")}
            isRetrying={isFetchingDocuments}
            onRetry={() => void refreshDocuments()}
          />
        )}
        <Resource.Table
          columns={DOCUMENT_COLUMNS}
          rows={rows}
          emptyState={
            listState === 'empty' ? (
              'No documents yet'
            ) : listState === 'no-results' ? (
              <ResourceNoResults
                noun='documents'
                search={debouncedSearchQuery}
                filterCount={filterTags.length}
                onClear={() => {
                  setTagFilterEntries([])
                  void setDocumentFilters({ search: '', enabled: 'all', page: 1 })
                }}
              />
            ) : undefined
          }
          selectable={userPermissions.hasEditRole ? selectableConfig : undefined}
          onRowClick={handleDocumentClick}
          onRowContextMenu={handleDocumentContextMenu}
          pagination={{
            currentPage,
            totalPages,
            onPageChange: (page) => setCurrentPage(page),
          }}
        />
      </Resource>

      <BaseTagsModal open={showTagsModal} onOpenChange={setShowTagsModal} knowledgeBaseId={id} />

      <DeleteKnowledgeBaseModal
        isOpen={showDeleteDialog}
        onClose={() => setShowDeleteDialog(false)}
        onConfirm={handleDeleteKnowledgeBase}
        isDeleting={isDeleting}
        knowledgeBaseName={knowledgeBaseName}
      />

      <ChipConfirmModal
        open={showDeleteDocumentModal}
        onOpenChange={(open) => {
          setShowDeleteDocumentModal(open)
          if (!open) setDocumentToDelete(null)
        }}
        title={`Delete ${documentPendingDelete?.filename ?? 'document'}`}
        text={
          documentPendingDelete?.connectorId
            ? 'It is excluded from search and future syncs. To only hide it from search, disable it instead'
            : 'This cannot be undone'
        }
        confirm={{
          label: 'Delete',
          onClick: confirmDeleteDocument,
          pendingLabel: 'Deleting…',
        }}
      />

      <ChipConfirmModal
        open={showBulkDeleteModal}
        onOpenChange={setShowBulkDeleteModal}
        title={
          selectedDocumentCount === 1
            ? `Delete ${selectedDocumentsList[0]?.filename ?? 'document'}`
            : `Delete ${selectedDocumentCount} documents`
        }
        text={
          isSelectAllMode || selectedDocumentsList.some((doc) => doc.connectorId)
            ? 'Synced documents are excluded from future syncs. Other documents cannot be recovered'
            : 'This cannot be undone'
        }
        confirm={{
          label: 'Delete',
          onClick: confirmBulkDelete,
          pending: isBulkOperating,
          pendingLabel: 'Deleting…',
        }}
      />

      <AddDocumentsModal
        open={showAddDocumentsModal}
        onOpenChange={setShowAddDocumentsModal}
        knowledgeBaseId={id}
      />

      {showAddConnectorModal && canAddConnector && userPermissions.hasEditRole && knowledgeBase && (
        <AddConnectorModal
          open
          onOpenChange={setShowAddConnectorModal}
          onConnectorTypeChange={updateAddConnectorParam}
          knowledgeBaseId={id}
          initialConnectorType={addConnectorType || undefined}
          isSearchIndex={knowledgeBase?.isSearchIndex}
        />
      )}

      {knowledgeBase && (
        <EditKnowledgeBaseModal
          open={showDescriptionModal}
          onOpenChange={setShowDescriptionModal}
          knowledgeBaseId={id}
          initialDescription={knowledgeBase.description ?? ''}
          chunkingConfig={knowledgeBase.chunkingConfig}
          onSave={(knowledgeBaseId, description) =>
            updateKnowledgeBaseMutation({ knowledgeBaseId, updates: { description } }).then(
              () => undefined
            )
          }
        />
      )}

      {documentForTagsId && (
        <DocumentTagsModal
          open={showDocumentTagsModal}
          onOpenChange={setShowDocumentTagsModal}
          knowledgeBaseId={id}
          documentId={documentForTagsId}
          documentData={documents.find((doc) => doc.id === documentForTagsId) ?? null}
          onDocumentUpdate={(updates) => updateDocument(documentForTagsId, updates)}
        />
      )}

      <ChipModal
        open={showConnectorsModal}
        onOpenChange={setShowConnectorsModal}
        srTitle='Connected sources'
      >
        <ChipModalHeader onClose={() => setShowConnectorsModal(false)}>
          Connected sources
        </ChipModalHeader>
        <ChipModalBody>
          <ConnectorsSection
            workspaceId={workspaceId}
            knowledgeBaseId={id}
            connectors={connectors}
            restorableConnectors={restorableConnectors}
            isSearchIndex={knowledgeBase?.isSearchIndex}
            isLoading={isLoadingConnectors || isSettlingConnectors}
            loadFailed={Boolean(connectorsError)}
            canEdit={userPermissions.hasEditRole}
            editPausedReason={editPausedReason}
            className='mt-0'
          />
        </ChipModalBody>
      </ChipModal>

      <DocumentContextMenu
        isOpen={isContextMenuOpen}
        position={contextMenuPosition}
        onClose={handleContextMenuClose}
        hasDocument={contextMenuDocument !== null}
        isDocumentEnabled={contextMenuDocument?.enabled ?? true}
        selectedCount={selectedDocumentCount}
        enabledCount={enabledCount}
        disabledCount={disabledCount}
        hasExactToggleCount={!isSelectAllMode || enabledFilter !== 'all'}
        onOpenInNewTab={
          contextMenuDocument && selectedDocumentCount === 1
            ? () => {
                const urlParams = new URLSearchParams({
                  kbName: knowledgeBaseName,
                  docName: contextMenuDocument.filename || 'Document',
                })
                window.open(
                  `/workspace/${workspaceId}/knowledge/${id}/${contextMenuDocument.id}?${urlParams.toString()}`,
                  '_blank'
                )
              }
            : undefined
        }
        onCopyId={
          contextMenuDocument && selectedDocumentCount === 1
            ? () => copyRecordId(contextMenuDocument.id)
            : undefined
        }
        onOpenSource={
          contextMenuDocument?.sourceUrl && selectedDocumentCount === 1
            ? () => window.open(contextMenuDocument.sourceUrl!, '_blank', 'noopener,noreferrer')
            : undefined
        }
        onRename={
          contextMenuDocument && userPermissions.hasEditRole
            ? () => documentRename.startRename(contextMenuDocument.id, contextMenuDocument.filename)
            : undefined
        }
        onToggleEnabled={
          contextMenuDocument && userPermissions.hasEditRole
            ? selectedDocumentCount > 1
              ? () => {
                  if (disabledCount > 0) {
                    handleBulkEnable()
                  } else {
                    handleBulkDisable()
                  }
                }
              : () => handleToggleEnabled(contextMenuDocument.id)
            : undefined
        }
        onViewTags={
          contextMenuDocument && selectedDocumentCount === 1 && userPermissions.hasEditRole
            ? () => handleViewDocumentTags(contextMenuDocument)
            : undefined
        }
        onRetry={
          contextMenuDocument &&
          contextMenuStatus === 'failed' &&
          selectedDocumentCount === 1 &&
          userPermissions.hasEditRole
            ? () => handleRetryDocument(contextMenuDocument.id)
            : undefined
        }
        onDelete={
          contextMenuDocument && userPermissions.hasEditRole
            ? selectedDocumentCount > 1
              ? handleBulkDelete
              : () => handleDeleteDocument(contextMenuDocument.id)
            : undefined
        }
        onAddDocument={
          canUploadDocuments && userPermissions.hasEditRole ? handleAddDocuments : undefined
        }
        editPausedReason={editPausedReason}
        isProcessing={contextMenuStatus === 'processing'}
        isPending={contextMenuStatus === 'pending'}
      />
    </>
  )
}

/**
 * Sizes the filter popover to its content with pure CSS `max-content` (clamped to
 * `[280, 420]`). Because the padding box is part of `max-content`, the `p-3`
 * inset is preserved on every edge — there is no separate measured/animated outer
 * layer that can disagree by a few pixels and clip the right padding. The width
 * still adapts to the active filters; it just resizes instantly rather than
 * animating.
 */
function AutoWidthPanel({ children }: { children: ReactNode }) {
  return <div className='flex w-max max-w-[420px] min-w-[280px] flex-col gap-3 p-3'>{children}</div>
}

interface TagFilterEntry {
  id: string
  tagName: string
  tagSlot: string
  fieldType: FilterFieldType
  operator: string
  value: string
  valueTo: string
}

const createEmptyEntry = (): TagFilterEntry => ({
  id: generateId(),
  tagName: '',
  tagSlot: '',
  fieldType: 'text',
  operator: 'contains',
  value: '',
  valueTo: '',
})

/**
 * Default operator when a tag is selected. Text filters default to `contains`
 * so typing part of a value finds matches (exact `equals` stays one click away
 * in the operator dropdown); other field types keep their first, equality
 * operator.
 */
function getDefaultOperatorForFieldType(
  fieldType: FilterFieldType,
  operators: ReturnType<typeof getOperatorsForFieldType>
): string {
  if (fieldType === 'text') return 'contains'
  return operators[0]?.value ?? 'eq'
}

interface TagFilterSectionProps {
  tagDefinitions: TagDefinition[]
  entries: TagFilterEntry[]
  onChange: (entries: TagFilterEntry[]) => void
}

interface TagFilterValueControlProps {
  entry: TagFilterEntry
  onChange: (patch: Partial<TagFilterEntry>) => void
}

/**
 * Renders the value input for a knowledge base tag filter row.
 */
function TagFilterValueControl({ entry, onChange }: TagFilterValueControlProps) {
  const isBetween = entry.operator === 'between'

  if (entry.fieldType === 'date') {
    if (isBetween) {
      return (
        <div className='grid grid-cols-[1fr_auto_1fr] items-center gap-2'>
          <ChipDatePicker
            value={entry.value || undefined}
            onChange={(value) => onChange({ value })}
            placeholder='From'
            fullWidth
          />
          <span className='shrink-0 text-caption text-[var(--text-muted)]'>to</span>
          <ChipDatePicker
            value={entry.valueTo || undefined}
            onChange={(value) => onChange({ valueTo: value })}
            placeholder='To'
            fullWidth
          />
        </div>
      )
    }

    return (
      <ChipDatePicker
        value={entry.value || undefined}
        onChange={(value) => onChange({ value })}
        placeholder='Value'
        fullWidth
      />
    )
  }

  if (isBetween) {
    return (
      <div className='grid grid-cols-[1fr_auto_1fr] items-center gap-2'>
        <ChipInput
          value={entry.value}
          onChange={(event) => onChange({ value: event.target.value })}
          placeholder='From'
        />
        <span className='shrink-0 text-caption text-[var(--text-muted)]'>to</span>
        <ChipInput
          value={entry.valueTo}
          onChange={(event) => onChange({ valueTo: event.target.value })}
          placeholder='To'
        />
      </div>
    )
  }

  return (
    <ChipInput
      value={entry.value}
      onChange={(event) => onChange({ value: event.target.value })}
      placeholder={entry.fieldType === 'boolean' ? 'true or false' : 'Value'}
    />
  )
}

/**
 * Tag filter section rendered inside the combined filter popover.
 */
function TagFilterSection({ tagDefinitions, entries, onChange }: TagFilterSectionProps) {
  const tagOptions: ChipDropdownOption[] = tagDefinitions.map((t) => ({
    value: t.displayName,
    label: t.displayName,
  }))

  const filtersToShow = useMemo(
    () => (entries.length > 0 ? entries : [createEmptyEntry()]),
    [entries]
  )

  const scrollRef = useRef<HTMLDivElement>(null)
  const prevCountRef = useRef(filtersToShow.length)

  useEffect(() => {
    if (filtersToShow.length > prevCountRef.current) {
      const el = scrollRef.current
      if (el) {
        requestAnimationFrame(() => {
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
        })
      }
    }
    prevCountRef.current = filtersToShow.length
  }, [filtersToShow.length])

  const updateEntry = (id: string, patch: Partial<TagFilterEntry>) => {
    const existing = filtersToShow.find((e) => e.id === id)
    if (!existing) return
    const updated = filtersToShow.map((e) => (e.id === id ? { ...e, ...patch } : e))
    onChange(updated)
  }

  const handleTagChange = (id: string, tagName: string) => {
    const def = tagDefinitions.find((t) => t.displayName === tagName)
    const fieldType = (def?.fieldType || 'text') as FilterFieldType
    const operators = getOperatorsForFieldType(fieldType)
    updateEntry(id, {
      tagName,
      tagSlot: def?.tagSlot || '',
      fieldType,
      operator: getDefaultOperatorForFieldType(fieldType, operators),
      value: '',
      valueTo: '',
    })
  }

  const addFilter = () => {
    onChange([...filtersToShow, createEmptyEntry()])
  }

  const removeFilter = (id: string) => {
    const remaining = filtersToShow.filter((e) => e.id !== id)
    onChange(remaining.length > 0 ? remaining : [])
  }

  if (tagDefinitions.length === 0) return null

  return (
    <div className='flex flex-col gap-1.5'>
      <span className={FILTER_SECTION_LABEL_CLASS}>Filter by tags</span>

      <div
        ref={scrollRef}
        className='flex max-h-[300px] flex-col gap-2 overflow-x-hidden overflow-y-auto'
      >
        {filtersToShow.map((entry, index) => {
          const operators = getOperatorsForFieldType(entry.fieldType)
          const operatorOptions: ChipDropdownOption[] = operators.map((op) => ({
            value: op.value,
            label: op.label,
            iconElement: <OperatorGlyph operator={op.value} />,
          }))

          return (
            <div key={entry.id} className='flex flex-col gap-2'>
              {index > 0 && (
                <div className='flex items-center gap-2'>
                  <span className='shrink-0 text-caption leading-none text-[var(--text-muted)]'>
                    and
                  </span>
                  <div className='h-px flex-1 bg-[var(--border)]' />
                </div>
              )}
              <div className='flex items-start gap-2'>
                <div className='flex min-w-0 flex-1 flex-wrap items-center gap-2'>
                  <ChipDropdown
                    options={tagOptions}
                    value={entry.tagName}
                    onChange={(value) => handleTagChange(entry.id, value)}
                    placeholder='Tag'
                    align='start'
                    matchTriggerWidth={false}
                    contentClassName='max-h-[240px] overflow-y-auto'
                    className='max-w-[150px]'
                  />
                  {entry.tagSlot && (
                    <ChipDropdown
                      options={operatorOptions}
                      value={entry.operator}
                      onChange={(value) => updateEntry(entry.id, { operator: value, valueTo: '' })}
                      placeholder='Operator'
                      align='start'
                      matchTriggerWidth={false}
                    />
                  )}
                </div>
                <Chip
                  onClick={() => removeFilter(entry.id)}
                  aria-label='Remove tag filter'
                  iconOnly
                  leftIcon={X}
                />
              </div>
              {entry.tagSlot && (
                <TagFilterValueControl
                  entry={entry}
                  onChange={(patch) => updateEntry(entry.id, patch)}
                />
              )}
            </div>
          )
        })}
      </div>

      <div className='mt-2'>
        <Chip fullWidth leftIcon={Plus} onClick={addFilter}>
          Add filter
        </Chip>
      </div>
    </div>
  )
}
