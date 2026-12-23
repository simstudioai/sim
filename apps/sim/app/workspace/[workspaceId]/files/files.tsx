'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Avatar,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  type ChipDropdownOption,
  ChipSwitch,
  Columns2,
  Eye,
  Folder,
  FolderPlus,
  Pencil,
  Plus,
  toast,
  Trash,
  Upload,
  useCopyToClipboard,
} from '@sim/emcn'
import { Download, Share } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { noop } from '@sim/utils/helpers'
import { useQueryClient } from '@tanstack/react-query'
import dynamic from 'next/dynamic'
import { useParams, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import { type SettingsAction, SettingsActionChip } from '@/components/settings/settings-header'
import { LoadingStatus } from '@/components/ui/loading-status'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useLimitUpgradeToast } from '@/lib/billing/client'
import { captureEvent } from '@/lib/posthog/client'
import {
  type FileDownloadSource,
  triggerArchiveDownload,
  triggerFileDownload,
} from '@/lib/uploads/client/download'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { MAX_WORKSPACE_FILE_SIZE } from '@/lib/uploads/shared/types'
import {
  formatFileSize,
  getMimeTypeFromExtension,
  isArchiveFileName,
} from '@/lib/uploads/utils/file'
import {
  fileBrowserTypeLabel,
  isFileBrowserSize,
  isFileBrowserType,
} from '@/lib/workspace-files/browser'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import { FindBar } from '@/app/workspace/[workspaceId]/components/find-bar/find-bar'
import { useFindShortcut } from '@/app/workspace/[workspaceId]/components/find-bar/use-find-shortcut'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders'
import {
  breadcrumbFolderChain,
  buildDescendantIndex,
  buildMoveOptionsExcludingSubtrees,
  EMPTY_LOCATION_CELL,
  FOLDER_LOCATION_COLUMN,
  folderBreadcrumbItems,
  FOLDERED_RESOURCE_HEADERS,
  folderedResourceListHref,
  folderLocationLabel,
  folderRowId,
  FoldersLoadError,
  isSearchingResources,
  parseFolderedRowId,
  parseMoveOptionValue,
  scopeFolderedItems,
  splitFolderedRowIds,
  useFolderRowDragDrop,
} from '@/app/workspace/[workspaceId]/components/folders'
import { ResourceActionBar } from '@/app/workspace/[workspaceId]/components/resource/components/action-bar'
import { ownerCell } from '@/app/workspace/[workspaceId]/components/resource/components/owner-cell'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import type {
  FilterTag,
  SearchConfig,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import {
  ResourceFilterPanel,
  ResourceFilterSection,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import type {
  ResourceColumn,
  ResourceRow,
  ResourceTableHandle,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  EMPTY_CELL_PLACEHOLDER,
  Resource,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { resourceListState } from '@/app/workspace/[workspaceId]/components/resource/resource-list-state'
import { selectionLabel } from '@/app/workspace/[workspaceId]/components/resource/selection-label'
import { useResourceRowSelection } from '@/app/workspace/[workspaceId]/components/resource/use-resource-row-selection'
import { UnsavedChangesModal } from '@/app/workspace/[workspaceId]/components/unsaved-changes-modal'
import { DeleteConfirmModal } from '@/app/workspace/[workspaceId]/files/components/delete-confirm-modal'
import { FileRowContextMenu } from '@/app/workspace/[workspaceId]/files/components/file-row-context-menu'
import {
  isCsvStreamOnly,
  isMarkdownFile,
  isPreviewable,
  isTextEditable,
  type PreviewMode,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-capabilities'
import {
  FileControlsProvider,
  FileControlsSlot,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-controls'
import { FileDocAvatars } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/file-doc-avatars'
import { FileDocRoomProvider } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/file-doc-room-context'
import { FilesListContextMenu } from '@/app/workspace/[workspaceId]/files/components/files-list-context-menu'
import {
  canOpenFileShare,
  ShareModal,
  useCanOpenFileShare,
} from '@/app/workspace/[workspaceId]/files/components/share-modal'
import { useWorkspaceFilesRoom } from '@/app/workspace/[workspaceId]/files/hooks/use-workspace-files-room'
import { mergeFileListEntries } from '@/app/workspace/[workspaceId]/files/list-entries'
import FilesLoading from '@/app/workspace/[workspaceId]/files/loading'
import {
  filesBrowserListParams,
  filesFilterParsers,
  filesFilterUrlKeys,
  filesListPreferenceConfig,
  filesParsers,
  filesSortParams,
  filesUrlKeys,
} from '@/app/workspace/[workspaceId]/files/search-params'
import {
  DEFAULT_UNTITLED_NAME,
  deriveMarkdownFileName,
  isUntitledName,
  renameToUniqueMarkdownName,
  uniqueMarkdownName,
} from '@/app/workspace/[workspaceId]/files/untitled-title'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { usePinItem, usePinnedIds, useUnpinItem } from '@/hooks/queries/pinned-items'
import { usePinnedWorkspaceFiles } from '@/hooks/queries/pinned-workspace-files'
import { useWorkspaceMembersQuery, type WorkspaceMember } from '@/hooks/queries/workspace'
import {
  useBulkArchiveWorkspaceFileItems,
  useCreateWorkspaceFileFolder,
  useExtractWorkspaceFile,
  useMoveWorkspaceFileItems,
  useUpdateWorkspaceFileFolder,
  useWorkspaceFileFolders,
  type WorkspaceFileFolderApi,
} from '@/hooks/queries/workspace-file-folders'
import {
  getWorkspaceFileRecordQueryOptions,
  getWorkspaceFileSearchQueryOptions,
  isWorkspaceFileNameTaken,
  useCreateWorkspaceFile,
  useDeleteWorkspaceFile,
  useRenameWorkspaceFile,
  useUploadWorkspaceFileBatch,
  useWorkspaceFileFolderSizes,
  useWorkspaceFileList,
  useWorkspaceFileRecord,
  workspaceFileRecordState,
} from '@/hooks/queries/workspace-files'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { usePostHog } from '@/hooks/use-posthog'
import { useResourceListPreferences } from '@/hooks/use-resource-list-preferences'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'
import { useInFlightUploadsStore } from '@/stores/in-flight-uploads/store'
import type { ResourceListPreference } from '@/stores/resource-list-preferences'

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'
type FileResourceItem =
  | { kind: 'file'; id: string; file: WorkspaceFileRecord }
  | { kind: 'folder'; id: string; folder: WorkspaceFileFolderApi }

const logger = createLogger('Files')

/**
 * The viewer brings every renderer a file can open in (charts, PDF, Office documents, the code
 * and rich-text editors), so the list loads it only when a file opens. Hovering a file row or
 * the New file action starts the download first. Capability checks come from
 * `file-capabilities`, not the `file-viewer` barrel, which would pull the viewer back in.
 */
const loadFileViewer = () =>
  import('@/app/workspace/[workspaceId]/files/components/file-viewer/file-viewer')
const FileViewer = dynamic(() => loadFileViewer().then((m) => m.FileViewer), {
  loading: () => null,
})
const prefetchFileViewer = () => {
  loadFileViewer().catch(() => {})
}

/**
 * This list's private drag MIME, so a drag started on another list is never mistaken for one of
 * these rows.
 */
const FILE_ROW_DRAG_MIME = 'application/x-sim-workspace-file-rows'

const FILES_HEADER = FOLDERED_RESOURCE_HEADERS.file

/** The control bar's Download while the file is still being read, so the bar doesn't move. */
const PENDING_DOWNLOAD_CHIP = (
  <SettingsActionChip
    action={{ label: 'Download', icon: Download, onSelect: noop, disabled: true }}
    mobileIconOnly
  />
)

const FOLDER_ICON = <Folder className='size-3.5' />

/** Folders' value in the `type` column — also their sort key when that column is active. */
const FOLDER_TYPE_LABEL = 'Folder' as const

/**
 * Debounce window for `search` URL writes and the server search they drive; the input
 * itself stays instant. Intentionally shorter than the shared `SEARCH_DEBOUNCE_MS` (300).
 */
const FILES_SEARCH_DEBOUNCE_MS = 200 as const

/** Failed uploads a batch's error toast names before summing up the rest. */
const MAX_LISTED_UPLOAD_FAILURES = 3

const COLUMNS: ResourceColumn[] = [
  { id: 'name', header: 'Name', widthMultiplier: 1.15 },
  { id: 'size', header: 'Size', widthMultiplier: 0.85, dropOrder: 5 },
  { id: 'type', header: 'Type', widthMultiplier: 1.0, dropOrder: 3 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 6 },
]

/**
 * Deliberately absent from {@link filesSortParams}, so the location column is not offered in
 * the sort menu — those columns are a URL contract, and ordering by path is not worth
 * persisting in a shared link before anyone asks for it.
 */
const SEARCH_COLUMNS: ResourceColumn[] = [...COLUMNS, FOLDER_LOCATION_COLUMN]

const EMPTY_WORKSPACE_FILES: WorkspaceFileRecord[] = []

/**
 * Each file record's Type label, computed once: cached records are immutable, so a label keyed
 * by the record holds until the record itself is replaced.
 */
const TYPE_LABELS = new WeakMap<WorkspaceFileRecord, string>()

function typeLabelOf(file: WorkspaceFileRecord): string {
  let label = TYPE_LABELS.get(file)
  if (label === undefined) {
    label = fileBrowserTypeLabel(file.type, file.name)
    TYPE_LABELS.set(file, label)
  }
  return label
}
const EMPTY_WORKSPACE_FILE_FOLDERS: WorkspaceFileFolderApi[] = []
const EMPTY_FIND_MATCH_IDS: readonly string[] = Object.freeze([])

/** How many similarly named files a derived title is made unique against. */
const TITLE_SIBLING_LIMIT = 50

const hasExternalFiles = (dataTransfer: DataTransfer): boolean =>
  dataTransfer.types.includes('Files')

function getDroppedFiles(dataTransfer: DataTransfer): File[] {
  if (dataTransfer.items.length === 0) return Array.from(dataTransfer.files)
  const files: File[] = []
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== 'file') continue
    const entry = item.webkitGetAsEntry?.()
    if (entry?.isDirectory) {
      toast.error(`Couldn't upload the folder "${entry.name}"`, {
        description: 'Create a folder in Files, then upload the files inside it',
      })
      continue
    }
    const file = item.getAsFile()
    if (file) files.push(file)
  }
  return files
}

export function Files() {
  return (
    <PermissionAccessBoundary configKey='hideFilesTab'>
      <FilesContent />
    </PermissionAccessBoundary>
  )
}

function FilesContent() {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve())
  const saveRef = useRef<(() => Promise<void>) | null>(null)
  const downloadSourceRef = useRef<FileDownloadSource | null>(null)
  const discardRef = useRef<(() => void) | null>(null)

  const params = useParams()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [{ folderId: currentFolderId, new: isNewFile, shareFileId }, setFilesParams] =
    useQueryStates(filesParsers, filesUrlKeys)
  const workspaceId = params?.workspaceId as string

  const posthog = usePostHog()
  const posthogRef = useRef(posthog)
  posthogRef.current = posthog

  const fileIdFromRoute =
    typeof params?.fileId === 'string' && params.fileId.length > 0 ? params.fileId : null
  const userPermissions = useUserPermissionsContext()
  const canEdit = userPermissions.canEdit === true
  const { hasEditRole, editPausedReason } = userPermissions
  const editPaused = useMemo(
    () => ({ disabled: Boolean(editPausedReason), disabledReason: editPausedReason }),
    [editPausedReason]
  )
  const { isCapabilityAllowed } = usePermissionConfig()
  const canDownloadArchive = isCapabilityAllowed('files.bulk_download')
  const { copy: copyToClipboard } = useCopyToClipboard()

  // Joined for the live file tree: a `workspace-files-changed` broadcast invalidates the
  // browser. "Who's in this file" comes from the file-doc room (see FileDocRoomProvider),
  // not from who's browsing the Files section.
  useWorkspaceFilesRoom(workspaceId)

  const foldersQuery = useWorkspaceFileFolders(workspaceId)
  const {
    data: folders = EMPTY_WORKSPACE_FILE_FOLDERS,
    isSuccess: foldersLoaded,
    isPlaceholderData: foldersArePlaceholder,
    isError: foldersFailed,
  } = foldersQuery
  /** Matches `FolderNavigation.foldersResolved`, which the other resource pages read. */
  const foldersResolved = foldersLoaded && !foldersArePlaceholder
  /** Matches `FolderNavigation.foldersSettled`: a trail waiting on folders lets go on failure too. */
  const foldersSettled = foldersResolved || foldersFailed
  const { data: members, isError: membersFailed } = useWorkspaceMembersQuery(workspaceId)
  const pinnedFileIds = usePinnedIds(workspaceId, 'file')
  // Folders pin under their own resource type, so their pinned set is a separate query.
  const pinnedFolderIds = usePinnedIds(workspaceId, 'folder')
  const pinItem = usePinItem()
  const unpinItem = useUnpinItem()
  const membersById = useMemo(() => {
    const map = new Map<string, WorkspaceMember>()
    for (const member of members ?? []) map.set(member.userId, member)
    return map
  }, [members])
  const uploadFileBatch = useUploadWorkspaceFileBatch()
  const createWorkspaceFile = useCreateWorkspaceFile()
  const notifyLimit = useLimitUpgradeToast()
  const deleteFile = useDeleteWorkspaceFile()
  const renameFile = useRenameWorkspaceFile()
  const createFolder = useCreateWorkspaceFileFolder()
  const extractFile = useExtractWorkspaceFile()
  const updateFolder = useUpdateWorkspaceFileFolder()
  const moveItems = useMoveWorkspaceFileItems()
  const bulkArchiveItems = useBulkArchiveWorkspaceFileItems()

  const {
    isOpen: isContextMenuOpen,
    position: contextMenuPosition,
    handleContextMenu: openContextMenu,
    closeMenu: closeContextMenu,
  } = useContextMenu()

  const {
    isOpen: isListContextMenuOpen,
    position: listContextMenuPosition,
    handleContextMenu: handleListContextMenu,
    closeMenu: closeListContextMenu,
  } = useContextMenu()

  const justCreatedFileIdRef = useRef<string | null>(null)

  const [uploadProgress, setUploadProgress] = useState({
    completed: 0,
    total: 0,
    currentPercent: 0,
  })
  /** An upload batch is in flight exactly while a total is set — matches the Tables page. */
  const uploading = uploadProgress.total > 0
  const [isDraggingOver, setIsDraggingOver] = useState(false)
  const dragCounterRef = useRef(0)
  /**
   * Takes down the "Drop to upload" overlay.
   *
   * Every path that consumes an OS file drag has to call this, including the one that never
   * reaches the page-level handler: a drop on a folder row is handled by the drag hook, which
   * stops propagation, so `handleDrop` below never runs and the counter it would have zeroed
   * keeps the overlay on screen over the finished upload.
   */
  const dismissUploadOverlay = useCallback(() => {
    dragCounterRef.current = 0
    setIsDraggingOver(false)
  }, [])
  const [
    { search: urlSearchTerm, type: typeFilter, size: sizeFilter, uploadedBy: uploadedByFilter },
    setFileFilters,
  ] = useQueryStates(filesFilterParsers, filesFilterUrlKeys)

  /**
   * The input is controlled directly by the instant nuqs value; only the URL
   * write is debounced. The list query below reads a debounced value so it does
   * not search on every keystroke.
   */
  const setSearchTerm = useDebouncedSearchSetter(
    (value, options) => setFileFilters({ search: value }, options),
    { debounceMs: FILES_SEARCH_DEBOUNCE_MS }
  )
  const debouncedSearchTerm = useSearchFilterValue(urlSearchTerm, FILES_SEARCH_DEBOUNCE_MS)

  /**
   * Files' equivalent of `useFolderNavigation`'s `openFolder`, which Tables and Knowledge
   * use — kept local because this page owns its own param group and has to clear `new` in
   * the same batch. Change the two together.
   *
   * Opens a folder, clearing any active query on the way in. Search spans every folder, so a
   * folder in the results is a destination the user picked out of them — not a narrower place
   * to keep searching. Carrying the term across would filter the folder they just opened down
   * to the same matches they were already looking at, which is how this read as "the folder is
   * empty".
   *
   * The writes land in one URL update: nuqs batches same-tick writes across param groups and
   * escalates the batch to `push`, so this stays a single history entry and Back returns to
   * the results that led here.
   */
  const navigateToFolder = useCallback(
    (folderId: string | null, options?: { history?: 'push' | 'replace' }) => {
      setSearchTerm('')
      void setFilesParams({ folderId, new: null }, options)
    },
    [setSearchTerm, setFilesParams]
  )

  const {
    sort: sortColumn,
    dir: sortDirection,
    activeSort,
    onSort: applyUrlSort,
  } = useUrlSort(filesSortParams, filesFilterUrlKeys)

  const currentListPreference = useMemo<ResourceListPreference>(
    () => ({
      sort: { column: sortColumn, direction: sortDirection },
      filters: {
        type: typeFilter,
        size: sizeFilter,
        uploadedBy: uploadedByFilter,
      },
    }),
    [sortColumn, sortDirection, typeFilter, sizeFilter, uploadedByFilter]
  )

  const applyListPreference = useCallback(
    (preference: ResourceListPreference) => {
      void setFileFilters({
        type: preference.filters.type.filter(isFileBrowserType),
        size: preference.filters.size.filter(isFileBrowserSize),
        uploadedBy: [...preference.filters.uploadedBy],
      })
      applyUrlSort(preference.sort.column, preference.sort.direction)
    },
    [applyUrlSort, setFileFilters]
  )

  const {
    isReady: isListPreferenceReady,
    setFilter: setListFilter,
    clearFilters: clearFileFilters,
    setSort: setListSort,
    clearSort: clearListSort,
  } = useResourceListPreferences({
    workspaceId,
    config: filesListPreferenceConfig,
    preference: currentListPreference,
    applyPreference: applyListPreference,
    enabled: fileIdFromRoute === null,
  })

  const setTypeFilter = useCallback(
    (next: string[]) => setListFilter('type', next),
    [setListFilter]
  )
  const setSizeFilter = useCallback(
    (next: string[]) => setListFilter('size', next),
    [setListFilter]
  )
  const setUploadedByFilter = useCallback(
    (next: string[]) => setListFilter('uploadedBy', next),
    [setListFilter]
  )

  /**
   * A query stops scoping the list to the open folder — see {@link scopeFolderedItems}. A
   * matching folder anywhere in the workspace is a result in its own right, since opening it
   * is often what the user was looking for.
   */
  const isSearching = isSearchingResources(debouncedSearchTerm)
  const isFilteringFiles =
    typeFilter.length > 0 || sizeFilter.length > 0 || uploadedByFilter.length > 0
  /** The open file, from the list it was clicked in when that is cached, else its own record. */
  const selectedFileRecord = useWorkspaceFileRecord(workspaceId, fileIdFromRoute ?? '', {
    enabled: fileIdFromRoute !== null,
  })
  const selectedFileData = isBlockingQueryError(selectedFileRecord)
    ? undefined
    : selectedFileRecord.data
  const selectedFile = fileIdFromRoute ? selectedFileData : null
  const canShareSelected = useCanOpenFileShare(workspaceId, selectedFile?.id)
  const routedFile = fileIdFromRoute
    ? workspaceFileRecordState({ data: selectedFileData, isError: selectedFileRecord.isError })
    : 'none'
  /** A route naming no live file falls back to the list, which is then what is shown. */
  const isRoutedFileMissing = routedFile === 'missing'
  /** A remembered sort or filter is applied before the list is read, so it is read once. */
  const isListOpen = (fileIdFromRoute === null || isRoutedFileMissing) && isListPreferenceReady

  /**
   * The open folder's files (or, while searching, matches from every folder), a server-sorted,
   * server-filtered page at a time; scrolling to the end of the table loads the next.
   */
  const fileList = useWorkspaceFileList(
    workspaceId,
    filesBrowserListParams({
      folderId: currentFolderId,
      search: debouncedSearchTerm,
      sort: sortColumn,
      dir: sortDirection,
      type: typeFilter,
      size: sizeFilter,
      uploadedBy: uploadedByFilter,
    }),
    { enabled: isListOpen }
  )
  const { isLoading, isPlaceholderData, error } = fileList
  if (error) {
    logger.error('Failed to load files:', error)
  }
  const fileListBlocked = isBlockingQueryError(fileList)
  const fileListData = fileListBlocked ? undefined : fileList.data
  const pagedFiles = fileListData?.files ?? EMPTY_WORKSPACE_FILES

  /**
   * A folder's pinned files lead it whether or not a page has reached them, so they are looked
   * up by id. A search or filter narrows the list to its own results, which pin among themselves.
   */
  const pinsLeadFolder = !isSearching && !isFilteringFiles
  const pinnedInFolder = usePinnedWorkspaceFiles(workspaceId, currentFolderId, {
    enabled: isListOpen && pinsLeadFolder,
  })
  const pinnedFolderFiles = pinsLeadFolder ? pinnedInFolder.files : EMPTY_WORKSPACE_FILES

  /**
   * Every file the list has loaded, indexed once. The drag hook resolves each dragged row's
   * placement inside `dragover`, which fires continuously — a linear scan there is
   * O(selection x resources) per event. Rows only ever act on files the list has shown.
   */
  const fileById = useMemo(() => {
    const byId = new Map<string, WorkspaceFileRecord>()
    for (const file of pinnedFolderFiles) byId.set(file.id, file)
    for (const file of pagedFiles) byId.set(file.id, file)
    return byId
  }, [pinnedFolderFiles, pagedFiles])
  const fileByIdRef = useRef(fileById)
  fileByIdRef.current = fileById

  const [creatingFile, setCreatingFile] = useState(false)
  const [isDirty, setIsDirty] = useState(false)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [previewMode, setPreviewMode] = useState<PreviewMode>(() => {
    if (isNewFile) return 'editor'
    if (fileIdFromRoute) return selectedFile && isPreviewable(selectedFile) ? 'preview' : 'editor'
    return 'preview'
  })
  const [showUnsavedChangesAlert, setShowUnsavedChangesAlert] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [extractTargetId, setExtractTargetId] = useState<string | null>(null)
  const extractTarget = extractTargetId ? (fileById.get(extractTargetId) ?? null) : null
  const contextMenuItemRef = useRef<FileResourceItem | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{
    fileIds: string[]
    folderIds: string[]
    name: string
  } | null>(null)

  const listRename = useInlineRename({
    onSave: (rowId, name) => {
      const parsed = parseFolderedRowId(rowId)
      if (parsed.kind === 'folder') {
        return updateFolder.mutateAsync({ workspaceId, folderId: parsed.id, updates: { name } })
      }
      return renameFile.mutateAsync({ workspaceId, fileId: parsed.id, name })
    },
  })

  const headerRename = useInlineRename({
    onSave: (fileId, name) => renameFile.mutateAsync({ workspaceId, fileId, name }),
  })

  const breadcrumbRename = useInlineRename({
    onSave: (folderId, name) =>
      updateFolder.mutateAsync({ workspaceId, folderId, updates: { name } }),
  })

  const selectedFileRef = useRef(selectedFile)
  selectedFileRef.current = selectedFile

  /**
   * While a file is still untitled, name it after the leading heading the user types in its editor. The
   * editor reports the heading once the user finishes it — possibly on unmount, after the route has
   * already moved to another file, so the file is looked up by the id it reports rather than read from
   * the current selection. Re-checks the file is still untitled, derives a unique `.md` name among its
   * folder siblings, and renames. A no-op once the file has a real name.
   */
  const handleDeriveTitleFromHeading = useCallback(
    async (fileId: string, headingText: string) => {
      try {
        const currentFile = await queryClient.fetchQuery(
          getWorkspaceFileRecordQueryOptions(queryClient, workspaceId, fileId)
        )
        if (!currentFile || !isUntitledName(currentFile.name)) return
        const derived = deriveMarkdownFileName(headingText)
        if (!derived) return
        /** The folder's files whose names could collide: every `<title>…` the search can name. */
        const similar = await queryClient.fetchQuery({
          ...getWorkspaceFileSearchQueryOptions(workspaceId, {
            q: derived.replace(/\.md$/i, ''),
            folderId: currentFile.folderId ?? null,
            recursive: false,
            limit: TITLE_SIBLING_LIMIT,
          }),
          staleTime: 0,
        })
        const siblingNames = new Set(
          similar.filter((file) => file.id !== currentFile.id).map((file) => file.name)
        )
        if (uniqueMarkdownName(derived, siblingNames) === currentFile.name) return
        /** The search reaches at most its limit of siblings; the server catches any it missed. */
        await renameToUniqueMarkdownName(
          derived,
          siblingNames,
          (name) =>
            renameFile.mutateAsync({ workspaceId, fileId: currentFile.id, name, quiet: true }),
          isWorkspaceFileNameTaken
        )
      } catch (err) {
        logger.error('Failed to auto-name file from heading:', err)
      }
    },
    [queryClient, workspaceId]
  )

  /** Opens for a deep link too, once the id resolves to a live file. */
  const { data: shareFile } = useWorkspaceFileRecord(workspaceId, shareFileId ?? '', {
    enabled: Boolean(shareFileId),
  })
  const shareModal =
    shareFileId && shareFile ? (
      <ShareModal
        open
        onOpenChange={(open) =>
          !open && setFilesParams({ shareFileId: null }, { history: 'replace' })
        }
        workspaceId={workspaceId}
        fileId={shareFile.id}
        fileName={shareFile.name}
        initialShare={shareFile.share ?? null}
      />
    ) : null

  const folderById = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders])
  const folderByIdRef = useRef(folderById)
  folderByIdRef.current = folderById

  const visibleFolders = useMemo(
    () =>
      scopeFolderedItems(folders, {
        currentFolderId,
        search: debouncedSearchTerm,
        getParentId: (folder) => folder.parentId ?? null,
        getSearchText: (folder) => [folder.name],
      }),
    [folders, currentFolderId, debouncedSearchTerm]
  )

  /** Each shown folder's whole-subtree size, rolled up on the server per parent folder. */
  const folderSizeParents = isSearching
    ? visibleFolders.map((folder) => folder.parentId ?? null)
    : [currentFolderId]
  const folderSizes = useWorkspaceFileFolderSizes(workspaceId, folderSizeParents, {
    enabled: isListOpen,
  })

  /**
   * Folders interleave with the server-ordered files as ONE list — a folder never outranks a
   * file it ties with, so a pinned file reaches the top of the list rather than the top of the
   * file section. See {@link mergeFileListEntries} for how a folder is placed among pages that
   * have not all loaded.
   */
  const sortedEntries = useMemo(
    () =>
      mergeFileListEntries<WorkspaceFileFolderApi, WorkspaceFileRecord>({
        folders: visibleFolders,
        files: pagedFiles,
        pinnedFiles: pinnedFolderFiles,
        hasMore: fileList.hasNextPage,
        pinnedFolderIds,
        pinnedFileIds,
        folderKey: (folder) =>
          sortColumn === 'size'
            ? (folderSizes.get(folder.id)?.sizeBytes ?? 0)
            : sortColumn === 'type'
              ? FOLDER_TYPE_LABEL
              : sortColumn === 'created'
                ? new Date(folder.createdAt).getTime()
                : sortColumn === 'updated'
                  ? new Date(folder.updatedAt).getTime()
                  : sortColumn === 'owner'
                    ? (membersById.get(folder.userId)?.name ?? null)
                    : folder.name,
        fileKey: (file) =>
          sortColumn === 'size'
            ? file.size
            : sortColumn === 'type'
              ? typeLabelOf(file)
              : sortColumn === 'created'
                ? new Date(file.uploadedAt).getTime()
                : sortColumn === 'updated'
                  ? new Date(file.updatedAt).getTime()
                  : sortColumn === 'owner'
                    ? (membersById.get(file.uploadedBy)?.name ?? null)
                    : file.name,
        direction: sortDirection,
      }),
    [
      visibleFolders,
      pagedFiles,
      pinnedFolderFiles,
      fileList.hasNextPage,
      pinnedFolderIds,
      pinnedFileIds,
      folderSizes,
      membersById,
      sortColumn,
      sortDirection,
    ]
  )

  /**
   * Each file's row, built once per record and pin state: loading another page appends rows
   * without rebuilding the ones already on screen. Reset when what every row reads changes.
   */
  const fileRowCache = useMemo(
    () => new WeakMap<WorkspaceFileRecord, { pinned: boolean; row: ResourceRow }>(),
    [membersById, folderById, isSearching]
  )

  const baseRows: ResourceRow[] = useMemo(
    () =>
      sortedEntries.map((item): ResourceRow => {
        const { pinned } = item
        if (item.kind === 'folder') {
          const { folder } = item
          const totalSize = folderSizes.get(folder.id)?.sizeBytes ?? 0
          return {
            id: folderRowId(folder.id),
            cells: {
              name: {
                icon: FOLDER_ICON,
                label: folder.name,
                pinned,
              },
              size: {
                label: totalSize > 0 ? formatFileSize(totalSize) : EMPTY_CELL_PLACEHOLDER,
              },
              type: {
                icon: FOLDER_ICON,
                label: FOLDER_TYPE_LABEL,
              },
              created: timeCell(folder.createdAt),
              owner: ownerCell(folder.userId, membersById),
              updated: timeCell(folder.updatedAt),
              /**
               * A folder's location is its parent's path, not its own. Built only while
               * searching: the column is absent otherwise, so resolving an ancestor chain
               * per row would be work every row throws away.
               */
              location: isSearching
                ? {
                    label: folderLocationLabel(folder.parentId, folderById, FILES_HEADER.rootLabel),
                  }
                : EMPTY_LOCATION_CELL,
            },
          }
        }

        const { file } = item
        const cached = fileRowCache.get(file)
        if (cached && cached.pinned === pinned) return cached.row
        const Icon = getDocumentIcon(file.type || '', file.name)
        const row: ResourceRow = {
          id: file.id,
          cells: {
            name: {
              icon: <Icon className='size-3.5' />,
              label: file.name,
              pinned,
            },
            size: {
              label: formatFileSize(file.size),
            },
            type: {
              icon: <Icon className='size-3.5' />,
              label: typeLabelOf(file),
            },
            created: timeCell(file.uploadedAt),
            owner: ownerCell(file.uploadedBy, membersById),
            updated: timeCell(file.updatedAt),
            location: isSearching
              ? { label: folderLocationLabel(file.folderId, folderById, FILES_HEADER.rootLabel) }
              : EMPTY_LOCATION_CELL,
          },
        }
        fileRowCache.set(file, { pinned, row })
        return row
      }),
    [sortedEntries, membersById, folderSizes, folderById, isSearching, fileRowCache]
  )

  const rows: ResourceRow[] = useMemo(() => {
    if (!listRename.editingId) return baseRows
    return baseRows.map((row) => {
      if (row.id !== listRename.editingId) return row
      return {
        ...row,
        cells: {
          ...row.cells,
          name: {
            ...row.cells.name,
            editing: {
              value: listRename.editValue,
              onChange: listRename.setEditValue,
              onSubmit: listRename.submitRename,
              onCancel: listRename.cancelRename,
              disabled: listRename.isSaving,
            },
          },
        },
      }
    })
  }, [baseRows, listRename.editingId, listRename.editValue, listRename.isSaving])

  // Find (Cmd/Ctrl+F): the shared find bar over the loaded rows, stepping
  // through rows whose name matches. It searches what is on screen, so matching
  // is synchronous — no debounce or loading states; the search box searches the
  // whole workspace.
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findIndex, setFindIndex] = useState(0)
  const findInputRef = useRef<HTMLInputElement>(null)
  const tableApiRef = useRef<ResourceTableHandle | null>(null)

  const trimmedFindQuery = findQuery.trim().toLowerCase()
  const findMatchIds = useMemo<readonly string[]>(() => {
    if (!findOpen || trimmedFindQuery.length === 0) return EMPTY_FIND_MATCH_IDS
    const ids = rows
      .filter((row) => (row.cells.name?.label ?? '').toLowerCase().includes(trimmedFindQuery))
      .map((row) => row.id)
    return ids.length > 0 ? ids : EMPTY_FIND_MATCH_IDS
  }, [rows, findOpen, trimmedFindQuery])
  const findMatchIdsRef = useRef(findMatchIds)
  findMatchIdsRef.current = findMatchIds
  const findIndexRef = useRef(findIndex)
  findIndexRef.current = findIndex

  const goToFindMatch = useCallback((index: number) => {
    const matches = findMatchIdsRef.current
    if (matches.length === 0) return
    const wrapped = ((index % matches.length) + matches.length) % matches.length
    setFindIndex(wrapped)
    tableApiRef.current?.scrollToRow(matches[wrapped])
  }, [])

  /**
   * A new term resets to and reveals its first match. Keyed on the term, not
   * the match set: rows regenerate on renames, uploads and SSE refreshes, and
   * re-revealing then would yank a user who has stepped elsewhere back to
   * match one.
   */
  useEffect(() => {
    setFindIndex(0)
    if (trimmedFindQuery.length === 0) return
    const first = findMatchIdsRef.current[0]
    if (first) tableApiRef.current?.scrollToRow(first)
  }, [trimmedFindQuery])

  const handleFindNext = useCallback(() => {
    goToFindMatch(findIndexRef.current + 1)
  }, [goToFindMatch])

  const handleFindPrev = useCallback(() => {
    goToFindMatch(findIndexRef.current - 1)
  }, [goToFindMatch])

  /** Closing clears the search: term, highlights and cursor all go. */
  const handleFindClose = useCallback(() => {
    setFindOpen(false)
    setFindQuery('')
    setFindIndex(0)
  }, [])

  /**
   * Rows for the table, with the active term tinted into matching name cells.
   * Layered over `rows` so selection, drag-drop and keyboard nav keep reading
   * the canonical list.
   */
  const displayRows: ResourceRow[] = useMemo(() => {
    if (findMatchIds.length === 0) return rows
    const matchSet = new Set(findMatchIds)
    return rows.map((row) =>
      matchSet.has(row.id)
        ? { ...row, cells: { ...row.cells, name: { ...row.cells.name, highlight: findQuery } } }
        : row
    )
  }, [rows, findMatchIds, findQuery])

  const visibleRowIds = useMemo(() => rows.map((row) => row.id), [rows])

  const {
    selectedRowIds,
    selectable: selectableConfig,
    replaceSelection,
    clearSelection,
  } = useResourceRowSelection({
    visibleRowIds,
    isKeyboardBlocked: () => Boolean(fileIdFromRoute) || listRename.editingId !== null,
    onDeleteSelected: () => handleBulkDelete(),
  })

  const { folderIds: selectedFolderIds, resourceIds: selectedFileIds } = useMemo(
    () => splitFolderedRowIds(selectedRowIds),
    [selectedRowIds]
  )

  const descendantFolderIdsByFolderId = useMemo(() => buildDescendantIndex(folders), [folders])

  const uploadFiles = (filesToUpload: File[], targetFolderId = currentFolderId) => {
    const uploadBatch = async () => {
      if (!workspaceId || filesToUpload.length === 0 || !canEdit) return

      /**
       * Uploads land in a folder, but a live query is showing results from across the
       * workspace and an uploaded name rarely matches it — the new rows would not render and
       * the upload would read as having failed. Cleared up front so the list is already
       * showing the destination as the progress counter runs.
       */
      setSearchTerm('')

      const oversized: string[] = []
      const allowedFiles = filesToUpload.filter((f) => {
        if (f.size > MAX_WORKSPACE_FILE_SIZE) {
          oversized.push(f.name)
          return false
        }
        return true
      })
      if (oversized.length > 0) {
        toast.error(
          oversized.length === 1
            ? `Couldn't upload "${oversized[0]}"`
            : `Couldn't upload ${oversized.length} files`,
          { description: 'Files can be up to 5 GiB' }
        )
      }

      if (allowedFiles.length === 0) return

      try {
        setUploadProgress({ completed: 0, total: allowedFiles.length, currentPercent: 0 })

        const results = await uploadFileBatch({
          workspaceId,
          files: allowedFiles,
          folderId: targetFolderId,
          onProgress: ({ percent }) => {
            setUploadProgress((prev) => ({ ...prev, currentPercent: percent }))
          },
          onFileSettled: (index) => {
            setUploadProgress({
              completed: index + 1,
              total: allowedFiles.length,
              currentPercent: 0,
            })
          },
        })

        const failures: { name: string; message: string }[] = []
        let storageLimitMessage: string | null = null
        for (const [index, result] of results.entries()) {
          if (result.status === 'fulfilled') continue
          const { name } = allowedFiles[index]
          const message = getErrorMessage(result.reason)
          logger.error('Error uploading file', { fileName: name, error: message })
          if (/storage limit/i.test(message)) storageLimitMessage ??= message
          else failures.push({ name, message })
        }
        if (storageLimitMessage)
          notifyLimit('storage', "Couldn't upload files", storageLimitMessage)
        const uploadedCount = results.filter((result) => result.status === 'fulfilled').length
        if (failures.length > 0) {
          const listed = failures
            .slice(0, MAX_LISTED_UPLOAD_FAILURES)
            .map(({ name, message }) => `${name}: ${message}`)
            .join('; ')
          const unlisted = failures.length - MAX_LISTED_UPLOAD_FAILURES
          const description = unlisted > 0 ? `${listed}; and ${unlisted} more` : listed
          const title =
            uploadedCount > 0
              ? `Uploaded ${uploadedCount} of ${results.length} files`
              : failures.length === 1
                ? `Couldn't upload "${failures[0].name}"`
                : `Couldn't upload ${failures.length} files`
          toast.error(title, {
            description:
              uploadedCount === 0 && failures.length === 1 ? failures[0].message : description,
          })
        } else if (uploadedCount === results.length) {
          toast.success(
            uploadedCount === 1
              ? `Uploaded "${allowedFiles[0].name}"`
              : `Uploaded ${uploadedCount} files`
          )
        } else if (uploadedCount > 0) {
          toast.success(`Uploaded ${uploadedCount} of ${results.length} files`)
        }
      } finally {
        setUploadProgress({ completed: 0, total: 0, currentPercent: 0 })
      }
    }
    // Counted from the moment it queues, since the batch runs on after this page unmounts.
    const releaseUpload = useInFlightUploadsStore.getState().begin()
    uploadQueueRef.current = uploadQueueRef.current
      .then(uploadBatch)
      .catch((error) => {
        logger.error('Error uploading files:', error)
        toast.error("Couldn't upload files", {
          description: getUserFacingErrorMessage(error, ''),
        })
      })
      .finally(releaseUpload)
    return uploadQueueRef.current
  }

  const rowDragDropConfig = useFolderRowDragDrop({
    dragMime: FILE_ROW_DRAG_MIME,
    canEdit,
    editingRowId: listRename.editingId,
    descendantsByFolderId: descendantFolderIdsByFolderId,
    getFolderParentId: (folderId) => folderByIdRef.current.get(folderId)?.parentId ?? null,
    getResourceFolderId: (fileId) => fileByIdRef.current.get(fileId)?.folderId ?? null,
    getRowLabel: (rowId) => {
      const parsed = parseFolderedRowId(rowId)
      return parsed.kind === 'folder'
        ? (folderByIdRef.current.get(parsed.id)?.name ?? 'Folder')
        : (fileByIdRef.current.get(parsed.id)?.name ?? 'File')
    },
    onMoveRows: ({ folderIds, resourceIds }, targetFolderId) => {
      void moveItems
        .mutateAsync({ workspaceId, fileIds: resourceIds, folderIds, targetFolderId })
        .then(() => clearSelection())
        .catch((error) => logger.error('Failed to move items:', error))
    },
    selection: { selectedRowIds, visibleRowIds, replaceSelection },
    /**
     * Moves the folder without touching the query, unlike every other navigation here.
     *
     * A spring-open is a step inside a drag, not a destination the user chose, and it is
     * undone when the drag ends without a drop. Clearing the query on the way in would be
     * clearing it on the way back out too — the restore runs through this same callback —
     * so an abandoned drag would silently discard the search that produced the row being
     * dragged, with `history: 'replace'` leaving nothing for Back to recover.
     */
    onSpringOpenFolder: (folderId, options) => {
      void setFilesParams({ folderId, new: null }, options)
    },
    currentFolderId,
    bodyDropFolderId: isSearching ? undefined : currentFolderId,
    /**
     * The one thing this list does that the others do not. Folder rows still highlight and
     * spring open for an OS file drag — filing an upload into a nested folder is the same
     * gesture — while the body and breadcrumb decline so the page-level "Drop to upload"
     * overlay owns those regions instead of competing with them.
     */
    externalDrop: {
      matches: hasExternalFiles,
      onDropIntoFolder: (dataTransfer, targetFolderId) => {
        dismissUploadOverlay()
        const dropped = getDroppedFiles(dataTransfer)
        if (dropped.length > 0) void uploadFiles(dropped, targetFolderId)
      },
    },
  })

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files
    if (!list || list.length === 0) return
    await uploadFiles(Array.from(list))
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleDragEnter = (e: React.DragEvent) => {
    if (!hasExternalFiles(e.dataTransfer)) return
    e.preventDefault()
    dragCounterRef.current++
    setIsDraggingOver(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    if (!hasExternalFiles(e.dataTransfer)) return
    dragCounterRef.current--
    if (dragCounterRef.current === 0) setIsDraggingOver(false)
  }

  const handleDragOver = (e: React.DragEvent) => {
    if (!hasExternalFiles(e.dataTransfer)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }

  const handleDrop = async (e: React.DragEvent) => {
    if (!hasExternalFiles(e.dataTransfer)) return
    e.preventDefault()
    /**
     * The upload lands in the folder currently open, so the view must stay there. Without this
     * the window-level teardown treats the drag as unconsumed and returns to the folder it
     * began in — pulling the user out of the folder they just spring-opened to receive it.
     */
    rowDragDropConfig.externalDropHandled()
    dismissUploadOverlay()
    const dropped = getDroppedFiles(e.dataTransfer)
    if (dropped.length > 0) await uploadFiles(dropped)
  }

  const handleDownload = useCallback(
    async (file: WorkspaceFileRecord) => {
      try {
        await triggerFileDownload(file, downloadSourceRef.current)
        captureEvent(posthogRef.current, 'file_downloaded', {
          workspace_id: workspaceId,
          is_bulk: false,
          file_count: 1,
        })
      } catch (err) {
        logger.error('Failed to download file:', err)
        toast.error(`Couldn't download "${file.name}"`, {
          description: getUserFacingErrorMessage(err, ''),
        })
      }
    },
    [workspaceId]
  )

  const deleteTargetRef = useRef(deleteTarget)
  deleteTargetRef.current = deleteTarget
  const fileIdFromRouteRef = useRef(fileIdFromRoute)
  fileIdFromRouteRef.current = fileIdFromRoute

  const handleDelete = useCallback(async () => {
    const target = deleteTargetRef.current
    if (!target) return

    if (target.folderIds.length > 0 || target.fileIds.length > 1) {
      await bulkArchiveItems.mutateAsync({
        workspaceId,
        fileIds: target.fileIds,
        folderIds: target.folderIds,
      })
    } else if (target.fileIds.length === 1) {
      await deleteFile.mutateAsync({ workspaceId, fileId: target.fileIds[0] })
    } else {
      return
    }
    setDeleteTarget(null)
    clearSelection()
    if (target.fileIds.includes(fileIdFromRouteRef.current ?? '')) {
      setIsDirty(false)
      setSaveStatus('idle')
      router.push(folderedResourceListHref('file', workspaceId, currentFolderId))
    } else if (currentFolderId && target.folderIds.includes(currentFolderId)) {
      setFilesParams(
        { folderId: folderById.get(currentFolderId)?.parentId ?? null },
        { history: 'replace' }
      )
    }
  }, [workspaceId, router, currentFolderId, folderById, setFilesParams])

  const isDirtyRef = useRef(isDirty)
  isDirtyRef.current = isDirty
  const saveStatusRef = useRef(saveStatus)
  saveStatusRef.current = saveStatus
  const pendingFileNavigationUrlRef = useRef<string | null>(null)

  const handleSave = useCallback(async () => {
    if (!saveRef.current || !isDirtyRef.current || saveStatusRef.current === 'saving') return
    await saveRef.current()
  }, [])

  const handleSaveStatusChange = useCallback((status: SaveStatus, retry?: () => Promise<void>) => {
    setSaveStatus(status)
    if (status === 'error' && retry) {
      toast.error(`Couldn't save "${selectedFileRef.current?.name ?? 'file'}"`, {
        action: { label: 'Try again', onClick: () => void retry() },
      })
    }
  }, [])

  const handleNavigateFromFileDetail = useCallback(
    (url: string) => {
      if (isDirtyRef.current) {
        pendingFileNavigationUrlRef.current = url
        setShowUnsavedChangesAlert(true)
        return
      }

      setPreviewMode('editor')
      router.push(url)
    },
    [router]
  )

  const handleStartHeaderRename = useCallback(() => {
    const file = selectedFileRef.current
    if (file) headerRename.startRename(file.id, file.name)
  }, [headerRename.startRename])

  const handleDownloadSelected = useCallback(() => {
    const file = selectedFileRef.current
    if (file) handleDownload(file)
  }, [handleDownload])

  const handleDeleteSelected = useCallback(() => {
    const file = selectedFileRef.current
    if (file) {
      setDeleteTarget({ fileIds: [file.id], folderIds: [], name: file.name })
      setShowDeleteConfirm(true)
    }
  }, [])

  const handleShareSelected = useCallback(() => {
    const file = selectedFileRef.current
    if (file) setFilesParams({ shareFileId: file.id }, { history: 'replace' })
  }, [setFilesParams])

  const handleBulkDelete = useCallback(() => {
    if (selectedFileIds.length === 0 && selectedFolderIds.length === 0) return
    setDeleteTarget({
      fileIds: selectedFileIds,
      folderIds: selectedFolderIds,
      name: selectionLabel(
        selectedFileIds.length + selectedFolderIds.length,
        fileById.get(selectedFileIds[0])?.name ?? folderById.get(selectedFolderIds[0])?.name
      ),
    })
    setShowDeleteConfirm(true)
  }, [selectedFileIds, selectedFolderIds, fileById, folderById])

  const [isDownloadingArchive, setIsDownloadingArchive] = useState(false)
  // Ref as well as state: two clicks in the same tick would both pass a state check,
  // and each concurrent archive holds the whole zip in tab memory.
  const archiveDownloadInFlightRef = useRef(false)

  const downloadArchive = useCallback(
    async (selection: { fileIds?: string[]; folderIds?: string[] }) => {
      if (archiveDownloadInFlightRef.current) return
      archiveDownloadInFlightRef.current = true
      setIsDownloadingArchive(true)
      try {
        await triggerArchiveDownload({ workspaceId, ...selection })
      } catch (err) {
        logger.error('Failed to download selection:', err)
        toast.error("Couldn't download the selected files", {
          description: getUserFacingErrorMessage(err, ''),
        })
      } finally {
        archiveDownloadInFlightRef.current = false
        setIsDownloadingArchive(false)
      }
    },
    [workspaceId]
  )

  const handleBulkDownload = useCallback(async () => {
    const selectedFiles = selectedFileIds.flatMap((fileId) => {
      const file = fileById.get(fileId)
      return file ? [file] : []
    })
    if (selectedFiles.length === 1 && selectedFolderIds.length === 0) {
      handleDownload(selectedFiles[0])
      return
    }

    if (selectedFileIds.length === 0 && selectedFolderIds.length === 0) return
    captureEvent(posthogRef.current, 'file_downloaded', {
      workspace_id: workspaceId,
      is_bulk: true,
      file_count: selectedFileIds.length + selectedFolderIds.length,
    })
    await downloadArchive({ fileIds: selectedFileIds, folderIds: selectedFolderIds })
  }, [selectedFileIds, selectedFolderIds, fileById, handleDownload, downloadArchive, workspaceId])

  const fileDetailBreadcrumbs = useMemo((): BreadcrumbItem[] => {
    if (!selectedFile) return []

    return folderBreadcrumbItems({
      rootLabel: FILES_HEADER.rootLabel,
      rootIcon: FILES_HEADER.rootIcon,
      breadcrumbs: breadcrumbFolderChain(selectedFile.folderId, folderById),
      onNavigate: (folderId) =>
        handleNavigateFromFileDetail(folderedResourceListHref('file', workspaceId, folderId)),
      /** A file in a folder waits for the folder chain, so the trail lands in one piece. */
      trailing: [
        selectedFile.folderId && !foldersSettled
          ? { label: '…' }
          : {
              label: selectedFile.name,
              editing: headerRename.editingId
                ? {
                    isEditing: true,
                    value: headerRename.editValue,
                    onChange: headerRename.setEditValue,
                    onSubmit: headerRename.submitRename,
                    onCancel: headerRename.cancelRename,
                  }
                : undefined,
            },
      ],
    })
  }, [
    selectedFile,
    folderById,
    foldersSettled,
    handleNavigateFromFileDetail,
    workspaceId,
    headerRename.editingId,
    headerRename.editValue,
    headerRename.setEditValue,
    headerRename.submitRename,
    headerRename.cancelRename,
  ])

  /** The open file's own commands, after its crumb. Download sits on the control bar. */
  const fileTrailActions = useMemo(
    (): SettingsAction[] =>
      hasEditRole
        ? [
            { label: 'Rename', icon: Pencil, onSelect: handleStartHeaderRename, ...editPaused },
            ...(canShareSelected
              ? [{ label: 'Share', icon: Share, onSelect: handleShareSelected, ...editPaused }]
              : []),
            {
              id: 'delete',
              label: 'Delete',
              icon: Trash,
              variant: 'destructive' as const,
              onSelect: handleDeleteSelected,
              ...editPaused,
            },
          ]
        : [],
    [
      hasEditRole,
      editPaused,
      canShareSelected,
      handleShareSelected,
      handleStartHeaderRename,
      handleDeleteSelected,
    ]
  )

  const handleDiscardChanges = () => {
    discardRef.current?.()
    setShowUnsavedChangesAlert(false)
    setIsDirty(false)
    setSaveStatus('idle')
    setPreviewMode('editor')
    const folderId = selectedFileRef.current?.folderId ?? null
    const targetUrl =
      pendingFileNavigationUrlRef.current ?? folderedResourceListHref('file', workspaceId, folderId)
    pendingFileNavigationUrlRef.current = null
    router.push(targetUrl)
  }

  const creatingFileRef = useRef(creatingFile)
  creatingFileRef.current = creatingFile

  const handleCreateFile = useCallback(async () => {
    if (creatingFileRef.current) return
    setCreatingFile(true)

    try {
      const mimeType = getMimeTypeFromExtension('md')
      /** The server numbers the name (`untitled (1).md`, …) when the folder already has it. */
      const result = await createWorkspaceFile.mutateAsync({
        workspaceId,
        name: DEFAULT_UNTITLED_NAME,
        contentType: mimeType,
        folderId: currentFolderId ?? undefined,
      })
      const fileId = result.file.id
      if (fileId) {
        justCreatedFileIdRef.current = fileId
        const params = new URLSearchParams({ new: '1' })
        if (currentFolderId) params.set('folderId', currentFolderId)
        router.push(`/workspace/${workspaceId}/files/${fileId}?${params.toString()}`)
      }
    } catch (err) {
      logger.error('Failed to create file:', err)
    } finally {
      setCreatingFile(false)
    }
  }, [workspaceId, router, currentFolderId])

  const handleCreateFolder = useCallback(async () => {
    if (!workspaceId) return
    const existingNames = new Set(
      folders
        .filter((folder) => (folder.parentId ?? null) === currentFolderId)
        .map((folder) => folder.name)
    )
    let name = 'New folder'
    let counter = 1
    while (existingNames.has(name)) {
      name = `New folder (${counter})`
      counter++
    }

    try {
      const folder = await createFolder.mutateAsync({
        workspaceId,
        name,
        parentId: currentFolderId,
      })
      /**
       * The new folder goes into the open folder, but a live query is showing results from
       * across the workspace and "New folder" almost never matches it — the row would not
       * render and the rename it opens would have nothing to attach to, so creating would
       * read as having done nothing at all.
       */
      setSearchTerm('')
      listRename.startRename(folderRowId(folder.id), folder.name)
    } catch (error) {
      logger.error('Failed to create folder:', error)
      toast.error("Couldn't create folder", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }, [workspaceId, folders, currentFolderId, listRename.startRename, setSearchTerm])

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, rowId: string) => {
      const parsed = parseFolderedRowId(rowId)
      const item =
        parsed.kind === 'folder'
          ? folders.find((folder) => folder.id === parsed.id)
          : fileByIdRef.current.get(parsed.id)
      if (!item) return
      contextMenuItemRef.current =
        parsed.kind === 'folder'
          ? { kind: 'folder', id: parsed.id, folder: item as WorkspaceFileFolderApi }
          : { kind: 'file', id: parsed.id, file: item as WorkspaceFileRecord }
      if (!selectedRowIds.has(rowId)) {
        replaceSelection([rowId])
      }
      openContextMenu(e)
    },
    [folders, openContextMenu, selectedRowIds]
  )

  const handleContextMenuOpenInNewTab = useCallback(() => {
    const item = contextMenuItemRef.current
    if (!item) return
    const href =
      item.kind === 'folder'
        ? folderedResourceListHref('file', workspaceId, item.folder.id)
        : item.file.folderId
          ? `/workspace/${workspaceId}/files/${item.file.id}?folderId=${item.file.folderId}`
          : `/workspace/${workspaceId}/files/${item.file.id}`
    window.open(href, '_blank')
    closeContextMenu()
  }, [closeContextMenu, workspaceId])

  const handleContextMenuCopyId = useCallback(() => {
    const item = contextMenuItemRef.current
    if (item) {
      void copyToClipboard(item.id).then((copied) => {
        if (copied) toast.success('ID copied')
        else toast.error("Couldn't copy ID")
      })
    }
    closeContextMenu()
  }, [closeContextMenu, copyToClipboard])

  const handleContextMenuDownload = useCallback(() => {
    const item = contextMenuItemRef.current
    if (!item) return
    const rowId = item.kind === 'file' ? item.file.id : folderRowId(item.folder.id)
    if (selectedRowIds.has(rowId) && selectedRowIds.size > 1) {
      void handleBulkDownload()
      closeContextMenu()
      return
    }
    if (item.kind === 'folder') {
      const folderId = item.folder.id
      closeContextMenu()
      void downloadArchive({ folderIds: [folderId] })
      return
    }
    handleDownload(item.file)
    closeContextMenu()
  }, [selectedRowIds, handleBulkDownload, closeContextMenu, downloadArchive, handleDownload])

  const handleContextMenuCopyLink = useCallback(() => {
    const item = contextMenuItemRef.current
    if (item?.kind === 'file') {
      void copyToClipboard(
        `${window.location.origin}/workspace/${workspaceId}/files/${item.file.id}`
      ).then((copied) => {
        if (copied) toast.success('Link copied')
        else toast.error("Couldn't copy link")
      })
    }
    closeContextMenu()
  }, [closeContextMenu, copyToClipboard, workspaceId])

  const handleContextMenuRename = useCallback(() => {
    const item = contextMenuItemRef.current
    if (item?.kind === 'file') listRename.startRename(item.file.id, item.file.name)
    if (item?.kind === 'folder')
      listRename.startRename(folderRowId(item.folder.id), item.folder.name)
    closeContextMenu()
  }, [listRename.startRename, closeContextMenu])

  const handleContextMenuShare = useCallback(() => {
    const item = contextMenuItemRef.current
    if (item?.kind === 'file') setFilesParams({ shareFileId: item.file.id }, { history: 'replace' })
    closeContextMenu()
  }, [closeContextMenu, setFilesParams])

  const handleContextMenuDelete = useCallback(() => {
    const item = contextMenuItemRef.current
    if (!item) return
    const rowId = item.kind === 'file' ? item.file.id : folderRowId(item.folder.id)
    if (selectedRowIds.has(rowId) && selectedRowIds.size > 1) {
      handleBulkDelete()
      closeContextMenu()
      return
    }
    setDeleteTarget(
      item.kind === 'file'
        ? { fileIds: [item.file.id], folderIds: [], name: item.file.name }
        : { fileIds: [], folderIds: [item.folder.id], name: item.folder.name }
    )
    setShowDeleteConfirm(true)
    closeContextMenu()
  }, [selectedRowIds, handleBulkDelete, closeContextMenu])

  const handleContextMenuTogglePin = useCallback(() => {
    const item = contextMenuItemRef.current
    if (!item) return
    const resourceType = item.kind === 'folder' ? 'folder' : 'file'
    const pinned =
      item.kind === 'folder' ? pinnedFolderIds.has(item.id) : pinnedFileIds.has(item.id)
    const mutation = pinned ? unpinItem : pinItem
    mutation.mutate({ workspaceId, resourceType, resourceId: item.id })
    closeContextMenu()
  }, [workspaceId, pinnedFolderIds, pinnedFileIds, closeContextMenu])

  const handleContextMenuMove = useCallback(
    async (optionValue: string) => {
      const targetFolderId = parseMoveOptionValue(optionValue)
      try {
        await moveItems.mutateAsync({
          workspaceId,
          fileIds: selectedFileIds,
          folderIds: selectedFolderIds,
          targetFolderId,
        })
        clearSelection()
        closeContextMenu()
      } catch (error) {
        logger.error('Failed to move items:', error)
      }
    },
    [workspaceId, selectedFileIds, selectedFolderIds, closeContextMenu]
  )

  const handleContentContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement
      if (
        !hasEditRole ||
        target.closest('[data-resource-row]') ||
        target.closest('button, input, a, [role="button"]')
      ) {
        return
      }
      handleListContextMenu(e)
    },
    [hasEditRole, handleListContextMenu]
  )

  const handleListUploadFile = useCallback(() => {
    if (!canEdit || uploading) return
    fileInputRef.current?.click()
    closeListContextMenu()
  }, [canEdit, uploading, closeListContextMenu])

  /**
   * Tracks the route target whose preview mode has been applied. Starts at
   * null (the list view) rather than the initial route id because on a hard
   * load the file's record may not have arrived when the mode initializer ran —
   * a deep-linked previewable file would otherwise be locked into the code
   * editor. The effect therefore defers until the routed file is resolvable:
   * either its record exists, or its read has failed (so a missing id decides
   * 'editor' instead of waiting forever).
   */
  const appliedModeFileIdRef = useRef<string | null>(null)
  const routedFileResolved =
    routedFile === 'found' || routedFile === 'missing' || routedFile === 'failed'
  useEffect(() => {
    if (fileIdFromRoute === appliedModeFileIdRef.current) return
    const isJustCreated =
      isNewFile || (fileIdFromRoute != null && justCreatedFileIdRef.current === fileIdFromRoute)
    if (justCreatedFileIdRef.current && !isJustCreated) {
      justCreatedFileIdRef.current = null
    }
    if (fileIdFromRoute != null && !routedFileResolved && !isJustCreated) return
    appliedModeFileIdRef.current = fileIdFromRoute
    const file = fileIdFromRoute ? selectedFileRef.current : null
    const nextMode: PreviewMode =
      !isJustCreated && file && isPreviewable(file) ? 'preview' : 'editor'
    setPreviewMode((current) => (nextMode === current ? current : nextMode))
  }, [fileIdFromRoute, isNewFile, routedFileResolved])

  useEffect(() => {
    if (isNewFile && fileIdFromRoute) {
      void setFilesParams({ new: null }, { history: 'replace', scroll: false })
    }
  }, [isNewFile, fileIdFromRoute, setFilesParams])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!fileIdFromRouteRef.current) return
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        handleSave()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleSave])

  const selectedRowIdsRef = useRef(selectedRowIds)
  selectedRowIdsRef.current = selectedRowIds
  const visibleRowIdsRef = useRef(visibleRowIds)
  visibleRowIdsRef.current = visibleRowIds
  const listRenameActiveRef = useRef(listRename.editingId)
  listRenameActiveRef.current = listRename.editingId
  const handleBulkDeleteRef = useRef(handleBulkDelete)
  handleBulkDeleteRef.current = handleBulkDelete

  useEffect(() => {
    const handleListKeyDown = (e: KeyboardEvent) => {
      if (fileIdFromRouteRef.current) return
      const active = document.activeElement
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          (active as HTMLElement).isContentEditable)
      )
        return
      if (listRenameActiveRef.current) return

      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedRowIdsRef.current.size > 0) {
        e.preventDefault()
        handleBulkDeleteRef.current()
        return
      }

      if (e.key === 'Escape' && selectedRowIdsRef.current.size > 0) {
        e.preventDefault()
        clearSelection()
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key === 'a' && visibleRowIdsRef.current.length > 0) {
        e.preventDefault()
        replaceSelection(visibleRowIdsRef.current)
      }
    }
    window.addEventListener('keydown', handleListKeyDown)
    return () => window.removeEventListener('keydown', handleListKeyDown)
  }, [])

  /**
   * Overrides the browser's Cmd/Ctrl+F with the in-list find while the list is
   * showing. Handed to the open file's editor instead once one is open.
   */
  const handleFindOpen = useCallback(() => setFindOpen(true), [])
  useFindShortcut({
    enabled: !fileIdFromRoute,
    inputRef: findInputRef,
    onOpen: handleFindOpen,
  })

  const previewModeOptions = useMemo(() => {
    if (!selectedFile) return null
    // A large CSV renders as a read-only streamed preview (no editor), so it gets neither the
    // edit/split/preview switch nor autosave — just like a non-editable file.
    const streamOnly = isCsvStreamOnly(selectedFile)
    const canEditText = isTextEditable(selectedFile) && !streamOnly
    const canPreview = isPreviewable(selectedFile) && !streamOnly
    // Markdown renders in the single-surface inline editor, which has no raw/split/preview modes.
    const isInlineMarkdown = isMarkdownFile(selectedFile)
    // A Sim page is locked to its rendered view — no code view to switch to.
    const isSimPage = selectedFile.type === SIM_PAGE_CONTENT_TYPE
    if (!canPreview || isInlineMarkdown || isSimPage) return null
    const options: { value: PreviewMode; label: string; icon: typeof Eye }[] = [
      { value: 'editor', label: 'Edit', icon: Pencil },
      ...(canEditText ? [{ value: 'split' as const, label: 'Split', icon: Columns2 }] : []),
      { value: 'preview', label: 'Preview', icon: Eye },
    ]
    return options
  }, [selectedFile])

  const listRenameRef = useRef(listRename)
  listRenameRef.current = listRename
  const headerRenameRef = useRef(headerRename)
  headerRenameRef.current = headerRename

  const handleRowHover = useCallback((rowId: string) => {
    if (parseFolderedRowId(rowId).kind !== 'folder') prefetchFileViewer()
  }, [])

  const handleRowClick = useCallback(
    (rowId: string) => {
      if (listRenameRef.current.editingId !== rowId && !headerRenameRef.current.editingId) {
        const parsed = parseFolderedRowId(rowId)
        if (parsed.kind === 'folder') {
          navigateToFolder(parsed.id)
          return
        }
        const file = fileByIdRef.current.get(parsed.id)
        if (file && isArchiveFileName(file.name)) {
          setExtractTargetId(file.id)
          return
        }
        /**
         * The file's own folder, not the open one. A search result usually lives elsewhere,
         * and this param is what the viewer returns to on close or delete — carrying the open
         * folder would send the user to a folder the file was never in.
         */
        const fileFolderId = file?.folderId ?? null
        router.push(
          fileFolderId
            ? `/workspace/${workspaceId}/files/${parsed.id}?folderId=${fileFolderId}`
            : `/workspace/${workspaceId}/files/${parsed.id}`
        )
      }
    },
    [router, workspaceId, navigateToFolder]
  )

  const handleExtract = async () => {
    if (!extractTarget || !canEdit) return
    await extractFile.mutateAsync({
      workspaceId,
      fileId: extractTarget.id,
      fileName: extractTarget.name,
    })
  }

  const handleUploadClick = useCallback(() => {
    if (!canEdit || uploading) return
    fileInputRef.current?.click()
  }, [canEdit, uploading])

  useRegisterGlobalCommands(() => [
    { id: 'files-upload', handler: () => handleUploadClick() },
    { id: 'files-new-file', handler: () => void handleCreateFile() },
    { id: 'files-new-folder', handler: () => void handleCreateFolder() },
    { id: 'file-download', handler: () => handleDownloadSelected() },
    { id: 'file-rename', handler: () => handleStartHeaderRename() },
    { id: 'file-share', handler: () => handleShareSelected() },
    { id: 'file-delete', handler: () => handleDeleteSelected() },
  ])

  const searchConfig: SearchConfig = useMemo(
    () => ({
      value: urlSearchTerm,
      onChange: setSearchTerm,
      onClearAll: () => setSearchTerm(''),
      placeholder: 'Search files…',
    }),
    [urlSearchTerm, setSearchTerm]
  )

  const uploadButtonLabel = uploading
    ? uploadProgress.currentPercent > 0 && uploadProgress.currentPercent < 100
      ? `${uploadProgress.completed}/${uploadProgress.total} · ${uploadProgress.currentPercent}%`
      : `${uploadProgress.completed}/${uploadProgress.total}`
    : 'Upload'

  const headerActionsConfig = useMemo<SettingsAction[]>(
    () =>
      hasEditRole
        ? [
            {
              label: uploadButtonLabel,
              icon: Upload,
              onSelect: handleUploadClick,
              disabled: editPaused.disabled || uploading,
              disabledReason: editPausedReason,
            },
            {
              label: 'New folder',
              icon: FolderPlus,
              onSelect: handleCreateFolder,
              disabled: editPaused.disabled || createFolder.isPending,
              disabledReason: editPausedReason,
            },
            {
              label: 'New file',
              icon: Plus,
              onSelect: handleCreateFile,
              onPrefetch: prefetchFileViewer,
              disabled: editPaused.disabled || uploading || creatingFile,
              disabledReason: editPausedReason,
            },
          ]
        : [],
    [
      uploadButtonLabel,
      handleUploadClick,
      handleCreateFolder,
      handleCreateFile,
      createFolder.isPending,
      hasEditRole,
      editPaused.disabled,
      editPausedReason,
      uploading,
      creatingFile,
    ]
  )

  const listFolderChain = useMemo(
    () => breadcrumbFolderChain(currentFolderId, folderById),
    [currentFolderId, folderById]
  )

  /**
   * The trail while a file's content loads. Holds the URL's open folder so arriving from a
   * list page inside `A/B` doesn't collapse to `Files / …` and jump back out once the file
   * lands; a cold deep-link has no `?folderId=` and no loaded file, so it starts at the root.
   *
   * Renders on the file *detail* route, so its crumbs navigate through the router like
   * {@link fileDetailBreadcrumbs} — a nuqs write would only requery this file's own URL.
   */
  const loadingBreadcrumbs = useMemo(
    (): BreadcrumbItem[] =>
      folderBreadcrumbItems({
        rootLabel: FILES_HEADER.rootLabel,
        rootIcon: FILES_HEADER.rootIcon,
        breadcrumbs: listFolderChain,
        onNavigate: (folderId) =>
          handleNavigateFromFileDetail(folderedResourceListHref('file', workspaceId, folderId)),
        trailing: [{ label: '…' }],
      }),
    [listFolderChain, handleNavigateFromFileDetail, workspaceId]
  )

  const openListFolder = currentFolderId ? folderById.get(currentFolderId) : undefined

  const listBreadcrumbs = useMemo(
    (): BreadcrumbItem[] =>
      folderBreadcrumbItems({
        rootLabel: FILES_HEADER.rootLabel,
        rootIcon: FILES_HEADER.rootIcon,
        breadcrumbs: listFolderChain,
        onNavigate: navigateToFolder,
        pending: currentFolderId != null && !foldersSettled,
        currentFolderEditing:
          openListFolder && breadcrumbRename.editingId === openListFolder.id
            ? {
                isEditing: true,
                value: breadcrumbRename.editValue,
                onChange: breadcrumbRename.setEditValue,
                onSubmit: breadcrumbRename.submitRename,
                onCancel: breadcrumbRename.cancelRename,
              }
            : undefined,
      }),
    [
      listFolderChain,
      currentFolderId,
      foldersSettled,
      openListFolder,
      navigateToFolder,
      breadcrumbRename.editingId,
      breadcrumbRename.editValue,
      breadcrumbRename.setEditValue,
      breadcrumbRename.submitRename,
      breadcrumbRename.cancelRename,
    ]
  )

  const listFolderActions = useMemo(
    (): SettingsAction[] | undefined =>
      openListFolder && hasEditRole
        ? [
            {
              label: 'Rename',
              icon: Pencil,
              onSelect: () => breadcrumbRename.startRename(openListFolder.id, openListFolder.name),
              ...editPaused,
            },
            {
              id: 'delete',
              label: 'Delete',
              icon: Trash,
              variant: 'destructive',
              onSelect: () => {
                setDeleteTarget({
                  fileIds: [],
                  folderIds: [openListFolder.id],
                  name: openListFolder.name,
                })
                setShowDeleteConfirm(true)
              },
              ...editPaused,
            },
          ]
        : undefined,
    [openListFolder, hasEditRole, editPaused, breadcrumbRename.startRename]
  )

  const memberOptions: ChipDropdownOption[] = useMemo(
    () =>
      (members ?? []).map((m) => ({
        value: m.userId,
        label: m.name,
        iconElement: <Avatar size='xs' name={m.name} src={m.image} aria-hidden />,
      })),
    [members]
  )

  const contextMenuMoveOptions = useMemo<MoveOptionNode[]>(
    () =>
      buildMoveOptionsExcludingSubtrees({
        folders,
        rootLabel: 'Files',
        excludeFolderIds: selectedFolderIds,
        descendantsByFolderId: descendantFolderIdsByFolderId,
      }),
    [folders, selectedFolderIds, descendantFolderIdsByFolderId]
  )

  const sortConfig: SortConfig = useMemo(
    () => ({
      options: [
        { id: 'name', label: 'Name' },
        { id: 'size', label: 'Size' },
        { id: 'type', label: 'Type' },
        { id: 'created', label: 'Created' },
        { id: 'updated', label: 'Last updated' },
        { id: 'owner', label: 'Owner' },
      ],
      active: activeSort,
      onSort: setListSort,
      onClear: clearListSort,
    }),
    [activeSort, setListSort, clearListSort]
  )

  const filterContent = useMemo(() => {
    const sizeDisplayLabel =
      sizeFilter.length === 0
        ? 'All'
        : sizeFilter.length === 1
          ? (({ small: 'Small', medium: 'Medium', large: 'Large' } as Record<string, string>)[
              sizeFilter[0]
            ] ?? sizeFilter[0])
          : `${sizeFilter.length} selected`

    const uploadedByDisplayLabel =
      uploadedByFilter.length === 0
        ? 'All'
        : uploadedByFilter.length === 1
          ? (membersById.get(uploadedByFilter[0])?.name ?? '1 member')
          : `${uploadedByFilter.length} members`

    return (
      <ResourceFilterPanel>
        <ResourceFilterSection label='File type'>
          <ChipDropdown
            aria-label='File type'
            align='start'
            options={[
              { value: 'document', label: 'Documents' },
              { value: 'image', label: 'Images' },
              { value: 'audio', label: 'Audio' },
              { value: 'video', label: 'Video' },
            ]}
            multiple
            value={typeFilter}
            onChange={setTypeFilter}
            fullWidth
          />
        </ResourceFilterSection>
        <ResourceFilterSection label='Size'>
          <ChipDropdown
            aria-label='Size'
            align='start'
            options={[
              { value: 'small', label: 'Small (< 1 MB)' },
              { value: 'medium', label: 'Medium (1–10 MB)' },
              { value: 'large', label: 'Large (> 10 MB)' },
            ]}
            multiple
            value={sizeFilter}
            onChange={setSizeFilter}
            displayLabel={sizeDisplayLabel}
            fullWidth
          />
        </ResourceFilterSection>
        {(memberOptions.length > 0 || membersFailed) && (
          <ResourceFilterSection
            label='Owner'
            unavailableReason={membersFailed ? "Couldn't load members" : undefined}
          >
            <ChipDropdown
              aria-label='Owner'
              disabled={membersFailed}
              align='start'
              options={memberOptions}
              multiple
              value={uploadedByFilter}
              onChange={setUploadedByFilter}
              displayLabel={uploadedByDisplayLabel}
              searchable
              searchPlaceholder='Search members…'
              fullWidth
            />
          </ResourceFilterSection>
        )}
        {isFilteringFiles && (
          <Chip fullWidth className='justify-center' onClick={clearFileFilters}>
            Clear filters
          </Chip>
        )}
      </ResourceFilterPanel>
    )
  }, [
    typeFilter,
    sizeFilter,
    uploadedByFilter,
    memberOptions,
    membersById,
    isFilteringFiles,
    setTypeFilter,
    setSizeFilter,
    setUploadedByFilter,
    clearFileFilters,
  ])

  /** Stable identity so the memoized `Resource.Options` can bail; an inline object cannot. */
  const filterConfig = useMemo(() => ({ content: filterContent }), [filterContent])

  const filterTags: FilterTag[] = useMemo(() => {
    const tags: FilterTag[] = []
    if (typeFilter.length > 0) {
      const typeLabels: Record<string, string> = {
        document: 'Documents',
        image: 'Images',
        audio: 'Audio',
        video: 'Video',
      }
      const label =
        typeFilter.length === 1
          ? `Type: ${typeLabels[typeFilter[0]]}`
          : `Type: ${typeFilter.length} selected`
      tags.push({ label, onRemove: () => setTypeFilter([]) })
    }
    if (sizeFilter.length > 0) {
      const sizeLabels: Record<string, string> = {
        small: 'Small',
        medium: 'Medium',
        large: 'Large',
      }
      const label =
        sizeFilter.length === 1
          ? `Size: ${sizeLabels[sizeFilter[0]]}`
          : `Size: ${sizeFilter.length} selected`
      tags.push({ label, onRemove: () => setSizeFilter([]) })
    }
    if (uploadedByFilter.length > 0) {
      const label =
        uploadedByFilter.length === 1
          ? `Owner: ${membersById.get(uploadedByFilter[0])?.name ?? '1 member'}`
          : `Owner: ${uploadedByFilter.length} members`
      tags.push({ label, onRemove: () => setUploadedByFilter([]) })
    }
    return tags
  }, [
    typeFilter,
    sizeFilter,
    uploadedByFilter,
    membersById,
    setTypeFilter,
    setSizeFilter,
    setUploadedByFilter,
  ])

  const listState = resourceListState({
    rowCount: rows.length,
    isLoading,
    isPlaceholderData,
    error,
    search: debouncedSearchTerm,
    filterCount: filterTags.length,
    foldersResolved,
  })

  const fileListLoadError = error && (fileListBlocked || !fileList.isFetchNextPageError) && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(error, "Couldn't load files")}
      isRetrying={fileList.isFetching}
      onRetry={() => void fileList.refetch()}
    />
  )

  const clearSearchAndFilters = () => {
    setSearchTerm('')
    clearFileFilters()
  }

  if (!isListPreferenceReady) return <FilesLoading />

  if (fileIdFromRoute && !selectedFile && selectedFileRecord.isPending) {
    return (
      <Resource>
        <Resource.Header icon={FILES_HEADER.rootIcon} breadcrumbs={loadingBreadcrumbs} />
        <Resource.Options inert trailing={PENDING_DOWNLOAD_CHIP} />
        <LoadingStatus>Loading file…</LoadingStatus>
      </Resource>
    )
  }

  const fileLoadError = selectedFileRecord.error && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(selectedFileRecord.error, "Couldn't load this file")}
      isRetrying={selectedFileRecord.isFetching}
      onRetry={() => void selectedFileRecord.refetch()}
    />
  )

  if (routedFile === 'failed') {
    return (
      <Resource>
        <Resource.Header icon={FILES_HEADER.rootIcon} breadcrumbs={loadingBreadcrumbs} />
        <Resource.Options inert trailing={PENDING_DOWNLOAD_CHIP} />
        {fileLoadError}
      </Resource>
    )
  }

  if (selectedFile) {
    return (
      <>
        {/* The room provider scopes "who's in this file" presence to the open document: the
            editor (inside FileViewer) publishes the server-authenticated roster and the
            header's FileDocAvatars reads it — both must be descendants. */}
        <FileDocRoomProvider>
          <FileControlsProvider>
            <Resource>
              <Resource.Header
                icon={FILES_HEADER.rootIcon}
                breadcrumbs={fileDetailBreadcrumbs}
                trailActions={fileTrailActions}
                aside={<FileDocAvatars />}
              />
              <Resource.Options
                aside={
                  previewModeOptions ? (
                    <ChipSwitch
                      aria-label='View mode'
                      options={previewModeOptions}
                      value={previewMode}
                      onChange={setPreviewMode}
                    />
                  ) : undefined
                }
                asideEnd={<FileControlsSlot />}
                trailing={
                  <SettingsActionChip
                    action={{ label: 'Download', icon: Download, onSelect: handleDownloadSelected }}
                    mobileIconOnly
                  />
                }
              />
              {fileLoadError}
              <FileViewer
                key={selectedFile.id}
                file={selectedFile}
                workspaceId={workspaceId}
                canEdit={canEdit}
                previewMode={previewMode}
                autoFocus={isNewFile || justCreatedFileIdRef.current === selectedFile.id}
                onDirtyChange={setIsDirty}
                onSaveStatusChange={handleSaveStatusChange}
                saveRef={saveRef}
                downloadSourceRef={downloadSourceRef}
                discardRef={discardRef}
                collaborative
                onDeriveTitleFromHeading={handleDeriveTitleFromHeading}
                enableFind
              />

              <UnsavedChangesModal
                open={showUnsavedChangesAlert}
                onOpenChange={setShowUnsavedChangesAlert}
                onDiscard={handleDiscardChanges}
              />
            </Resource>
          </FileControlsProvider>
        </FileDocRoomProvider>

        <DeleteConfirmModal
          open={showDeleteConfirm}
          onOpenChange={setShowDeleteConfirm}
          fileName={deleteTarget?.name}
          fileCount={deleteTarget?.fileIds.length ?? 0}
          folderCount={deleteTarget?.folderIds.length ?? 0}
          onDelete={handleDelete}
        />

        {shareModal}
      </>
    )
  }

  /**
   * Read off the same ref the context-menu handlers use, so the menu's Pin/Unpin label
   * describes the row that was right-clicked. Opening the menu is a state change, so
   * this re-reads on the render that shows it.
   */
  const contextMenuItem = contextMenuItemRef.current
  const isSingleFileSelected = selectedFileIds.length === 1 && selectedFolderIds.length === 0
  const isContextMenuItemPinned = contextMenuItem
    ? (contextMenuItem.kind === 'folder' ? pinnedFolderIds : pinnedFileIds).has(contextMenuItem.id)
    : false

  return (
    <div
      className='relative flex h-full flex-col overflow-hidden'
      onDragEnter={canEdit ? handleDragEnter : undefined}
      onDragLeave={canEdit ? handleDragLeave : undefined}
      onDragOver={canEdit ? handleDragOver : undefined}
      onDrop={canEdit ? handleDrop : undefined}
    >
      <Resource onContextMenu={handleContentContextMenu}>
        <Resource.Header
          icon={FILES_HEADER.rootIcon}
          title={FILES_HEADER.rootLabel}
          breadcrumbs={listBreadcrumbs}
          trailActions={listFolderActions}
          breadcrumbDrop={rowDragDropConfig.breadcrumb}
          actions={headerActionsConfig}
        />
        <Resource.Options
          search={searchConfig}
          sort={sortConfig}
          filterTags={filterTags}
          filter={filterConfig}
        />
        <Resource.Table
          columns={isSearching ? SEARCH_COLUMNS : COLUMNS}
          rows={displayRows}
          apiRef={tableApiRef}
          virtualized
          onLoadMore={fileList.loadMore}
          hasMore={Boolean(fileListData) && fileList.hasNextPage}
          isLoadingMore={fileList.isFetchingNextPage}
          isFetching={fileList.isFetching}
          loadMoreFailed={fileList.isFetchNextPageError}
          emptyState={
            fileListLoadError ? (
              fileListLoadError
            ) : listState === 'empty' ? (
              currentFolderId ? (
                'This folder is empty'
              ) : (
                'No files yet'
              )
            ) : listState === 'no-results' ? (
              <ResourceNoResults
                noun='files'
                search={debouncedSearchTerm}
                filterCount={filterTags.length}
                onClear={clearSearchAndFilters}
              />
            ) : undefined
          }
          selectable={selectableConfig}
          rowDragDrop={rowDragDropConfig}
          onRowClick={handleRowClick}
          onRowHover={handleRowHover}
          onRowContextMenu={handleRowContextMenu}
          overlay={
            <>
              {findOpen && (
                <FindBar
                  ariaLabel='Find in files'
                  query={findQuery}
                  onQueryChange={setFindQuery}
                  onNext={handleFindNext}
                  onPrev={handleFindPrev}
                  onClose={handleFindClose}
                  count={findMatchIds.length}
                  currentIndex={Math.min(findIndex, Math.max(0, findMatchIds.length - 1))}
                  truncated={false}
                  isLoading={false}
                  inputRef={findInputRef}
                />
              )}
              <ResourceActionBar
                selectedCount={selectedRowIds.size}
                onDownload={
                  canDownloadArchive || isSingleFileSelected ? handleBulkDownload : undefined
                }
                onMove={hasEditRole ? handleContextMenuMove : undefined}
                moveOptions={hasEditRole ? contextMenuMoveOptions : undefined}
                onDelete={hasEditRole ? handleBulkDelete : undefined}
                editPausedReason={editPausedReason}
                isLoading={
                  bulkArchiveItems.isPending || moveItems.isPending || isDownloadingArchive
                }
              />
              {isDraggingOver ? (
                <div className='pointer-events-none absolute inset-0 z-[var(--z-dropdown)] flex flex-col items-center justify-center gap-2 border border-dashed border-[var(--brand-blue)] bg-[var(--surface-popup)] transition-colors'>
                  <Upload className='size-5 text-[var(--brand-blue)]' />
                  <p className='text-sm text-[var(--brand-blue)]'>Drop to upload</p>
                </div>
              ) : null}
            </>
          }
        />
        {displayRows.length > 0 && fileListLoadError}
        <FoldersLoadError read={foldersQuery} />
      </Resource>

      <FilesListContextMenu
        isOpen={isListContextMenuOpen}
        position={listContextMenuPosition}
        onClose={closeListContextMenu}
        onCreateFile={handleCreateFile}
        onCreateFolder={handleCreateFolder}
        onUploadFile={handleListUploadFile}
        disableCreate={uploading || creatingFile}
        disableCreateFolder={createFolder.isPending}
        disableUpload={uploading}
        editPausedReason={editPausedReason}
      />

      <FileRowContextMenu
        isOpen={isContextMenuOpen}
        position={contextMenuPosition}
        onClose={closeContextMenu}
        onOpenInNewTab={handleContextMenuOpenInNewTab}
        onCopyId={handleContextMenuCopyId}
        onCopyLink={contextMenuItem?.kind === 'file' ? handleContextMenuCopyLink : undefined}
        onDownload={
          canDownloadArchive || (selectedRowIds.size <= 1 && contextMenuItem?.kind === 'file')
            ? handleContextMenuDownload
            : undefined
        }
        onRename={handleContextMenuRename}
        onDelete={handleContextMenuDelete}
        onMove={handleContextMenuMove}
        onShare={
          hasEditRole &&
          contextMenuItem?.kind === 'file' &&
          canOpenFileShare(contextMenuItem.file, isCapabilityAllowed)
            ? handleContextMenuShare
            : undefined
        }
        onTogglePin={handleContextMenuTogglePin}
        pinned={isContextMenuItemPinned}
        moveOptions={contextMenuMoveOptions}
        canEdit={hasEditRole}
        editPausedReason={editPausedReason}
        selectedCount={selectedRowIds.size}
      />

      <DeleteConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        fileName={deleteTarget?.name}
        fileCount={deleteTarget?.fileIds.length ?? 0}
        folderCount={deleteTarget?.folderIds.length ?? 0}
        onDelete={handleDelete}
      />

      <ChipConfirmModal
        open={Boolean(extractTarget)}
        onOpenChange={(open) => !open && setExtractTargetId(null)}
        title='Unzip archive'
        defaultAction='confirm'
        text={[
          { text: extractTarget?.name ?? 'This archive', bold: true },
          ' is unzipped into a new folder next to it',
        ]}
        confirm={{
          label: 'Unzip',
          onClick: handleExtract,
          variant: 'primary',
          pendingLabel: 'Unzipping…',
          disabled: !canEdit,
        }}
      />

      {shareModal}

      <input
        ref={fileInputRef}
        type='file'
        className='hidden'
        onChange={handleFileChange}
        disabled={uploading || !canEdit}
        multiple
      />
    </div>
  )
}
