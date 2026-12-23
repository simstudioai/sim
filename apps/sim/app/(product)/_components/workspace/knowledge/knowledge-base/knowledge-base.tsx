'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { useCompactViewport } from '@sim/emcn/layout/use-compact-viewport'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { Pagination } from '@sim/emcn/pagination'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { getErrorMessage } from '@sim/utils/errors'
import { notFound, useRouter } from 'next/navigation'
import { useQueryState, useQueryStates } from 'nuqs'
import {
  type PageCommand,
  usePageCommands,
} from '@/app/(product)/_components/command-menu/page-commands'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { FilterChips } from '@/app/(product)/_components/workspace/filter-chips/filter-chips'
import { AddConnectorModal } from '@/app/(product)/_components/workspace/knowledge/add-connector-modal/add-connector-modal'
import { AddDocumentsModal } from '@/app/(product)/_components/workspace/knowledge/add-documents-modal/add-documents-modal'
import { BaseTagsModal } from '@/app/(product)/_components/workspace/knowledge/base-tags-modal/base-tags-modal'
import { ConnectorsPanel } from '@/app/(product)/_components/workspace/knowledge/connectors-panel/connectors-panel'
import {
  DocumentStatus,
  DocumentTags,
  UploadedDate,
} from '@/app/(product)/_components/workspace/knowledge/document-cells/document-cells'
import {
  activeTagFilters,
  DocumentFilter,
  documentFilterChips,
  type TagFilterEntry,
} from '@/app/(product)/_components/workspace/knowledge/document-filter/document-filter'
import { DocumentTagsModal } from '@/app/(product)/_components/workspace/knowledge/document-tags-modal/document-tags-modal'
import styles from '@/app/(product)/_components/workspace/knowledge/knowledge-base/knowledge-base.module.css'
import {
  documentHref,
  formatTokens,
  knowledgeListHref,
} from '@/app/(product)/_components/workspace/knowledge/knowledge-base/model'
import { recordTrail } from '@/app/(product)/_components/workspace/resource-table/list-menus'
import {
  type ResourceColumn,
  type ResourceRow,
  ResourceTable,
} from '@/app/(product)/_components/workspace/resource-table/resource-table'
import { useResourceSelection } from '@/app/(product)/_components/workspace/resource-table/use-resource-selection'
import {
  RecordButton,
  useEmbeddedWorkspacePage,
  WorkspaceEmpty,
  WorkspaceRecordPage,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import { useScrollMemory } from '@/app/(product)/_components/workspace/workspace-session/workspace-session'
import { useFolderMap, useResourceListAccess } from '@/app/(product)/_lib/data/folders'
import {
  addConnectorParser,
  connectorsPanelParsers,
  type DocumentData,
  documentListParsers,
  documentSortParams,
  formatFileSize,
  getDocumentIndexingStatus,
  hasProcessingDocuments,
  KNOWLEDGE_DOCUMENT_PROCESSING_STALE_THRESHOLD_MS,
  knowledgeUrlOptions,
  SEARCH_DEBOUNCE_MS,
  useBulkDocumentOperation,
  useCaptureWhenReady,
  useDebounce,
  useDebouncedSearchSetter,
  useDeleteDocument,
  useDeleteKnowledgeBase,
  useKnowledgeBase,
  useKnowledgeBaseDocuments,
  useKnowledgeBaseRecord,
  useKnowledgeConnectorAccess,
  useTagDefinitionsQuery,
  useUpdateDocument,
  useUpdateKnowledgeBase,
  useUrlSort,
} from '@/app/(product)/_lib/data/knowledge'
import {
  type ConnectorData,
  isConnectorSyncingOrPending,
  useConnectorList,
  useOAuthReturnForKBConnectors,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { LOCALE } from '@/app/(product)/_lib/shared/time'

const DOCUMENTS_PER_PAGE = 50
/** While a document indexes, its own status is what moves. */
const PROCESSING_POLL_MS = 3000
/** While only a connector syncs, rows arrive in batches. */
const CONNECTOR_SYNC_POLL_MS = 5000
const NO_CONNECTORS: ConnectorData[] = []

/**
 * Beside the connectors panel the list is narrow, so Uploaded gives way first and Tags last: the
 * document page keeps the full timestamp, while tags are what the list filters by.
 */
const COLUMNS: readonly ResourceColumn[] = [
  { id: 'size', label: 'Size', numeric: true, dropOrder: 4 },
  { id: 'tokens', label: 'Tokens', numeric: true, dropOrder: 2 },
  { id: 'chunks', label: 'Chunks', numeric: true, dropOrder: 3 },
  { id: 'uploaded', label: 'Uploaded', dropOrder: 1 },
  { id: 'status', label: 'Status', status: true },
  { id: 'tags', label: 'Tags', dropOrder: 5 },
]

const SORTS = [
  { column: 'uploadedAt', heading: 'Uploaded', desc: 'Newest first', asc: 'Oldest first' },
  { column: 'filename', heading: 'Name', asc: 'A to Z', desc: 'Z to A' },
  { column: 'fileSize', heading: 'Size', desc: 'Largest first', asc: 'Smallest first' },
  { column: 'tokenCount', heading: 'Tokens', desc: 'Most first', asc: 'Fewest first' },
  { column: 'chunkCount', heading: 'Chunks', desc: 'Most first', asc: 'Fewest first' },
  { column: 'enabled', heading: 'Status', desc: 'Enabled first', asc: 'Disabled first' },
] as const

/**
 * One processing run, not one document: a retried document starts a new run with a new start time,
 * so a later stall is reported again without the set being pruned.
 */
function processKey(document: Pick<DocumentData, 'id' | 'processingStartedAt'>) {
  return `${document.id}:${document.processingStartedAt ?? ''}`
}

interface KnowledgeBaseProps {
  workspaceId: string
  knowledgeBaseId: string
}

/**
 * A knowledge base: its trail with the commands on the base itself, its control bar, then its
 * documents with search, filters, sort, paging and bulk actions, and the connectors that sync into
 * it docked beside them as a side panel. A document opens its chunks once it has finished indexing.
 */
export function KnowledgeBase({ workspaceId, knowledgeBaseId }: KnowledgeBaseProps) {
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const embedded = useEmbeddedWorkspacePage()
  const compactViewport = useCompactViewport('navigation')
  const access = useResourceListAccess(workspaceId, 'hideKnowledgeBaseTab')
  const canEdit = access.canEdit
  const canUploadDocuments = access.isCapabilityAllowed('knowledge.upload')
  const { hasChoices: canAddConnector } = useKnowledgeConnectorAccess({
    scope: { kind: 'workspace', workspaceId },
    enabled: canEdit,
  })
  useOAuthReturnForKBConnectors(knowledgeBaseId)

  const [{ q, enabled, page }, setFilters] = useQueryStates(
    documentListParsers,
    knowledgeUrlOptions
  )
  const sort = useUrlSort(documentSortParams, knowledgeUrlOptions)
  const [addConnector, setAddConnector] = useQueryState('addConnector', addConnectorParser)
  const [connectorsPanel, setConnectorsPanel] = useQueryStates(
    connectorsPanelParsers,
    knowledgeUrlOptions
  )
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setFilters({ q: value, page: null }, options)
  )
  const query = useDebounce(q, SEARCH_DEBOUNCE_MS).trim()
  const highlight = q.trim()
  const [tagEntries, setTagEntries] = useState<TagFilterEntry[]>([])
  const [filterOpen, setFilterOpen] = useState(false)
  const tagFilters = activeTagFilters(tagEntries)

  const base = useKnowledgeBase(knowledgeBaseId)
  const record = useKnowledgeBaseRecord(knowledgeBaseId)
  const knowledgeBase = base.knowledgeBase
  const folders = useFolderMap(workspaceId, 'knowledge_base')
  useCaptureWhenReady(
    'knowledge_base_opened',
    knowledgeBase
      ? { knowledge_base_id: knowledgeBaseId, knowledge_base_name: knowledgeBase.name }
      : null,
    knowledgeBaseId
  )
  const connectorsQuery = useConnectorList(knowledgeBaseId)
  const connectors = connectorsQuery.data ?? NO_CONNECTORS
  const syncing = connectors.some(isConnectorSyncingOrPending)
  const syncingRef = useRef(syncing)
  syncingRef.current = syncing
  const deleteBase = useDeleteKnowledgeBase()

  const list = useKnowledgeBaseDocuments(knowledgeBaseId, {
    search: query || undefined,
    limit: DOCUMENTS_PER_PAGE,
    offset: (Math.max(1, page) - 1) * DOCUMENTS_PER_PAGE,
    sortBy: sort.sort,
    sortOrder: sort.dir,
    enabledFilter: enabled,
    tagFilters: tagFilters.length > 0 ? tagFilters : undefined,
    refetchInterval: (data) => {
      if (deleteBase.isPending) return false
      if (hasProcessingDocuments(data?.documents ?? [])) return PROCESSING_POLL_MS
      if (syncingRef.current) return CONNECTOR_SYNC_POLL_MS
      return false
    },
  })
  const rowsData = list.documents
  const total = list.pagination.total
  const pageCount = Math.max(1, Math.ceil(total / DOCUMENTS_PER_PAGE))
  const tagDefinitions = useTagDefinitionsQuery(knowledgeBaseId).data ?? []

  const updateDocument = useUpdateDocument()
  const deleteDocument = useDeleteDocument()
  const bulk = useBulkDocumentOperation()
  const updateBase = useUpdateKnowledgeBase()

  const [tagsOpen, setTagsOpen] = useState(false)
  const [renamingBase, setRenamingBase] = useState(false)
  const [deletingBase, setDeletingBase] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [renaming, setRenaming] = useState<DocumentData | null>(null)
  const [taggingId, setTaggingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [allMode, setAllMode] = useState(false)

  /** Stable while the page's rows are, as the selection compares it by identity. */
  const rowIds = useMemo(() => rowsData.map((document) => document.id), [rowsData])
  const selection = useResourceSelection({
    rowIds,
    onDelete: canEdit ? () => setBulkDeleting(true) : undefined,
  })
  const selected = rowsData.filter((document) => selection.selected.has(document.id))
  const allSelected = allMode && rowsData.length > 0 && selected.length === rowsData.length
  const selectedCount = allSelected ? total : selected.length
  const enabledCount = allSelected
    ? enabled === 'disabled'
      ? 0
      : total
    : selected.filter((document) => document.enabled).length
  const disabledCount = allSelected
    ? enabled === 'enabled'
      ? 0
      : total
    : selected.filter((document) => !document.enabled).length

  /** A sync that just finished leaves new documents and counts behind; read them once. */
  const wasSyncing = useRef(false)
  useEffect(() => {
    if (wasSyncing.current && !syncing) {
      void base.refresh()
      void list.refreshDocuments()
    }
    wasSyncing.current = syncing
  }, [syncing, base.refresh, list.refreshDocuments])

  /**
   * Processing runs already reported as stalled. The list polls while anything processes, so each
   * poll would otherwise report the same stalled document again until the server's answer lands.
   */
  const reportedStalls = useRef<Set<string> | null>(null)
  const markFailed = updateDocument.mutate
  useEffect(() => {
    const reported = (reportedStalls.current ??= new Set())
    const now = Date.now()
    for (const document of rowsData) {
      if (document.processingStatus !== 'processing' || !document.processingStartedAt) continue
      const key = processKey(document)
      if (reported.has(key)) continue
      if (
        now - new Date(document.processingStartedAt).getTime() <=
        KNOWLEDGE_DOCUMENT_PROCESSING_STALE_THRESHOLD_MS
      )
        continue
      reported.add(key)
      markFailed(
        {
          knowledgeBaseId,
          documentId: document.id,
          updates: { markFailedDueToTimeout: true },
        },
        { onError: () => reported.delete(key) }
      )
    }
  }, [rowsData, knowledgeBaseId, markFailed])

  function resetSelection() {
    selection.clear()
    setAllMode(false)
  }

  function toggleEnabled(document: DocumentData) {
    const next = !document.enabled
    list.updateDocument(document.id, { enabled: next })
    updateDocument.mutate(
      { knowledgeBaseId, documentId: document.id, updates: { enabled: next } },
      { onError: () => list.updateDocument(document.id, { enabled: !next }) }
    )
  }

  function retry(document: DocumentData) {
    list.updateDocument(document.id, {
      processingStatus: 'pending',
      processingError: null,
      processingStartedAt: null,
      processingCompletedAt: null,
    })
    updateDocument.mutate(
      { knowledgeBaseId, documentId: document.id, updates: { retryProcessing: true } },
      {
        onError: (error) =>
          list.updateDocument(document.id, {
            processingStatus: 'failed',
            processingError: getErrorMessage(error, 'Failed to retry document processing'),
          }),
      }
    )
  }

  function runBulk(operation: 'enable' | 'disable' | 'delete') {
    if (allSelected) {
      return bulk.mutateAsync(
        {
          knowledgeBaseId,
          operation,
          filter: { enabledFilter: enabled, search: query, tagFilters },
        },
        { onSuccess: resetSelection }
      )
    }
    const targets = selected.filter((document) =>
      operation === 'enable' ? !document.enabled : operation === 'disable' ? document.enabled : true
    )
    if (targets.length === 0) return undefined
    return bulk.mutateAsync(
      { knowledgeBaseId, operation, documentIds: targets.map((document) => document.id) },
      {
        onSuccess: (result) => {
          for (const document of result.updatedDocuments ?? [])
            list.updateDocument(document.id, { enabled: document.enabled })
          resetSelection()
        },
      }
    )
  }

  const filtersActive = enabled !== 'all' || tagFilters.length > 0
  function openInNewTab(document: DocumentData) {
    window.open(
      documentHref(workspaceId, knowledgeBaseId, document.id, hrefFor),
      '_blank',
      'noopener'
    )
  }

  function rowActions(row: ResourceRow): readonly MenuAction[] {
    const document = rowsData.find((entry) => entry.id === row.id)
    if (!document) return []
    const multiple = selectedCount > 1 && selection.selected.has(document.id)
    const busy =
      document.processingStatus === 'processing' || document.processingStatus === 'pending'
    const toggleLabel = multiple
      ? disabledCount > 0
        ? allSelected && enabled === 'all'
          ? 'Enable selected items'
          : `Enable ${disabledCount.toLocaleString(LOCALE)} items`
        : allSelected && enabled === 'all'
          ? 'Disable selected items'
          : `Disable ${enabledCount.toLocaleString(LOCALE)} items`
      : document.enabled
        ? 'Disable'
        : 'Enable'
    const actions: MenuAction[] = []
    const sourceUrl = document.sourceUrl
    if (!multiple) {
      actions.push({
        id: 'open',
        label: 'Open in new tab',
        icon: 'I030',
        onSelect: () => openInNewTab(document),
      })
      if (sourceUrl)
        actions.push({
          id: 'source',
          label: 'Open source',
          icon: 'I041',
          onSelect: () => window.open(sourceUrl, '_blank', 'noopener,noreferrer'),
        })
      actions.push({
        id: 'rename',
        label: 'Rename',
        icon: 'I036',
        disabled: !canEdit,
        onSelect: () => setRenaming(document),
      })
      if (canEdit)
        actions.push({
          id: 'tags',
          label: 'Tags',
          icon: 'tag',
          onSelect: () => setTaggingId(document.id),
        })
      if (canEdit && getDocumentIndexingStatus(document) === 'failed')
        actions.push({ id: 'retry', label: 'Retry', icon: 'I065', onSelect: () => retry(document) })
    }
    const enables = multiple ? disabledCount > 0 : !document.enabled
    actions.push({
      id: 'toggle',
      label: toggleLabel,
      icon: enables ? 'enable' : 'disable',
      disabled: !canEdit || (!multiple && busy),
      onSelect: () => {
        if (!multiple) toggleEnabled(document)
        else void runBulk(enables ? 'enable' : 'disable')
      },
    })
    actions.push({
      id: 'delete',
      label: multiple ? `Delete ${selectedCount.toLocaleString(LOCALE)} items` : 'Delete',
      icon: 'trash',
      destructive: true,
      separatorBefore: true,
      disabled: !canEdit || (!multiple && document.processingStatus === 'processing'),
      onSelect: () => (multiple ? setBulkDeleting(true) : setDeletingId(document.id)),
    })
    return actions
  }

  const tagDefinitionsBySlot = new Map(
    tagDefinitions.map((definition) => [definition.tagSlot, definition])
  )
  const rows: ResourceRow[] = rowsData.map((document) => {
    const completed = document.processingStatus === 'completed'
    return {
      id: document.id,
      name: document.filename,
      href: completed
        ? documentHref(workspaceId, knowledgeBaseId, document.id, hrefFor)
        : undefined,
      cells: {
        size: formatFileSize(document.fileSize, { includeBytes: true }),
        tokens: completed ? formatTokens(document.tokenCount) : undefined,
        chunks: completed ? document.chunkCount.toLocaleString(LOCALE) : undefined,
        uploaded: <UploadedDate instant={document.uploadedAt} />,
        status: <DocumentStatus document={document} />,
        tags: <DocumentTags document={document} definitions={tagDefinitionsBySlot} />,
      },
    }
  })

  const bulkActions: MenuAction[] = []
  if (
    !allSelected &&
    rowsData.length > 0 &&
    selected.length === rowsData.length &&
    total > rowsData.length
  )
    bulkActions.push({
      id: 'all',
      icon: 'I072',
      label: `Select all ${total.toLocaleString(LOCALE)}`,
      onSelect: () => setAllMode(true),
    })
  if (allSelected)
    bulkActions.push({
      id: 'clear',
      label: 'Clear selection',
      icon: 'I105',
      onSelect: resetSelection,
    })
  if (disabledCount > 0)
    bulkActions.push({
      id: 'enable',
      label: 'Enable',
      icon: 'enable',
      onSelect: () => void runBulk('enable'),
    })
  if (enabledCount > 0)
    bulkActions.push({
      id: 'disable',
      label: 'Disable',
      icon: 'disable',
      onSelect: () => void runBulk('disable'),
    })
  bulkActions.push({
    id: 'delete',
    label: 'Delete',
    icon: 'trash',
    destructive: true,
    onSelect: () => setBulkDeleting(true),
  })

  const canDeleteBase = Boolean(
    knowledgeBase && canEdit && (!knowledgeBase.isSearchIndex || access.canAdmin)
  )
  /** The page's commands in Command K, under the page's own gates. */
  const pageCommands: PageCommand[] = []
  if (canEdit && knowledgeBase && !access.hidden) {
    if (canUploadDocuments)
      pageCommands.push({
        id: 'knowledge-base-new-documents',
        label: 'New documents',
        run: () => setUploading(true),
      })
    if (canAddConnector)
      pageCommands.push({
        id: 'knowledge-base-new-connector',
        label: 'Add connector',
        run: () => void setAddConnector('', { history: 'replace', scroll: false }),
      })
    pageCommands.push(
      { id: 'knowledge-base-rename', label: 'Rename', run: () => setRenamingBase(true) },
      { id: 'knowledge-base-tags', label: 'Edit tags', run: () => setTagsOpen(true) }
    )
    if (canDeleteBase)
      pageCommands.push({
        id: 'knowledge-base-delete',
        label: 'Delete',
        run: () => setDeletingBase(true),
      })
  }
  usePageCommands(pageCommands)

  const baseActions = canEdit && knowledgeBase && (
    <>
      <RecordButton label='Rename' icon='I036' onClick={() => setRenamingBase(true)} />
      <RecordButton label='Edit tags' icon='tag' onClick={() => setTagsOpen(true)} />
      {canDeleteBase && (
        <RecordButton
          label='Delete'
          icon='trash'
          destructive
          onClick={() => setDeletingBase(true)}
        />
      )}
    </>
  )

  function changeSort(run: () => void) {
    run()
    void setFilters({ page: null })
  }

  const sortActions: MenuAction[] = SORTS.flatMap((group) =>
    (group.column === 'filename' ? (['asc', 'desc'] as const) : (['desc', 'asc'] as const)).map(
      (direction, index) => ({
        id: `${group.column}-${direction}`,
        label: group[direction],
        icon: direction === 'asc' ? 'I023' : 'I102',
        headingBefore: index === 0 ? group.heading : undefined,
        checked: sort.sort === group.column && sort.dir === direction,
        onSelect: () => changeSort(() => sort.onSort(group.column, direction)),
      })
    )
  )

  const trail = (
    <Breadcrumbs
      label='Location'
      items={recordTrail({
        rootLabel: 'Knowledge bases',
        record: knowledgeBase && {
          id: knowledgeBaseId,
          label: knowledgeBase.name,
          folderId: knowledgeBase.folderId,
        },
        folders,
        hrefFor: (folderId) => knowledgeListHref(workspaceId, folderId, hrefFor),
      })}
    />
  )

  function changeFilter(change: { status?: typeof enabled; entries?: TagFilterEntry[] }) {
    resetSelection()
    if (change.entries) setTagEntries(change.entries)
    void setFilters({ page: null, ...(change.status && { enabled: change.status }) })
  }

  const chips = documentFilterChips({ status: enabled, entries: tagEntries }, changeFilter, () =>
    setFilterOpen(true)
  )
  const sorted = sort.activeSort && SORTS.find((group) => group.column === sort.sort)
  if (sorted)
    chips.push({
      id: 'sort',
      icon: sort.dir === 'asc' ? 'I023' : 'I102',
      label: `${sorted.heading}: ${sorted[sort.dir]}`,
      onClick: () =>
        changeSort(() => sort.onSort(sorted.column, sort.dir === 'asc' ? 'desc' : 'asc')),
      onRemove: () => changeSort(sort.onClear),
    })

  /** Open from the start beside the connectors a base has, unless it would lie over its documents. */
  const panelDefault = connectors.length > 0 && !embedded && !compactViewport
  const panelOpen =
    Boolean(connectorsPanel.connector) || (connectorsPanel.connectors ?? panelDefault)
  function setPanelOpen(open: boolean) {
    void setConnectorsPanel({ connector: null, connectors: open === panelDefault ? null : open })
  }

  const controls = (
    <ControlBar
      search={
        <SearchField
          label='Search documents'
          placeholder='Search documents'
          variant='quiet'
          value={q}
          onValueChange={setSearch}
        />
      }
      leading={<FilterChips chips={chips} />}
    >
      <DocumentFilter
        definitions={tagDefinitions}
        status={enabled}
        entries={tagEntries}
        onChange={changeFilter}
        open={filterOpen}
        onOpenChange={setFilterOpen}
      />
      <Menu
        label='Sort documents'
        icon='I050'
        triggerSize='default'
        triggerText='Sort'
        actions={sortActions}
      />
      <RecordButton
        label='Connectors'
        icon='I070'
        selected={panelOpen}
        onClick={() => setPanelOpen(!panelOpen)}
      />
      {canUploadDocuments && canEdit && (
        <RecordButton label='New documents' icon='I117' onClick={() => setUploading(true)} />
      )}
    </ControlBar>
  )

  /** The documents and their connectors arrive together, so the panel never narrows a drawn table. */
  const read: WorkspaceRead =
    record.read.status === 'ready' && connectorsQuery.isPending
      ? { status: 'pending' }
      : record.read

  const documentsRead = list.error ? (
    <FailureNotice
      message={list.error}
      retrying={list.isFetching}
      onRetry={() => void list.refreshDocuments()}
    />
  ) : null

  const documentsColumn = useScrollMemory<HTMLDivElement>({ ready: read.status === 'ready' })
  const deletingDocument = rowsData.find((document) => document.id === deletingId)

  if (record.missing && !embedded) notFound()
  if (record.missing)
    return (
      <WorkspaceEmpty
        title='Knowledge base not found'
        description='This knowledge base may have been deleted or moved.'
      />
    )

  return (
    <>
      <WorkspaceRecordPage
        trail={trail}
        actions={baseActions}
        controls={controls}
        read={read}
        layout='canvas'
      >
        <div className={styles.workspace} data-embedded={embedded || undefined}>
          <div
            ref={documentsColumn}
            className={styles.documents}
            data-panel={panelOpen || undefined}
          >
            {connectorsQuery.error && (
              <FailureNotice
                message='Could not load connectors'
                onRetry={() => void connectorsQuery.refetch()}
              />
            )}
            {documentsRead ?? (
              <ResourceTable
                bounded
                label='Documents'
                columns={COLUMNS}
                rows={rows}
                rowActions={rowActions}
                backgroundActions={
                  canUploadDocuments
                    ? [
                        {
                          id: 'new-documents',
                          label: 'New documents',
                          icon: 'I117',
                          disabled: !canEdit,
                          onSelect: () => setUploading(true),
                        },
                      ]
                    : []
                }
                selection={canEdit ? selection : undefined}
                bulkActions={bulkActions}
                bulkCount={allSelected ? total : undefined}
                find={{ query: highlight, activeId: null }}
                pending={list.isLoading}
                empty={
                  total === 0 && !query && !filtersActive
                    ? 'No documents yet'
                    : 'No matching documents'
                }
              />
            )}
            {!list.error && pageCount > 1 && (
              <div className={styles.paging}>
                <Pagination
                  label='Document pages'
                  page={Math.min(page, pageCount)}
                  pageCount={pageCount}
                  onPageChange={(next) => {
                    resetSelection()
                    documentsColumn.current
                      ?.querySelector('[data-scroll-axis="vertical"]')
                      ?.scrollTo({ top: 0 })
                    void setFilters({ page: next })
                  }}
                />
              </div>
            )}
          </div>
          {panelOpen && knowledgeBase && (
            <ConnectorsPanel
              workspaceId={workspaceId}
              knowledgeBaseId={knowledgeBaseId}
              isSearchIndex={Boolean(knowledgeBase.isSearchIndex)}
              connectors={connectorsQuery.data}
              openId={connectorsPanel.connector}
              onOpen={(connector) =>
                void setConnectorsPanel({
                  connector,
                  connectors: panelDefault ? null : true,
                })
              }
              canEdit={canEdit}
              onAdd={
                canAddConnector && canEdit
                  ? () => void setAddConnector('', { history: 'replace', scroll: false })
                  : undefined
              }
              onClose={() => setPanelOpen(false)}
            />
          )}
        </div>
      </WorkspaceRecordPage>

      <BaseTagsModal
        open={tagsOpen}
        onOpenChange={setTagsOpen}
        knowledgeBaseId={knowledgeBaseId}
        canEdit={canEdit}
      />
      <RenameDialog
        target={renamingBase && knowledgeBase ? knowledgeBase : null}
        noun='knowledge base'
        maxLength={100}
        onClose={() => setRenamingBase(false)}
        onRename={(_, next) => updateBase.mutateAsync({ knowledgeBaseId, updates: { name: next } })}
      />
      <RenameDialog
        target={renaming && { id: renaming.id, name: renaming.filename }}
        noun='document'
        maxLength={255}
        onClose={() => setRenaming(null)}
        onRename={async (_, next) => {
          if (!renaming) return
          const previous = renaming.filename
          list.updateDocument(renaming.id, { filename: next })
          try {
            await updateDocument.mutateAsync({
              knowledgeBaseId,
              documentId: renaming.id,
              updates: { filename: next },
            })
          } catch (error) {
            list.updateDocument(renaming.id, { filename: previous })
            throw error
          }
        }}
      />
      {taggingId && (
        <DocumentTagsModal
          open
          onOpenChange={(open) => {
            if (!open) setTaggingId(null)
          }}
          knowledgeBaseId={knowledgeBaseId}
          documentId={taggingId}
          document={rowsData.find((document) => document.id === taggingId) ?? null}
          onDocumentUpdate={(updates) => list.updateDocument(taggingId, updates)}
        />
      )}
      <AlertDialog
        target={deletingBase && knowledgeBase}
        onClose={() => setDeletingBase(false)}
        title={(target) => `Delete ${target.name}`}
        description='It moves to Recently deleted with its documents'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async () => {
          await deleteBase.mutateAsync({ knowledgeBaseId })
          if (!embedded)
            router.push(knowledgeListHref(workspaceId, knowledgeBase?.folderId ?? null, hrefFor))
        }}
      />
      <AlertDialog
        target={deletingDocument}
        onClose={() => setDeletingId(null)}
        title={(target) => `Delete ${target.filename}`}
        description={(target) =>
          target.connectorId
            ? 'Its connector skips it in future syncs. To only hide it from search, disable it instead'
            : 'This cannot be undone'
        }
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (target) => {
          await deleteDocument.mutateAsync({ knowledgeBaseId, documentId: target.id })
          selection.toggle(target.id, false, false)
        }}
      />
      <AlertDialog
        target={bulkDeleting && selectedCount > 0 ? selectedCount : null}
        onClose={() => setBulkDeleting(false)}
        title={(count) => `Delete ${plural(count, 'document')}`}
        description={
          allSelected || selected.some((document) => document.connectorId)
            ? 'Connectors skip the documents they synced from now on. This cannot be undone'
            : 'This cannot be undone'
        }
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={() => runBulk('delete')}
      />
      <AddDocumentsModal
        open={uploading}
        onOpenChange={setUploading}
        workspaceId={workspaceId}
        knowledgeBaseId={knowledgeBaseId}
      />
      {addConnector !== null && canAddConnector && canEdit && knowledgeBase && (
        <AddConnectorModal
          workspaceId={workspaceId}
          knowledgeBaseId={knowledgeBaseId}
          isSearchIndex={Boolean(knowledgeBase.isSearchIndex)}
          initialConnectorType={addConnector || undefined}
          onConnectorTypeChange={(type) =>
            void setAddConnector(type, { history: 'replace', scroll: false })
          }
          onClose={() => void setAddConnector(null, { history: 'replace', scroll: false })}
        />
      )}
    </>
  )
}
