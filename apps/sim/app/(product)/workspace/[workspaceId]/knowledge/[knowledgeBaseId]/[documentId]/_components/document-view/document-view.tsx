'use client'

import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { Pagination } from '@sim/emcn/pagination'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { Switch } from '@sim/emcn/switch'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { getErrorMessage } from '@sim/utils/errors'
import { notFound, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { toast } from '@/lib/toast/sink'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import {
  type FilterChip,
  FilterChips,
} from '@/app/(product)/_components/workspace/filter-chips/filter-chips'
import { EnabledStatus } from '@/app/(product)/_components/workspace/knowledge/document-cells/document-cells'
import { DocumentTagsModal } from '@/app/(product)/_components/workspace/knowledge/document-tags-modal/document-tags-modal'
import {
  documentHref,
  formatTokens,
  knowledgeBaseHref,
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
  WorkspaceRecordPage,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import { useFolderMap, useResourceListAccess } from '@/app/(product)/_lib/data/folders'
import {
  type ChunkData,
  chunkListParsers,
  chunkSortParams,
  getDocumentIndexingStatus,
  knowledgeUrlOptions,
  useBeforeUnloadWhile,
  useBulkChunkOperation,
  useDebounce,
  useDebouncedSearchSetter,
  useDeleteChunk,
  useDeleteDocument,
  useDocument,
  useDocumentChunkSearchQuery,
  useDocumentChunks,
  useDocumentRecord,
  useKnowledgeBase,
  useUpdateChunk,
  useUpdateDocument,
  useUrlSort,
} from '@/app/(product)/_lib/data/knowledge'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { openInNewTabAction } from '@/app/(product)/_lib/shared/row-links'
import { LOCALE } from '@/app/(product)/_lib/shared/time'
import {
  ChunkEditor,
  type ChunkSaveStatus,
} from '@/app/(product)/workspace/[workspaceId]/knowledge/[knowledgeBaseId]/[documentId]/_components/chunk-editor/chunk-editor'
import { locateCreatedChunk } from '@/app/(product)/workspace/[workspaceId]/knowledge/[knowledgeBaseId]/[documentId]/_components/document-view/chunk-arrival'
import styles from '@/app/(product)/workspace/[workspaceId]/knowledge/[knowledgeBaseId]/[documentId]/_components/document-view/document-view.module.css'

/** Chunk search reads sooner than the shared debounce, so results keep up with typing. */
const SEARCH_DEBOUNCE_MS = 200
const PAGE_SIZE = 50
const NO_IDS: readonly string[] = []
const PREVIEW_LENGTH = 300
const CONTEXT_BEFORE = 30
/** How long a failed create says so before its button reads Create chunk again. */
const CREATE_FAILURE_DWELL_MS = 2000

/** The list's one filter; no choice lists every chunk. */
const STATUSES = [
  { value: 'enabled', label: 'Enabled', icon: 'enable' },
  { value: 'disabled', label: 'Disabled', icon: 'disable' },
] as const

const SORTS = [
  { column: 'index', heading: 'Index', asc: 'First to last', desc: 'Last to first' },
  { column: 'tokens', heading: 'Tokens', desc: 'Most first', asc: 'Fewest first' },
  { column: 'status', heading: 'Status', desc: 'Enabled first', asc: 'Disabled first' },
] as const

const SORT_FIELD = { index: 'chunkIndex', tokens: 'tokenCount', status: 'enabled' } as const

/** The list's lanes after the content: index, tokens on the trailing edge, and whether it is searchable. */
const CHUNK_COLUMNS: readonly ResourceColumn[] = [
  { id: 'index', label: 'Index', numeric: true, dropOrder: 1 },
  { id: 'tokens', label: 'Tokens', numeric: true, dropOrder: 2 },
  { id: 'status', label: 'Status', status: true },
]

/**
 * The chunk as one line, its own line breaks closed up: its first characters, or those around the
 * first search term it contains, so a match deep in a long chunk is still in view.
 */
function preview(content: string, query: string) {
  const line = content.replace(/\s+/g, ' ').trim()
  if (line.length <= PREVIEW_LENGTH) return line
  for (const term of query.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    const at = line.toLowerCase().indexOf(term)
    if (at === -1) continue
    const start = Math.max(0, at - CONTEXT_BEFORE)
    const end = Math.min(line.length, start + PREVIEW_LENGTH)
    return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`
  }
  return `${line.slice(0, PREVIEW_LENGTH - 1).trimEnd()}…`
}

interface DocumentViewProps {
  workspaceId: string
  knowledgeBaseId: string
  documentId: string
}

/**
 * A document's chunks: searched, filtered, sorted and paged, each opening in place for editing.
 * The editor saves as it goes, moves to the previous or next chunk across pages, and asks before
 * an unsaved edit is left behind.
 */
export function DocumentView({ workspaceId, knowledgeBaseId, documentId }: DocumentViewProps) {
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const access = useResourceListAccess(workspaceId, 'hideKnowledgeBaseTab')
  const [{ page, chunk: openChunkId, search: searchText, enabled }, setParams] = useQueryStates(
    chunkListParsers,
    knowledgeUrlOptions
  )
  const sort = useUrlSort(chunkSortParams, knowledgeUrlOptions)
  const setSearch = useDebouncedSearchSetter(
    (value, options) => setParams({ search: value, page: null }, options),
    { debounceMs: SEARCH_DEBOUNCE_MS }
  )
  const query = useDebounce(searchText, SEARCH_DEBOUNCE_MS).trim()

  const base = useKnowledgeBase(knowledgeBaseId)
  const knowledgeBase = base.knowledgeBase
  const folders = useFolderMap(workspaceId, 'knowledge_base')
  const document = useDocument(knowledgeBaseId, documentId).document
  const record = useDocumentRecord(knowledgeBaseId, documentId)
  const list = useDocumentChunks(
    knowledgeBaseId,
    documentId,
    page,
    '',
    enabled,
    sort.sort ? SORT_FIELD[sort.sort] : undefined,
    sort.dir ?? undefined
  )
  const searchQuery = useDocumentChunkSearchQuery(
    { knowledgeBaseId, documentId, search: query },
    { enabled: Boolean(query) }
  )
  const results = searchQuery.data ?? []
  const showingSearch = Boolean(query) && searchText.trim().length > 0 && results.length > 0
  const searchPages = Math.max(1, Math.ceil(results.length / PAGE_SIZE))
  const searchPage = showingSearch ? Math.max(1, Math.min(page, searchPages)) : 1
  const rows = showingSearch
    ? results.slice((searchPage - 1) * PAGE_SIZE, searchPage * PAGE_SIZE)
    : list.chunks
  const currentPage = showingSearch ? searchPage : list.currentPage
  const totalPages = showingSearch ? searchPages : list.totalPages
  /** Bumped by each page-crossing open and on unmount, so a superseded read opens nothing. */
  const arrival = useRef(0)
  useEffect(
    () => () => {
      arrival.current++
    },
    []
  )

  const updateChunk = useUpdateChunk()
  const bulk = useBulkChunkOperation()
  const deleteChunk = useDeleteChunk()
  const deleteDocument = useDeleteDocument()
  const updateDocument = useUpdateDocument()

  const [creating, setCreating] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saveStatus, setSaveStatus] = useState<ChunkSaveStatus>('idle')
  const [createStatus, setCreateStatus] = useState<ChunkSaveStatus>('idle')
  /** Colors each token of the open chunk, and stays on as the reader moves between chunks. */
  const [tokenizer, setTokenizer] = useState(false)
  const [tokenSummary, setTokenSummary] = useState<string | null>(null)
  const tokenizerId = useId()
  /** Held as an object: a bare function in state would be called as an updater. */
  const [pendingAction, setPendingAction] = useState<{ run: () => void } | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [tagging, setTagging] = useState(false)
  const [deletingDocument, setDeletingDocument] = useState(false)
  const [deletingChunk, setDeletingChunk] = useState<ChunkData | null>(null)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const saveRef = useRef<(() => Promise<void>) | null>(null)

  const canEdit = access.canEdit
  const connectorDocument = Boolean(document?.connectorId)
  const editable = canEdit && !connectorDocument
  const completed = document?.processingStatus === 'completed'
  const indexing = document ? getDocumentIndexingStatus(document) : undefined
  const nothingToIndex =
    completed && document.mimeType.startsWith('image/') && document.chunkCount === 0
  const chunkError = completed
    ? list.error || (searchQuery.error ? searchQuery.error.message : null)
    : null
  const editing = openChunkId !== null || creating
  const selection = useResourceSelection({
    rowIds: completed ? rows.map((item) => item.id) : NO_IDS,
    onDelete: editable ? () => setBulkDeleting(true) : undefined,
    keyboardBlocked: !completed || !editable || editing,
  })
  const selected = selection.selected
  const openIndex = openChunkId ? rows.findIndex((item) => item.id === openChunkId) : -1
  const openChunk = openIndex >= 0 ? rows[openIndex] : null
  const canPrevious = openIndex > 0 || currentPage > 1
  const canNext = (openIndex >= 0 && openIndex < rows.length - 1) || currentPage < totalPages

  useBeforeUnloadWhile(dirty)

  const setOpenChunk = useCallback(
    (chunkId: string | null) =>
      void setParams({ chunk: chunkId }, chunkId === null ? undefined : { history: 'push' }),
    [setParams]
  )
  const goToPage = useCallback((next: number) => setParams({ page: next }), [setParams])

  function closeEditor() {
    setOpenChunk(null)
    setCreating(false)
    setDirty(false)
    setSaveStatus('idle')
    setCreateStatus('idle')
  }

  /** Runs an action now, or after the reader agrees to leave an unsaved edit. */
  function guard(action: () => void) {
    if (dirty) setPendingAction({ run: action })
    else action()
  }

  async function save() {
    const run = saveRef.current
    if (!run || !dirty) return
    if (creating) {
      if (createStatus === 'saving') return
      setCreateStatus('saving')
      try {
        await run()
        setCreateStatus('saved')
      } catch {
        setCreateStatus('error')
        window.setTimeout(() => setCreateStatus('idle'), CREATE_FAILURE_DWELL_MS)
      }
      return
    }
    if (saveStatus !== 'saving') await run()
  }

  const saveLatest = useRef(save)
  saveLatest.current = save
  useEffect(() => {
    if (!editing) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 's') {
        event.preventDefault()
        void saveLatest.current().catch(() => {})
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing])

  /** Moves to another page and opens its first or last chunk once that page has loaded. */
  async function openOnPage(target: number, edge: 'first' | 'last') {
    const token = ++arrival.current
    await goToPage(target)
    const pageRows = showingSearch
      ? results.slice((target - 1) * PAGE_SIZE, target * PAGE_SIZE)
      : (await list.fetchPage(target)).chunks
    if (token !== arrival.current) return
    const chunk = edge === 'first' ? pageRows[0] : pageRows[pageRows.length - 1]
    if (chunk) setOpenChunk(chunk.id)
  }

  async function navigate(direction: 'previous' | 'next') {
    if (!openChunk) return
    if (direction === 'previous') {
      const previous = rows[openIndex - 1]
      if (previous) setOpenChunk(previous.id)
      else if (currentPage > 1) await openOnPage(currentPage - 1, 'last')
      return
    }
    const next = rows[openIndex + 1]
    if (next) setOpenChunk(next.id)
    else if (currentPage < totalPages) await openOnPage(currentPage + 1, 'first')
  }

  /** A new chunk is appended, so it opens on the last page, or on the page it started. */
  async function created(chunkId: string) {
    setCreating(false)
    setDirty(false)
    setCreateStatus('idle')
    const token = ++arrival.current
    const lastPage = totalPages
    await goToPage(lastPage)
    const page = await locateCreatedChunk(chunkId, lastPage, list.fetchPage)
    if (token !== arrival.current || page === null) return
    if (page !== lastPage) await goToPage(page)
    setOpenChunk(chunkId)
  }

  function reportArrivalFailure(error: unknown) {
    toast.error(getErrorMessage(error, 'Could not open the chunk'))
  }

  function toggleEnabled(target: ChunkData) {
    const next = !target.enabled
    if (!showingSearch) list.updateChunk(target.id, { enabled: next })
    updateChunk.mutate(
      { knowledgeBaseId, documentId, chunkId: target.id, enabled: next },
      {
        onError: () => {
          if (!showingSearch) list.updateChunk(target.id, { enabled: target.enabled })
        },
      }
    )
  }

  const selectedChunks = rows.filter((item) => selected.has(item.id))
  const enabledCount = selectedChunks.filter((item) => item.enabled).length
  const disabledCount = selectedChunks.length - enabledCount

  function runBulk(operation: 'enable' | 'disable' | 'delete', targets: readonly ChunkData[]) {
    if (targets.length === 0) return undefined
    return bulk.mutateAsync(
      { knowledgeBaseId, documentId, operation, chunkIds: targets.map((item) => item.id) },
      {
        onSuccess: (result) => {
          if (operation !== 'delete' && result.errorCount === 0 && !showingSearch)
            for (const item of targets)
              list.updateChunk(item.id, { enabled: operation === 'enable' })
          selection.clear()
        },
      }
    )
  }

  function rowActions(target: ChunkData): readonly MenuAction[] {
    const multiple = selected.size > 1 && selected.has(target.id)
    const enables = multiple ? disabledCount > 0 : !target.enabled
    const actions: MenuAction[] = []
    if (!multiple)
      actions.push(
        openInNewTabAction(
          documentHref(workspaceId, knowledgeBaseId, documentId, hrefFor, target.id)
        ),
        {
          id: 'copy',
          label: 'Copy content',
          icon: 'I006',
          onSelect: () => {
            void navigator.clipboard
              .writeText(target.content)
              .then(() => toast.success('Copied chunk content'))
              .catch(() => toast.error('Could not copy the chunk content'))
          },
        }
      )
    if (!multiple)
      actions.push({
        id: 'edit',
        label: connectorDocument ? 'View' : 'Edit',
        icon: connectorDocument ? 'I075' : 'I036',
        disabled: !canEdit && !connectorDocument,
        onSelect: () => setOpenChunk(target.id),
      })
    actions.push({
      id: 'toggle',
      label: multiple
        ? enables
          ? `Enable ${disabledCount.toLocaleString(LOCALE)} items`
          : `Disable ${enabledCount.toLocaleString(LOCALE)} items`
        : enables
          ? 'Enable'
          : 'Disable',
      icon: enables ? 'enable' : 'disable',
      disabled: !editable,
      onSelect: () => {
        if (!multiple) toggleEnabled(target)
        else
          void runBulk(
            enables ? 'enable' : 'disable',
            selectedChunks.filter((item) => item.enabled !== enables)
          )
      },
    })
    actions.push({
      id: 'delete',
      label: multiple ? `Delete ${selected.size.toLocaleString(LOCALE)} items` : 'Delete',
      icon: 'trash',
      destructive: true,
      separatorBefore: true,
      disabled: !editable,
      onSelect: () => (multiple ? setBulkDeleting(true) : setDeletingChunk(target)),
    })
    return actions
  }

  const canCreateChunk = editable && document?.processingStatus !== 'failed'
  function startNewChunk() {
    guard(() => {
      setCreating(true)
      setTokenizer(false)
      setOpenChunk(null)
      setDirty(false)
      setCreateStatus('idle')
    })
  }

  const editorSaveLabel = (() => {
    const current = creating ? createStatus : saveStatus
    if (current === 'saving') return creating ? 'Creating…' : 'Saving…'
    if (current === 'saved') return creating ? 'Created' : 'Saved'
    if (current === 'error') return creating ? 'Create failed' : 'Save failed'
    return creating ? 'Create chunk' : 'Save'
  })()

  function changeStatus(next: (typeof STATUSES)[number]['value'] | null) {
    selection.clear()
    void setParams({ enabled: next, page: null })
  }

  const sortActions: MenuAction[] = SORTS.flatMap((group) =>
    (group.column === 'index' ? (['asc', 'desc'] as const) : (['desc', 'asc'] as const)).map(
      (direction, index): MenuAction => ({
        id: `${group.column}-${direction}`,
        label: group[direction],
        icon: direction === 'asc' ? 'I023' : 'I102',
        headingBefore: index === 0 ? group.heading : undefined,
        checked: sort.sort === group.column && sort.dir === direction,
        onSelect: () => {
          sort.onSort(group.column, direction)
          void goToPage(1)
        },
      })
    )
  )

  const chips: FilterChip[] = []
  const status = STATUSES.find((choice) => choice.value === enabled)
  if (status)
    chips.push({
      id: 'status',
      icon: status.icon,
      label: status.label,
      onClick: () => changeStatus(status.value === 'enabled' ? 'disabled' : 'enabled'),
      onRemove: () => changeStatus(null),
    })
  const direction = sort.activeSort?.direction
  const sorted = direction && SORTS.find((group) => group.column === sort.sort)
  if (sorted)
    chips.push({
      id: 'sort',
      icon: direction === 'asc' ? 'I023' : 'I102',
      label: `${sorted.heading}: ${sorted[direction]}`,
      onClick: () => {
        sort.onSort(sorted.column, direction === 'asc' ? 'desc' : 'asc')
        void goToPage(1)
      },
      onRemove: () => {
        sort.onClear()
        void goToPage(1)
      },
    })

  const name = document?.filename
  const baseTrail = recordTrail({
    rootLabel: 'Knowledge bases',
    record:
      name && !base.isLoading
        ? {
            id: knowledgeBaseId,
            label: knowledgeBase?.name ?? 'Knowledge base',
            folderId: knowledgeBase?.folderId,
            href: knowledgeBaseHref(workspaceId, knowledgeBaseId, hrefFor),
          }
        : null,
    folders,
    hrefFor: (folderId) => knowledgeListHref(workspaceId, folderId, hrefFor),
  })
  /** The document and its knowledge base join the trail together. */
  const located = baseTrail.at(-1)?.id === knowledgeBaseId
  const trail = (
    <Breadcrumbs
      label='Location'
      items={[
        ...baseTrail,
        ...(located && name
          ? [
              {
                id: documentId,
                label: name,
                href: editing
                  ? documentHref(workspaceId, knowledgeBaseId, documentId, hrefFor)
                  : undefined,
              },
            ]
          : []),
        ...(located && editing && name
          ? [
              {
                id: 'chunk',
                label: creating ? 'New chunk' : openChunk ? `Chunk #${openChunk.chunkIndex}` : '…',
              },
            ]
          : []),
      ]}
    />
  )

  /**
   * A crumb that leaves an open chunk takes its unsaved edits with it, so it asks first: the guard
   * catches clicks on the trail's links before Next navigates, and the document's crumb closes the
   * editor in place.
   */
  const trailGuard = (event: MouseEvent) => {
    if (!editing || !dirty) return
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!link) return
    event.preventDefault()
    const href = link.getAttribute('href') ?? ''
    guard(() => {
      if (href === documentHref(workspaceId, knowledgeBaseId, documentId, hrefFor)) closeEditor()
      else router.push(href)
    })
  }

  /** The commands on the document itself, which step aside while one of its chunks is open. */
  const documentActions = canEdit && !editing && (
    <>
      <RecordButton label='Rename' icon='I036' onClick={() => setRenaming(true)} />
      <RecordButton label='Edit tags' icon='tag' onClick={() => setTagging(true)} />
      <RecordButton
        label='Delete'
        icon='trash'
        destructive
        onClick={() => setDeletingDocument(true)}
      />
    </>
  )

  const listControls = (
    <ControlBar
      search={
        !document || completed ? (
          <SearchField
            label='Search chunks'
            placeholder='Search chunks'
            variant='quiet'
            value={searchText}
            onValueChange={setSearch}
          />
        ) : undefined
      }
      leading={<FilterChips chips={chips} />}
    >
      <Menu
        label='Filter chunks'
        icon='filter'
        triggerSize='default'
        triggerText='Filter'
        actions={STATUSES.map((choice, index): MenuAction => {
          const checked = choice.value === enabled
          return {
            id: choice.value,
            label: choice.label,
            icon: choice.icon,
            headingBefore: index === 0 ? 'Status' : undefined,
            checked,
            onSelect: () => changeStatus(checked ? null : choice.value),
          }
        })}
      />
      <Menu
        label='Sort chunks'
        icon='I050'
        triggerSize='default'
        triggerText='Sort'
        actions={sortActions}
      />
      {canCreateChunk && <RecordButton label='New chunk' icon='I074' onClick={startNewChunk} />}
    </ControlBar>
  )

  const chunkControls = (
    <ControlBar
      start={
        !creating && (
          <>
            <Button
              iconLeft='I140'
              aria-label='Previous chunk'
              disabled={!canPrevious}
              onClick={() => guard(() => void navigate('previous').catch(reportArrivalFailure))}
            >
              Previous
            </Button>
            <Button
              iconRight='I032'
              aria-label='Next chunk'
              disabled={!canNext}
              onClick={() => guard(() => void navigate('next').catch(reportArrivalFailure))}
            >
              Next
            </Button>
          </>
        )
      }
    >
      {tokenSummary && (
        <span className={styles.summary} data-type='T043'>
          {tokenSummary}
        </span>
      )}
      <span className={styles.option}>
        <label htmlFor={tokenizerId} data-type='T043'>
          Tokenizer
        </label>
        <Switch
          id={tokenizerId}
          label='Tokenizer'
          checked={tokenizer}
          onCheckedChange={setTokenizer}
        />
      </span>
      {(creating || editable) && (
        <Button
          iconLeft='I072'
          disabled={!dirty || (creating ? createStatus : saveStatus) === 'saving'}
          onClick={() => void save().catch(() => {})}
        >
          {editorSaveLabel}
        </Button>
      )}
    </ControlBar>
  )

  const listColumn = useRef<HTMLDivElement>(null)
  const processing =
    !document || completed
      ? undefined
      : indexing === 'pending'
        ? 'Document processing pending…'
        : indexing === 'processing'
          ? 'Document processing in progress…'
          : indexing === 'failed'
            ? 'Document processing failed'
            : indexing === 'skipped'
              ? `Document skipped${document.processingError ? `: ${document.processingError}` : ''}`
              : 'Document not ready'
  const chunkById = new Map(rows.map((item) => [item.id, item]))
  const chunkRows: ResourceRow[] = completed
    ? rows.map((item) => ({
        id: item.id,
        name: preview(item.content, searchText),
        label: `Chunk ${item.chunkIndex}`,
        onOpen: () => setOpenChunk(item.id),
        cells: {
          index: String(item.chunkIndex),
          tokens: formatTokens(item.tokenCount),
          status: <EnabledStatus enabled={item.enabled} />,
        },
      }))
    : []

  let content: ReactNode
  if (!document) content = null
  else if (creating)
    content = (
      <ChunkEditor
        key='new-chunk'
        mode='create'
        document={document}
        knowledgeBaseId={knowledgeBaseId}
        canEdit
        maxChunkSize={knowledgeBase?.chunkingConfig?.maxSize}
        onDirtyChange={setDirty}
        onSaveStatusChange={() => {}}
        saveRef={saveRef}
        tokenizer={tokenizer}
        onTokenSummaryChange={setTokenSummary}
        onCreated={(chunkId) => void created(chunkId).catch(reportArrivalFailure)}
      />
    )
  else if (openChunkId)
    content = openChunk ? (
      <ChunkEditor
        key={openChunk.id}
        mode='edit'
        chunk={openChunk}
        document={document}
        knowledgeBaseId={knowledgeBaseId}
        canEdit={editable}
        maxChunkSize={knowledgeBase?.chunkingConfig?.maxSize}
        onDirtyChange={setDirty}
        onSaveStatusChange={setSaveStatus}
        saveRef={saveRef}
        tokenizer={tokenizer}
        onTokenSummaryChange={setTokenSummary}
      />
    ) : null
  else
    content = (
      <div ref={listColumn} className={styles.list}>
        {chunkError ? (
          <FailureNotice
            title={list.error ? 'Couldn’t load chunks' : 'Search failed'}
            message={chunkError}
            retrying={list.error ? list.isFetching : searchQuery.isFetching}
            onRetry={() => void (list.error ? list.refetch() : searchQuery.refetch())}
          />
        ) : (
          <ResourceTable
            bounded
            label='Chunks'
            nameLabel='Content'
            columns={CHUNK_COLUMNS}
            rows={chunkRows}
            marks={searchText.trim().split(/\s+/).filter(Boolean)}
            selection={completed && editable ? selection : undefined}
            rowActions={(row) => {
              const target = chunkById.get(row.id)
              return target ? rowActions(target) : []
            }}
            backgroundActions={
              canCreateChunk
                ? [{ id: 'new', label: 'New chunk', icon: 'I074', onSelect: startNewChunk }]
                : []
            }
            bulkActions={[
              ...(disabledCount > 0
                ? [
                    {
                      id: 'enable',
                      label: 'Enable',
                      icon: 'enable' as const,
                      onSelect: () =>
                        void runBulk(
                          'enable',
                          selectedChunks.filter((item) => !item.enabled)
                        ),
                    },
                  ]
                : []),
              ...(enabledCount > 0
                ? [
                    {
                      id: 'disable',
                      label: 'Disable',
                      icon: 'disable' as const,
                      onSelect: () =>
                        void runBulk(
                          'disable',
                          selectedChunks.filter((item) => item.enabled)
                        ),
                    },
                  ]
                : []),
              {
                id: 'delete',
                label: 'Delete',
                icon: 'trash',
                destructive: true,
                onSelect: () => setBulkDeleting(true),
              },
            ]}
            empty={
              processing ??
              (nothingToIndex
                ? 'Nothing to index'
                : searchText.trim() || enabled !== 'all'
                  ? 'No matching chunks'
                  : 'No chunks yet')
            }
          />
        )}
        {completed && !chunkError && totalPages > 1 && (
          <div className={styles.paging}>
            <Pagination
              label='Chunk pages'
              page={currentPage}
              pageCount={totalPages}
              onPageChange={(next) => {
                selection.clear()
                listColumn.current
                  ?.querySelector('[data-scroll-axis="vertical"]')
                  ?.scrollTo({ top: 0 })
                void goToPage(next)
              }}
            />
          </div>
        )}
      </div>
    )

  if (record.missing) notFound()

  return (
    <>
      <WorkspaceRecordPage
        trail={<div onClickCapture={trailGuard}>{trail}</div>}
        actions={documentActions}
        controls={editing ? chunkControls : listControls}
        read={record.read}
        layout='fill'
      >
        {content}
      </WorkspaceRecordPage>
      <AlertDialog
        target={pendingAction}
        onClose={() => setPendingAction(null)}
        title='Unsaved changes'
        description='You have unsaved changes. Discard them?'
        confirmLabel='Discard'
        pendingLabel='Discarding…'
        onConfirm={(action) => {
          setDirty(false)
          setPendingAction(null)
          action.run()
        }}
      />
      <RenameDialog
        target={renaming && document ? { id: documentId, name: document.filename } : null}
        noun='document'
        maxLength={255}
        onClose={() => setRenaming(false)}
        onRename={(_, filename) =>
          updateDocument.mutateAsync({ knowledgeBaseId, documentId, updates: { filename } })
        }
      />
      {tagging && (
        <DocumentTagsModal
          open
          onOpenChange={(open) => {
            if (!open) setTagging(false)
          }}
          knowledgeBaseId={knowledgeBaseId}
          documentId={documentId}
          document={document}
        />
      )}
      <AlertDialog
        target={deletingDocument && document}
        onClose={() => setDeletingDocument(false)}
        title={(target) => `Delete ${target.filename}`}
        description={(target) =>
          target.connectorId
            ? 'Its connector skips it in future syncs. To only hide it from search, disable it instead'
            : `This also deletes its ${plural(target.chunkCount, 'chunk')} and cannot be undone`
        }
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async () => {
          await deleteDocument.mutateAsync({ knowledgeBaseId, documentId })
          router.push(knowledgeBaseHref(workspaceId, knowledgeBaseId, hrefFor))
        }}
      />
      <AlertDialog
        target={deletingChunk}
        onClose={() => setDeletingChunk(null)}
        title={(target) => `Delete chunk #${target.chunkIndex}`}
        description='This cannot be undone'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (target) => {
          await deleteChunk.mutateAsync({ knowledgeBaseId, documentId, chunkId: target.id })
          if (selection.selected.has(target.id)) selection.toggle(target.id, false, false)
        }}
      />
      <AlertDialog
        target={bulkDeleting && selectedChunks.length > 0 ? selectedChunks.length : null}
        onClose={() => setBulkDeleting(false)}
        title={(count) => `Delete ${plural(count, 'chunk')}`}
        description='This cannot be undone'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={() => runBulk('delete', selectedChunks)}
      />
    </>
  )
}
