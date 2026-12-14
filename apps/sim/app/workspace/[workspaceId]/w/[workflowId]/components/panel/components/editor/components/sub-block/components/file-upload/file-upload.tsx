'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Combobox, cn, toast } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { randomFloat } from '@sim/utils/random'
import { useQueryClient } from '@tanstack/react-query'
import { Progress } from '@/components/ui/progress'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { fileDeleteContract } from '@/lib/api/contracts/storage-transfer'
import { ROOT_FOLDER_PATH } from '@/lib/folders/paths'
import { readFolderPaths } from '@/lib/folders/selection'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { formatFileSize, getExtensionFromMimeType } from '@/lib/uploads/utils/file'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { containsReference } from '@/lib/workflows/sanitization/references'
import { isSyntheticToolSubBlockId } from '@/lib/workflows/tool-input/synthetic-subblocks'
import { parseWorkspaceFileFolderDisplayPath } from '@/lib/workspace-files/folder-display-path'
import { isFileInFolderScope } from '@/lib/workspace-files/folder-path-selection'
import { findSelectedWorkspaceFile } from '@/lib/workspace-files/selection'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import { getWorkflowSearchLabelHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { useActiveCanonicalSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-canonical-sub-block-value'
import { useResourceFolders } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-resource-folders'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'
import { findConfiguredModelProvider } from '@/blocks/utils'
import { invalidateWorkspaceFileReads } from '@/hooks/queries/utils/workspace-file-cache'
import {
  workspaceFileListParams,
  workspaceFilesKeys,
} from '@/hooks/queries/utils/workspace-file-keys'
import {
  distinctFiles,
  useCloudStorageConfigured,
  useUploadWorkspaceFile,
  useWorkspaceFileList,
  useWorkspaceFileSelectionCandidates,
} from '@/hooks/queries/workspace-files'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { getProviderAttachmentMaxBytes } from '@/providers/attachments'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

const logger = createLogger('FileUpload')

const PICKER_PAGE_SIZE = 100

const EMPTY_PICKER_FILES: WorkspaceFileRecord[] = []

const BYTES_PER_MB = 1024 * 1024

interface SizedFile {
  name: string
  size?: number
}

interface SizeBudget {
  maxFileBytes: number
  maxTotalBytes?: number
}

interface BudgetResult<T> {
  admitted: T[]
  /** Why each file that was turned away did not fit. */
  rejections: string[]
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / BYTES_PER_MB)}MB`
}

/**
 * Admits candidate files, in order, while each fits the per-file cap and the running total
 * (the files already on the field plus those admitted so far) stays within the total cap.
 * A file over either cap is skipped; later, smaller files can still fit.
 */
function admitWithinSizeBudget<T extends SizedFile>(
  existing: readonly SizedFile[],
  candidates: readonly T[],
  budget: SizeBudget
): BudgetResult<T> {
  const maxFileBytes =
    budget.maxTotalBytes === undefined
      ? budget.maxFileBytes
      : Math.min(budget.maxFileBytes, budget.maxTotalBytes)
  let totalBytes = existing.reduce((sum, file) => sum + (file.size ?? 0), 0)
  const admitted: T[] = []
  const rejections: string[] = []

  for (const file of candidates) {
    const size = file.size ?? 0
    if (size > maxFileBytes) {
      rejections.push(`${file.name} is larger than ${formatMegabytes(maxFileBytes)}`)
      continue
    }
    if (budget.maxTotalBytes !== undefined && totalBytes + size > budget.maxTotalBytes) {
      rejections.push(
        `${file.name} goes over the ${formatMegabytes(budget.maxTotalBytes)} total limit`
      )
      continue
    }
    totalBytes += size
    admitted.push(file)
  }

  return { admitted, rejections }
}

interface FileUploadProps {
  blockId: string
  subBlockId: string
  maxSize?: number // in MB
  /** Combined size limit in MB for every file on the field; it also caps any single file. */
  maxTotalSize?: number
  acceptedTypes?: string // comma separated MIME types
  multiple?: boolean // whether to allow multiple file uploads
  /**
   * When true, disable new uploads and show a notice if S3/Blob is not configured
   * (providers that need a public HTTPS URL Meta can fetch, e.g. Instagram).
   */
  requiresCloudStorage?: boolean
  isPreview?: boolean
  previewValue?: any | null
  disabled?: boolean
  /**
   * A sibling folder field that narrows what this picker offers, and the switch
   * saying whether that scope descends. See `SubBlockConfig.folderScope`.
   */
  folderScope?: { fieldId: string; recursiveFieldId?: string }
  /**
   * Controlled value. When `onValueChange` is provided the component reads from
   * this prop and writes through `onValueChange` instead of the subblock store,
   * letting it be embedded where the value lives outside a subblock (e.g. a
   * single field inside the input-format editor).
   */
  value?: FileUploadValue
  /** Returns false when the caller could not write the value, so nothing changed. */
  onValueChange?: (update: FileValueUpdate) => boolean
}

type FileUploadValue = UploadedFile | UploadedFile[] | null

/**
 * Computes the next value from the files on the field when it is written. An upload can take
 * long enough for the field to be edited, or unmounted, after it started.
 */
export type FileValueUpdate = (current: UploadedFile[]) => FileUploadValue

function toFileArray(value: FileUploadValue | undefined): UploadedFile[] {
  return Array.isArray(value) ? value : value ? [value] : []
}

function toFieldValue(files: UploadedFile[], multiple: boolean): FileUploadValue {
  if (multiple) return files.length > 0 ? files : null
  return files[0] ?? null
}

/** Adds files to the ones on the field; a file already there is replaced, not repeated. */
function mergeFiles(current: UploadedFile[], added: UploadedFile[]): UploadedFile[] {
  return [...current.filter((file) => !added.some(({ path }) => path === file.path)), ...added]
}

/**
 * Label for a workspace file, prefixed with its folder so two files sharing a
 * name are distinguishable.
 *
 * The stored folder path escapes a slash inside a folder name, so it is decoded
 * into segments rather than split — otherwise a folder named `Q3/Q4` reads as
 * two levels.
 */
function workspaceFileOptionLabel(file: { name: string; folderPath?: string | null }): string {
  if (!file.folderPath) return file.name
  try {
    return `${parseWorkspaceFileFolderDisplayPath(file.folderPath).join(' / ')} / ${file.name}`
  } catch {
    return file.name
  }
}

function byFolderThenName(
  a: { name: string; folderPath?: string | null },
  b: { name: string; folderPath?: string | null }
): number {
  const folderOrder = (a.folderPath ?? '').localeCompare(b.folderPath ?? '')
  return folderOrder !== 0 ? folderOrder : a.name.localeCompare(b.name)
}

/** Uses the shared formatter while preserving exact values below one kilobyte. */
function workspaceFileSizeLabel(bytes: number): string {
  return formatFileSize(bytes, { includeBytes: true })
}

export interface UploadedFile {
  name: string
  path: string
  key?: string
  size: number
  type: string
  /**
   * Canonical workspace file id, present when the file was chosen from the
   * workspace rather than uploaded in place.
   *
   * Carrying it is what makes a chosen file resolvable to exactly one row. A
   * name alone is ambiguous the moment the same one exists in two folders, and
   * the reference resolver then falls back to the oldest match anywhere in the
   * workspace — so dropping the id here turned a precise choice into a guess.
   *
   * Optional, because an upload has no workspace id until it lands.
   */
  id?: string
  /**
   * Folder of a chosen workspace file, as the stored backslash-escaped display
   * path (`a\/b` is one folder named `a/b`). Decode it with
   * `parseWorkspaceFileFolderDisplayPath` — never by splitting on `/`.
   */
  folderPath?: string
}

interface SingleFileSelectorProps {
  file: UploadedFile
  options: Array<{ label: string; value: string; disabled?: boolean }>
  selectedValue: string
  onInputChange: (value: string) => void
  onClear: (e: React.MouseEvent) => void
  onOpenChange: (open: boolean) => void
  /** Hears the typed query (and `''` when the menu closes), which the options are searched by. */
  onSearchChange: (query: string) => void
  hasMore: boolean
  isLoadingMore: boolean
  onLoadMore: () => void
  disabled: boolean
  isLoading: boolean
  truncateMiddle: (text: string, start?: number, end?: number) => string
  isDeleting: boolean
  workflowSearchHighlight?: ReturnType<typeof getWorkflowSearchLabelHighlight>
}

/**
 * Single file selector component that shows the selected file with both
 * a clear button (X) and a chevron to change the selection.
 * Follows the same pattern as SelectorCombobox for consistency.
 */
function SingleFileSelector({
  file,
  options,
  selectedValue,
  onInputChange,
  onClear,
  onOpenChange,
  onSearchChange,
  hasMore,
  isLoadingMore,
  onLoadMore,
  disabled,
  isLoading,
  truncateMiddle,
  isDeleting,
  workflowSearchHighlight,
}: SingleFileSelectorProps) {
  const displayLabel = `${truncateMiddle(file.name, 20, 12)} (${workspaceFileSizeLabel(file.size)})`
  const [searchQuery, setSearchQuery] = useState('')
  const [isEditing, setIsEditing] = useState(false)
  // When not editing, always show the file's display label. When editing, show the user's query.
  const comboboxValue = isEditing ? searchQuery : displayLabel

  return (
    <div className='relative w-full'>
      <Combobox
        options={options}
        value={comboboxValue}
        selectedValue={selectedValue}
        onChange={(newValue) => {
          // Check if user selected an option
          const matched = options.find((opt) => opt.value === newValue || opt.label === newValue)
          if (matched) {
            setIsEditing(false)
            setSearchQuery('')
            onInputChange(matched.value)
            return
          }
          // User is typing to search
          setIsEditing(true)
          setSearchQuery(newValue)
          onSearchChange(newValue)
        }}
        onOpenChange={(open) => {
          if (!open) {
            setIsEditing(false)
            setSearchQuery('')
            onSearchChange('')
          }
          onOpenChange(open)
        }}
        hasMore={hasMore}
        isLoadingMore={isLoadingMore}
        onLoadMore={onLoadMore}
        placeholder={isLoading ? 'Loading files...' : 'Select or upload file'}
        disabled={disabled || isDeleting}
        editable={true}
        filterOptions={isEditing}
        isLoading={isLoading}
        inputProps={{
          className: 'pr-[60px]',
        }}
        overlayContent={
          workflowSearchHighlight ? (
            <span className='block truncate'>
              {formatDisplayText(comboboxValue, { workflowSearchHighlight })}
            </span>
          ) : undefined
        }
      />
      <Button
        aria-label='Remove file'
        type='button'
        variant='ghost'
        className='-translate-y-1/2 absolute top-1/2 right-[28px] z-10 size-6 p-0'
        onClick={onClear}
        disabled={isDeleting}
      >
        {isDeleting ? (
          <div className='size-4 animate-spin rounded-full border-[1.5px] border-current border-t-transparent' />
        ) : (
          <X className='size-4 opacity-50 hover-hover:opacity-100' />
        )}
      </Button>
    </div>
  )
}

interface UploadingFile {
  id: string
  name: string
  size: number
}

export function FileUpload({
  blockId,
  subBlockId,
  maxSize = 10, // Default 10MB
  maxTotalSize,
  acceptedTypes = '*',
  multiple = false, // Default to single file for backward compatibility
  requiresCloudStorage = false,
  isPreview = false,
  previewValue,
  disabled = false,
  folderScope,
  value: controlledValue,
  onValueChange,
}: FileUploadProps) {
  const activeSearchTarget = useActiveSearchTarget()
  const [storeValue, setStoreValue] = useSubBlockValue(blockId, subBlockId)
  const isControlled = onValueChange !== undefined
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  const fileInputRef = useRef<HTMLInputElement>(null)

  /**
   * Persists a new value and returns whether it was written. In controlled mode the caller
   * owns persistence; in store mode we write through the subblock store and notify
   * collaborators.
   *
   * An upload or removal can finish after the field closed. The stores hold only the active
   * workflow, so a write after leaving it would land in another one, and a tool's field
   * reaches its block only through the mounted tool editor.
   */
  const commitValue = useCallback(
    (update: FileValueUpdate): boolean => {
      const isUnmounted = fileInputRef.current === null
      if (
        useWorkflowRegistry.getState().activeWorkflowId !== activeWorkflowId ||
        !(blockId in useWorkflowStore.getState().blocks) ||
        (isUnmounted && isSyntheticToolSubBlockId(subBlockId))
      ) {
        return false
      }
      if (isControlled) return onValueChange(update)

      const stored = useSubBlockStore.getState().getValue(blockId, subBlockId) as FileUploadValue
      setStoreValue(update(toFileArray(stored)))
      useWorkflowStore.getState().triggerUpdate()
      return true
    },
    [activeWorkflowId, blockId, isControlled, onValueChange, setStoreValue, subBlockId]
  )
  const [modelValue] = useSubBlockValue(blockId, 'model')
  const [uploadingFiles, setUploadingFiles] = useState<UploadingFile[]>([])
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [inputValue, setInputValue] = useState('')

  const [deletingFiles, setDeletingFiles] = useState<Record<string, boolean>>({})

  const { workspaceId } = useWorkflowScope()

  const { data: cloudConfigured, isLoading: loadingCloudStatus } = useCloudStorageConfigured(
    requiresCloudStorage && !isPreview
  )
  // Fail closed: block until the status check succeeds with true. Loading, errors, and
  // explicit false all leave cloudConfigured !== true (avoid Meta-unfetchable files).
  const cloudUploadBlocked = requiresCloudStorage && cloudConfigured !== true
  const showCloudStorageWarning =
    requiresCloudStorage && !loadingCloudStatus && cloudConfigured !== true

  const uploadFileMutation = useUploadWorkspaceFile()
  const queryClient = useQueryClient()

  const value = isControlled ? controlledValue : isPreview ? previewValue : storeValue
  const filesArray = useMemo<UploadedFile[]>(() => toFileArray(value), [value])

  const maxSizeInBytes = useMemo(() => {
    const fallback = maxSize * BYTES_PER_MB
    if (typeof modelValue !== 'string' || !modelValue) return fallback
    // sim-auto has no provider until routed, and may route images to an inline-only model.
    const provider = findConfiguredModelProvider(modelValue)
    return provider ? Math.max(fallback, getProviderAttachmentMaxBytes(provider)) : fallback
  }, [modelValue, maxSize])
  const sizeBudget = {
    maxFileBytes: maxSizeInBytes,
    maxTotalBytes: maxTotalSize === undefined ? undefined : maxTotalSize * BYTES_PER_MB,
  }

  /** Shows an error on the field, or as a toast once the field has closed. */
  const reportError = (title: string, message: string) => {
    if (fileInputRef.current) setUploadError(message)
    else toast.error(title, { description: message })
  }

  const showRejection = (message: string) => {
    logger.error(message, activeWorkflowId)
    setUploadError(message)
    setTimeout(() => setUploadError((shown) => (shown === message ? null : shown)), 5000)
  }

  /**
   * Checks if a file's MIME type matches the accepted types
   * Supports exact matches, wildcard patterns (e.g., 'image/*'), and '*' for all types
   */
  const isFileTypeAccepted = (fileType: string | undefined, accepted: string): boolean => {
    if (accepted === '*') return true
    if (!fileType) return false

    const acceptedList = accepted.split(',').map((t) => t.trim().toLowerCase())
    const normalizedFileType = fileType.toLowerCase()

    return acceptedList.some((acceptedType) => {
      if (acceptedType === normalizedFileType) return true

      if (acceptedType.endsWith('/*')) {
        const typePrefix = acceptedType.slice(0, -1) // 'image/' from 'image/*'
        return normalizedFileType.startsWith(typePrefix)
      }

      if (acceptedType.startsWith('.')) {
        const extension = acceptedType.slice(1).toLowerCase()
        const fileExtension = getExtensionFromMimeType(normalizedFileType)
        if (fileExtension === extension) return true
        return normalizedFileType.endsWith(`/${extension}`)
      }

      return false
    })
  }

  /*
   * A sibling folder field narrows what this picker offers. Choosing a folder
   * means the run only touches that folder, so listing files from anywhere else
   * would let a selection be built that the operation then ignores — the picker
   * has to describe the same set the run will read.
   *
   * Falling back to this control's own id keeps the hook call unconditional for
   * a picker with no folder scope; its own value is never a folder path, so the
   * scope reads as absent.
   */
  const folderScopeValue = useActiveCanonicalSubBlockValue<unknown>(
    blockId,
    folderScope?.fieldId ?? subBlockId
  )
  /*
   * Through `readFolderPaths` rather than a string check so a picked array, a
   * legacy serialized array, and a typed comma-separated list all resolve to
   * the same canonical scopes.
   */
  const folderScopePaths = useMemo(
    () => (folderScope ? readFolderPaths(folderScopeValue) : []),
    [folderScope, folderScopeValue]
  )

  const [folderScopeRecursive] = useSubBlockValue<unknown>(
    blockId,
    folderScope?.recursiveFieldId ?? subBlockId
  )
  /*
   * Absent means "descend", matching the switch's own default, so an unset or
   * not-yet-rendered value never narrows the options behind the user's back.
   */
  const folderScopeIncludesSubfolders =
    !folderScope?.recursiveFieldId ||
    folderScopeRecursive === undefined ||
    folderScopeRecursive === null ||
    folderScopeRecursive === '' ||
    folderScopeRecursive === true ||
    folderScopeRecursive === 'true'

  const hasConcreteFolderScope =
    folderScopePaths.length > 0 && folderScopePaths.every((path) => !containsReference(path))
  const {
    byPath: folderByPath,
    isLoading: loadingFolderScope,
    isPlaceholderData: folderScopeIsPlaceholderData,
    error: folderScopeError,
  } = useResourceFolders(folderScope && !isPreview ? workspaceId : undefined, 'file')
  const uploadTargetFolderId = useMemo<string | null | undefined>(() => {
    if (!folderScope || folderScopePaths.length === 0) return null
    if (!hasConcreteFolderScope || folderScopePaths.length !== 1) return undefined
    if (folderScopePaths[0] === ROOT_FOLDER_PATH) return null
    if (loadingFolderScope || folderScopeIsPlaceholderData || folderScopeError) return undefined
    return folderByPath.get(folderScopePaths[0])?.id
  }, [
    folderByPath,
    folderScope,
    folderScopeError,
    folderScopeIsPlaceholderData,
    folderScopePaths,
    hasConcreteFolderScope,
    loadingFolderScope,
  ])
  const folderScopeUploadBlocked = uploadTargetFolderId === undefined
  /**
   * The picker offers files a page at a time rather than the workspace's whole list: with a
   * typed query, the files whose names match it; without one, the most recently updated. A
   * single concrete folder scope is applied by the server (descending when the scope does);
   * any other scope is applied to the page here, which keeps it correct but sparser.
   */
  const pickerQuery = useSearchFilterValue(inputValue, SEARCH_DEBOUNCE_MS).trim()
  const scopeFolderId =
    hasConcreteFolderScope && folderScopePaths.length === 1
      ? folderScopePaths[0] === ROOT_FOLDER_PATH
        ? null
        : folderByPath.get(folderScopePaths[0])?.id
      : undefined
  const pickerList = useWorkspaceFileList(
    isPreview ? '' : workspaceId,
    workspaceFileListParams({
      folderId: scopeFolderId,
      recursive: folderScopeIncludesSubfolders,
      q: pickerQuery,
      sortBy: pickerQuery ? 'name' : 'updatedAt',
      sortOrder: pickerQuery ? 'asc' : 'desc',
      limit: PICKER_PAGE_SIZE,
    })
  )
  const loadingWorkspaceFiles = pickerList.isLoading
  const pickerFiles = pickerList.data?.files ?? EMPTY_PICKER_FILES
  /** Whether a file sits inside the block's folder scope, as the scope's settings define it. */
  const isInFolderScope = useCallback(
    (folderPath: string | null | undefined) =>
      folderScopePaths.some((folderScopePath) =>
        isFileInFolderScope(folderPath, folderScopePath, {
          includeSubfolders: folderScopeIncludesSubfolders,
        })
      ),
    [folderScopeIncludesSubfolders, folderScopePaths]
  )
  const scopedWorkspaceFiles = useMemo(
    () =>
      hasConcreteFolderScope
        ? pickerFiles.filter((workspaceFile) => isInFolderScope(workspaceFile.folderPath))
        : pickerFiles,
    [hasConcreteFolderScope, isInFolderScope, pickerFiles]
  )
  /** Re-reads the picker's files when its menu opens, if they have aged past fresh. */
  const refreshPickerOnOpen = (open: boolean) => {
    if (open && pickerList.isStale) void pickerList.refetch()
  }

  /** The selected files, resolved on their own: they need not be on the page the picker shows. */
  const selections = useWorkspaceFileSelectionCandidates(isPreview ? '' : workspaceId, filesArray)
  /** Distinct by id: the same file on the page and among the candidates is one file. */
  const workspaceFiles = useMemo(
    () => distinctFiles([selections.candidates, pickerFiles]),
    [selections.candidates, pickerFiles]
  )

  const selectedWorkspaceFileIds = useMemo(
    () =>
      new Set(
        filesArray.flatMap((file) => {
          const match = findSelectedWorkspaceFile(file, workspaceFiles)
          return match ? [match.id] : []
        })
      ),
    [filesArray, workspaceFiles]
  )

  useEffect(() => {
    if (!folderScope || !hasConcreteFolderScope || selections.isPending || isPreview) {
      return
    }

    const nextFiles = filesArray.filter((file) => {
      const workspaceFile = findSelectedWorkspaceFile(file, selections.candidates)
      return !workspaceFile || isInFolderScope(workspaceFile.folderPath)
    })
    if (nextFiles.length === filesArray.length) return

    commitValue(() => toFieldValue(nextFiles, multiple))
  }, [
    commitValue,
    filesArray,
    folderScope,
    hasConcreteFolderScope,
    isInFolderScope,
    isPreview,
    multiple,
    selections.candidates,
    selections.isPending,
  ])

  const availableWorkspaceFiles = useMemo(
    () =>
      scopedWorkspaceFiles.filter(
        (workspaceFile) => !selectedWorkspaceFileIds.has(workspaceFile.id)
      ),
    [scopedWorkspaceFiles, selectedWorkspaceFileIds]
  )

  /**
   * Opens file dialog
   */
  const handleOpenFileDialog = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()

    if (disabled || cloudUploadBlocked || folderScopeUploadBlocked) return

    if (fileInputRef.current) {
      fileInputRef.current.value = ''
      fileInputRef.current.click()
    }
  }

  /**
   * Truncate long file names keeping both start and end segments.
   */
  const truncateMiddle = (text: string, start = 28, end = 18) => {
    if (!text) return ''
    if (text.length <= start + end + 3) return text
    return `${text.slice(0, start)}...${text.slice(-end)}`
  }

  /**
   * Handles file upload when new file(s) are selected
   */
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isPreview || disabled || cloudUploadBlocked || folderScopeUploadBlocked) return

    e.stopPropagation()

    const files = e.target.files
    if (!files || files.length === 0) return

    const { admitted: validFiles, rejections } = admitWithinSizeBudget(
      multiple ? filesArray : [],
      Array.from(files),
      sizeBudget
    )

    if (validFiles.length === 0) {
      showRejection(rejections.join('; '))
      return
    }

    const uploading = validFiles.map((file) => ({
      id: `upload-${Date.now()}-${generateShortId(7)}`,
      name: file.name,
      size: file.size,
    }))

    setUploadingFiles(uploading)
    setUploadProgress(0)
    setUploadError(null)

    const progressInterval = setInterval(() => {
      setUploadProgress((prev) => {
        const newProgress = prev + randomFloat() * 10
        return newProgress > 90 ? 90 : newProgress
      })
    }, 200)

    const uploadedFiles: UploadedFile[] = []
    const failures = [...rejections]

    for (const file of validFiles) {
      try {
        const data = await uploadFileMutation.mutateAsync({
          workspaceId,
          file,
          folderId: uploadTargetFolderId,
          skipToast: true,
          skipInvalidation: true,
        })

        uploadedFiles.push({
          name: data.file.name,
          path: data.file.url,
          key: data.file.key,
          id: data.file.id,
          size: data.file.size,
          type: data.file.type,
        })
      } catch (error) {
        logger.error(`Error uploading ${file.name}:`, error)
        failures.push(`${file.name}: ${getErrorMessage(error, 'Upload failed')}`)
      }
    }

    clearInterval(progressInterval)

    const clearUploads = () => {
      setUploadingFiles([])
      setUploadProgress(0)
    }

    if (failures.length === 0) {
      setUploadProgress(100)
      setTimeout(clearUploads, 500)
    } else {
      clearUploads()
      reportError('Failed to upload files', failures.join('; '))
    }

    if (uploadedFiles.length > 0) {
      void invalidateWorkspaceFileReads(queryClient, workspaceId)
      void queryClient.invalidateQueries({ queryKey: workspaceFilesKeys.storageInfo() })

      const wasAdded = commitValue((current) =>
        multiple ? mergeFiles(current, uploadedFiles) : uploadedFiles[0]
      )
      if (!wasAdded) {
        toast.error('Uploaded files were not added to the block', {
          description: `Select them from your workspace files: ${uploadedFiles.map((file) => file.name).join(', ')}`,
        })
      }
    }
  }

  /**
   * Handle selecting an existing workspace file
   */
  const handleSelectWorkspaceFile = (fileId: string) => {
    if (cloudUploadBlocked) return

    const selectedFile = workspaceFiles.find((f) => f.id === fileId)
    if (!selectedFile) return

    const uploadedFile: UploadedFile = {
      name: selectedFile.name,
      path: selectedFile.path,
      key: selectedFile.key,
      size: selectedFile.size,
      type: selectedFile.type,
      id: selectedFile.id,
      folderPath: selectedFile.folderPath ?? undefined,
    }

    // A pick has only ever been capped on a field with a total limit, which also caps each file.
    const alreadyAttached = multiple && filesArray.some((file) => file.path === uploadedFile.path)
    if (sizeBudget.maxTotalBytes !== undefined && !alreadyAttached) {
      const { rejections } = admitWithinSizeBudget(
        multiple ? filesArray : [],
        [uploadedFile],
        sizeBudget
      )
      if (rejections.length > 0) {
        showRejection(rejections.join('; '))
        return
      }
    }

    setUploadError(null)
    commitValue((current) => (multiple ? mergeFiles(current, [uploadedFile]) : uploadedFile))

    logger.info(`Selected workspace file: ${selectedFile.name}`, activeWorkflowId)
  }

  /**
   * Handles deletion of a single file
   */
  const handleRemoveFile = async (file: UploadedFile, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault()
      e.stopPropagation()
    }

    setDeletingFiles((prev) => ({ ...prev, [file.path || '']: true }))
    setUploadError(null)

    try {
      const decodedPath = file.path ? decodeURIComponent(file.path) : ''
      const isWorkspaceFile =
        workspaceId &&
        (decodedPath.includes(`/${workspaceId}/`) || decodedPath.includes(`${workspaceId}/`))

      if (!isWorkspaceFile) {
        try {
          await requestJson(fileDeleteContract, {
            body: { filePath: file.path },
          })
        } catch (err) {
          if (isApiClientError(err)) {
            throw new Error(err.message || `Failed to delete file: ${err.status}`)
          }
          throw err
        }
      }

      const wasRemoved = commitValue((current) =>
        toFieldValue(
          current.filter((f) => f.path !== file.path),
          multiple
        )
      )
      if (!wasRemoved) throw new Error('The field can no longer be edited')
    } catch (error) {
      logger.error('Failed to remove file', { workflowId: activeWorkflowId, error })
      reportError(
        'Failed to remove file',
        `Failed to remove ${file.name}: ${getErrorMessage(error, 'Try again.')}`
      )
    } finally {
      setDeletingFiles((prev) => {
        const updated = { ...prev }
        delete updated[file.path || '']
        return updated
      })
    }
  }

  const renderFileItem = (file: UploadedFile, index: number) => {
    const fileKey = file.path || ''
    const isDeleting = deletingFiles[fileKey]
    const displayName = truncateMiddle(file.name)
    const workflowSearchHighlight = getWorkflowSearchLabelHighlight({
      activeSearchTarget,
      blockId,
      subBlockId,
      valuePath: [index, 'name'],
      label: displayName,
    })

    return (
      <div
        key={fileKey}
        className='relative rounded-sm border border-[var(--border-1)] bg-[var(--surface-5)] px-2 py-1.5 hover-hover:bg-[var(--surface-active)] dark:bg-[var(--surface-5)]'
      >
        <div className='truncate pr-6 text-sm' title={file.name}>
          <span className='text-[var(--text-primary)]'>
            {formatDisplayText(displayName, { workflowSearchHighlight })}
          </span>
          <span className='ml-2 text-[var(--text-muted)]'>
            ({workspaceFileSizeLabel(file.size)})
          </span>
        </div>
        <Button
          aria-label='Remove file'
          type='button'
          variant='ghost'
          className='-translate-y-1/2 absolute top-1/2 right-[4px] size-6 p-0'
          onClick={(e) => handleRemoveFile(file, e)}
          disabled={isDeleting}
        >
          {isDeleting ? (
            <div className='size-4 animate-spin rounded-full border-[1.5px] border-current border-t-transparent' />
          ) : (
            <X className='size-4 opacity-50' />
          )}
        </Button>
      </div>
    )
  }

  const renderUploadingItem = (file: UploadingFile) => {
    return (
      <div
        key={file.id}
        className='flex items-center justify-between rounded-sm border border-[var(--border-1)] bg-[var(--surface-5)] px-2 py-1.5 dark:bg-[var(--surface-5)]'
      >
        <div className='flex-1 truncate pr-2 text-sm'>
          <span className='text-[var(--text-primary)]'>{file.name}</span>
          <span className='ml-2 text-[var(--text-muted)]'>
            ({workspaceFileSizeLabel(file.size)})
          </span>
        </div>
        <div className='flex size-5 shrink-0 items-center justify-center'>
          <div className='size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent' />
        </div>
      </div>
    )
  }

  const hasFiles = filesArray.length > 0
  const isUploading = uploadingFiles.length > 0

  // Options for multiple file mode (filters out already selected files)
  const comboboxOptions = useMemo(
    () => [
      {
        label: 'Upload new file',
        value: '__upload_new__',
        disabled: cloudUploadBlocked || folderScopeUploadBlocked,
      },
      ...[...availableWorkspaceFiles].sort(byFolderThenName).map((file) => {
        const isAccepted =
          !acceptedTypes || acceptedTypes === '*' || isFileTypeAccepted(file.type, acceptedTypes)
        return {
          label: workspaceFileOptionLabel(file),
          value: file.id,
          // When cloud is required, local workspace files are also unpublishable.
          disabled: !isAccepted || cloudUploadBlocked,
        }
      }),
    ],
    [availableWorkspaceFiles, acceptedTypes, cloudUploadBlocked, folderScopeUploadBlocked]
  )

  // Options for single file mode (includes all files, selected one will be highlighted)
  const singleFileOptions = useMemo(
    () => [
      {
        label: 'Upload new file',
        value: '__upload_new__',
        disabled: cloudUploadBlocked || folderScopeUploadBlocked,
      },
      ...[...scopedWorkspaceFiles].sort(byFolderThenName).map((file) => {
        const isAccepted =
          !acceptedTypes || acceptedTypes === '*' || isFileTypeAccepted(file.type, acceptedTypes)
        return {
          label: workspaceFileOptionLabel(file),
          value: file.id,
          disabled: !isAccepted || cloudUploadBlocked,
        }
      }),
    ],
    [scopedWorkspaceFiles, acceptedTypes, cloudUploadBlocked, folderScopeUploadBlocked]
  )

  // Find the selected file's workspace ID for highlighting in single file mode
  const selectedFileId = useMemo(() => {
    if (!hasFiles || multiple) return ''
    const currentFile = filesArray[0]
    if (!currentFile) return ''
    const matchedWorkspaceFile = findSelectedWorkspaceFile(currentFile, workspaceFiles)
    return matchedWorkspaceFile?.id || ''
  }, [filesArray, workspaceFiles, hasFiles, multiple])

  const handleComboboxChange = (value: string) => {
    setInputValue(value)

    // Look in full workspaceFiles list (not filtered) to allow re-selecting same file in single mode
    const selectedFile = workspaceFiles.find((file) => file.id === value)
    const isAcceptedType =
      selectedFile &&
      (!acceptedTypes ||
        acceptedTypes === '*' ||
        isFileTypeAccepted(selectedFile.type, acceptedTypes))

    const isValidOption = value === '__upload_new__' || isAcceptedType

    if (!isValidOption) {
      return
    }

    setInputValue('')

    if (value === '__upload_new__') {
      if (cloudUploadBlocked || folderScopeUploadBlocked) return
      handleOpenFileDialog({
        preventDefault: () => {},
        stopPropagation: () => {},
      } as React.MouseEvent)
    } else {
      handleSelectWorkspaceFile(value)
    }
  }

  return (
    <div role='presentation' className='w-full' onClick={(e) => e.stopPropagation()}>
      <input
        type='file'
        ref={fileInputRef}
        onChange={handleFileChange}
        style={{ display: 'none' }}
        accept={acceptedTypes}
        multiple={multiple}
        data-testid='file-input-element'
      />

      {showCloudStorageWarning && (
        <div className='mb-2 text-muted-foreground text-xs'>
          File uploads require cloud storage. Ask an admin to set up S3 or Azure Blob.
        </div>
      )}

      {folderScopeUploadBlocked && !loadingFolderScope && (
        <div className='mb-2 text-muted-foreground text-xs'>
          Choose one available folder to upload a new file.
        </div>
      )}

      {/* Error message */}
      {uploadError && <div className='mb-2 text-red-600 text-sm'>{uploadError}</div>}

      {/* File list with consistent spacing - only show for multiple mode or when uploading */}
      {((hasFiles && multiple) || isUploading) && (
        <div className={cn('space-y-2', multiple && 'mb-2')}>
          {/* Only show files that aren't currently uploading (for multiple mode only) */}
          {multiple &&
            filesArray.map((file, index) => {
              const isCurrentlyUploading = uploadingFiles.some(
                (uploadingFile) => uploadingFile.name === file.name
              )
              return !isCurrentlyUploading && renderFileItem(file, index)
            })}
          {isUploading && (
            <>
              {uploadingFiles.map(renderUploadingItem)}
              <div className='mt-1'>
                <Progress
                  value={uploadProgress}
                  className='h-2 w-full'
                  indicatorClassName='bg-foreground'
                />
                <div className='mt-1 text-center text-muted-foreground text-xs'>
                  {uploadProgress < 100 ? 'Uploading...' : 'Upload complete!'}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Add More dropdown for multiple files */}
      {hasFiles && multiple && !isUploading && (
        <Combobox
          options={comboboxOptions}
          value={inputValue}
          onChange={handleComboboxChange}
          onOpenChange={refreshPickerOnOpen}
          hasMore={pickerList.hasNextPage}
          isLoadingMore={pickerList.isFetchingNextPage}
          onLoadMore={pickerList.loadMore}
          placeholder={loadingWorkspaceFiles ? 'Loading files...' : '+ Add More'}
          disabled={disabled || loadingWorkspaceFiles}
          editable={true}
          filterOptions={true}
          isLoading={loadingWorkspaceFiles}
        />
      )}

      {/* Single file mode with file selected: show combobox-style UI with X and chevron */}
      {hasFiles && !multiple && !isUploading && (
        <SingleFileSelector
          file={filesArray[0]}
          options={singleFileOptions}
          selectedValue={selectedFileId}
          onInputChange={handleComboboxChange}
          onClear={(e) => handleRemoveFile(filesArray[0], e)}
          onOpenChange={refreshPickerOnOpen}
          onSearchChange={setInputValue}
          hasMore={pickerList.hasNextPage}
          isLoadingMore={pickerList.isFetchingNextPage}
          onLoadMore={pickerList.loadMore}
          disabled={disabled}
          isLoading={loadingWorkspaceFiles}
          truncateMiddle={truncateMiddle}
          isDeleting={deletingFiles[filesArray[0]?.path || '']}
          workflowSearchHighlight={getWorkflowSearchLabelHighlight({
            activeSearchTarget,
            blockId,
            subBlockId,
            valuePath: [],
            label: `${truncateMiddle(filesArray[0].name, 20, 12)} (${workspaceFileSizeLabel(filesArray[0].size)})`,
          })}
        />
      )}

      {/* Show dropdown selector if no files and not uploading */}
      {!hasFiles && !isUploading && (
        <Combobox
          options={comboboxOptions}
          value={inputValue}
          onChange={handleComboboxChange}
          onOpenChange={refreshPickerOnOpen}
          hasMore={pickerList.hasNextPage}
          isLoadingMore={pickerList.isFetchingNextPage}
          onLoadMore={pickerList.loadMore}
          placeholder={loadingWorkspaceFiles ? 'Loading files...' : 'Select or upload file'}
          disabled={disabled || loadingWorkspaceFiles}
          editable={true}
          filterOptions={true}
          isLoading={loadingWorkspaceFiles}
        />
      )}
    </div>
  )
}
