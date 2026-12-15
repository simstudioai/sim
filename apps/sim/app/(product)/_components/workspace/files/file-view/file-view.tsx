'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { type BreadcrumbItem, Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Icon, type IconName } from '@sim/emcn/icon'
import type { MenuAction } from '@sim/emcn/menu'
import { FailureNotice } from '@sim/emcn/status'
import { Tabs } from '@sim/emcn/tabs'
import { getErrorMessage } from '@sim/utils/errors'
import { notFound, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import {
  FileDocAvatars,
  FileDocRoomProvider,
} from '@/components/file-viewer/collaboration/file-doc-room'
import {
  FileViewer,
  isCsvStreamOnly,
  isMarkdownFile,
  isPreviewable,
  isTextEditable,
} from '@/components/file-viewer/file-viewer'
import type { FileStreamProps, PreviewMode } from '@/components/file-viewer/types'
import { workspacePath } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import {
  DirectoryBack,
  DirectoryPage,
  DirectorySubject,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import { FileAccess } from '@/app/(product)/_components/workspace/files/file-access/file-access'
import styles from '@/app/(product)/_components/workspace/files/file-view/file-view.module.css'
import { ShareModal } from '@/app/(product)/_components/workspace/files/share-modal/share-modal'
import {
  LiveWorkspacePage,
  useEmbeddedWorkspacePage,
  WorkspaceEmpty,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import {
  fileAbsoluteHref,
  type FileDownloadSource,
  fileBrowserTypeLabel,
  filesParsers,
  filesUrlKeys,
  fileViewParams,
  fileViewUrlKeys,
  formatFileSize,
  isArchiveFileName,
  type SaveStatus,
  SIM_PAGE_CONTENT_TYPE,
  triggerFileDownload,
  useAddToChat,
  useCanOpenFileShare,
  useDeleteWorkspaceFile,
  useDeriveFileTitle,
  useRenameWorkspaceFile,
  useWorkspaceFileRecord,
  useWorkspaceFilesRoom,
  type WorkspaceFileRecord,
  workspaceFileRecordState,
} from '@/app/(product)/_lib/data/files'
import { useResourceListAccess, useWorkspaceFileFolders } from '@/app/(product)/_lib/data/folders'
import { useSettingsUnsavedGuard } from '@/app/(product)/_lib/data/settings-guard'
import { folderChain } from '@/app/(product)/_lib/folder-chain'

interface FileViewProps {
  workspaceId: string
  fileId: string
  /** What an agent is writing into the file, when a chat panel tab shows it mid-write. */
  stream?: FileStreamProps
}

/** The Files list, opened at a folder. */
function filesListHref(workspaceId: string, folderId: string | null | undefined) {
  const base = workspacePath(workspaceId, 'files')
  return folderId ? `${base}?folderId=${encodeURIComponent(folderId)}` : base
}

/** The file's kind as its subject row's mark. */
function fileIcon(file: WorkspaceFileRecord): IconName {
  if (isArchiveFileName(file.name)) return 'I061'
  if (file.type.startsWith('image/')) return 'I059'
  if (file.type.startsWith('audio/')) return 'I083'
  if (file.type.startsWith('text/') || /\.(md|txt|csv|json)$/i.test(file.name)) return 'I075'
  return 'I015'
}

/** Edit → Split → Preview for a previewable text file, a two-way toggle otherwise. */
function nextModeAction(file: WorkspaceFileRecord, mode: PreviewMode) {
  const streamOnly = isCsvStreamOnly(file)
  const canEditText = isTextEditable(file) && !streamOnly
  const canPreview = isPreviewable(file) && !streamOnly
  const inlineMarkdown = isMarkdownFile(file)
  const simPage = file.type === SIM_PAGE_CONTENT_TYPE
  if (canEditText && canPreview && !inlineMarkdown && !simPage) {
    if (mode === 'editor') return { label: 'Split', icon: 'I038' as const, next: 'split' as const }
    if (mode === 'split')
      return { label: 'Preview', icon: 'eye' as const, next: 'preview' as const }
    return { label: 'Edit', icon: 'I036' as const, next: 'editor' as const }
  }
  if (canPreview && !inlineMarkdown && !simPage) {
    return mode === 'preview'
      ? { label: 'Edit', icon: 'I036' as const, next: 'editor' as const }
      : { label: 'Preview', icon: 'eye' as const, next: 'preview' as const }
  }
  return null
}

/**
 * A workspace file opened from Files (docs/platform-brief.md L635–639): Back, the file as its
 * subject with its actions and Invite on the right, then Details (the viewer or editor, with the
 * mode toggle beside the tabs) and Access (who its share reaches). In a chat panel tab the viewer
 * keeps its location trail and actions in a control bar.
 */
export function FileView({ workspaceId, fileId, stream }: FileViewProps) {
  const router = useRouter()
  const embedded = useEmbeddedWorkspacePage()
  const access = useResourceListAccess(workspaceId, 'hideFilesTab')
  // A `workspace-files-changed` broadcast refetches this file and its folder trail, as on the list.
  useWorkspaceFilesRoom(workspaceId)
  const record = useWorkspaceFileRecord(workspaceId, fileId)
  const recordState = workspaceFileRecordState(record)
  const file = record.data ?? null
  const shareOffered = useCanOpenFileShare(workspaceId, file?.id, access.isCapabilityAllowed)
  const canShare = access.canEdit && shareOffered
  const [{ new: isNewFile }, setFilesParams] = useQueryStates(filesParsers, filesUrlKeys)
  const [{ fileTab }, setFileView] = useQueryStates(fileViewParams, fileViewUrlKeys)
  /** `?new=1` is read once: it opens the editor for a file just created, then leaves the URL. */
  const [composing] = useState(isNewFile)
  const { data: folders } = useWorkspaceFileFolders(workspaceId)
  const deriveTitle = useDeriveFileTitle(workspaceId)
  const addToChat = useAddToChat()
  const deleteFile = useDeleteWorkspaceFile()
  const { mutateAsync: renameFile } = useRenameWorkspaceFile()
  const { copied: linkCopied, copy } = useClipboard()

  const saveRef = useRef<(() => Promise<void>) | null>(null)
  const discardRef = useRef<(() => void) | null>(null)
  const downloadSourceRef = useRef<FileDownloadSource | null>(null)
  /** A file this page just deleted reads as missing until the list it returns to opens. */
  const [leaving, setLeaving] = useState(false)

  const [chosenMode, setChosenMode] = useState<PreviewMode | null>(null)
  const [isDirty, setIsDirty] = useState(false)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [dialog, setDialog] = useState<'rename' | 'share' | 'delete' | null>(null)

  const previewMode: PreviewMode =
    chosenMode ?? (!composing && file && isPreviewable(file) ? 'preview' : 'editor')

  useEffect(() => {
    if (isNewFile) void setFilesParams({ new: null }, { history: 'replace', scroll: false })
  }, [isNewFile, setFilesParams])

  useSettingsUnsavedGuard({
    isDirty,
    onDiscard: () => {
      discardRef.current?.()
      setIsDirty(false)
      setSaveStatus('idle')
    },
  })

  const saveStatusRef = useRef(saveStatus)
  saveStatusRef.current = saveStatus
  const isDirtyRef = useRef(isDirty)
  isDirtyRef.current = isDirty
  const save = useCallback(async () => {
    if (!saveRef.current || !isDirtyRef.current || saveStatusRef.current === 'saving') return
    await saveRef.current()
  }, [])

  // Cmd/Ctrl+S outside the editor; the editors save their own and mark the key handled.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if ((event.metaKey || event.ctrlKey) && event.key === 's') {
        event.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [save])

  const fileName = file?.name
  const handleSaveStatusChange = useCallback(
    (status: SaveStatus, retry?: () => Promise<void>) => {
      setSaveStatus(status)
      if (status === 'error') {
        toast.error(`Failed to save "${fileName ?? 'file'}"`, {
          action: { label: 'Retry', onClick: () => void retry?.() },
        })
      }
    },
    [fileName]
  )

  const download = useCallback(async () => {
    if (!file) return
    try {
      await triggerFileDownload(file, downloadSourceRef.current)
    } catch (error) {
      toast.error(getErrorMessage(error, `Failed to download "${file.name}"`))
    }
  }, [file])

  const copyLink = useCallback(() => {
    void copy(fileAbsoluteHref(workspaceId, fileId))
  }, [copy, workspaceId, fileId])

  const folderById = useMemo(
    () => Object.fromEntries((folders ?? []).map((folder) => [folder.id, folder])),
    [folders]
  )

  const trail = useMemo((): BreadcrumbItem[] => {
    const commands: MenuAction[] = [
      { id: 'download', label: 'Download', icon: 'I049', onSelect: () => void download() },
      { id: 'copy-link', label: 'Copy link', icon: 'link', onSelect: copyLink },
      ...(access.canEdit
        ? [
            {
              id: 'rename',
              label: 'Rename',
              icon: 'I036' as const,
              onSelect: () => setDialog('rename'),
            },
            ...(canShare
              ? [
                  {
                    id: 'share',
                    label: 'Share',
                    icon: 'I030' as const,
                    onSelect: () => setDialog('share'),
                  },
                ]
              : []),
            {
              id: 'delete',
              label: 'Delete',
              destructive: true,
              separatorBefore: true,
              onSelect: () => setDialog('delete'),
            },
          ]
        : []),
    ]
    return [
      { id: 'files', label: 'Files', href: filesListHref(workspaceId, null) },
      ...folderChain(folderById, file?.folderId).map((folder) => ({
        id: folder.id,
        label: folder.name,
        href: filesListHref(workspaceId, folder.id),
      })),
      ...(file ? [{ id: file.id, label: file.name, actions: commands }] : []),
    ]
  }, [workspaceId, folderById, file, access.canEdit, canShare, download, copyLink])

  const modeAction = file ? nextModeAction(file, previewMode) : null

  const controls = (
    <ControlBar trail={<Breadcrumbs label='Location' items={trail} />}>
      {file && (
        <>
          <FileDocAvatars />
          {modeAction && (
            <Button
              size='sm'
              iconLeft={modeAction.icon}
              onClick={() => setChosenMode(modeAction.next)}
            >
              {modeAction.label}
            </Button>
          )}
          <Button size='sm' iconLeft={linkCopied ? 'I072' : 'link'} onClick={copyLink}>
            {linkCopied ? 'Copied' : 'Copy link'}
          </Button>
          <Button size='sm' iconLeft='I049' onClick={() => void download()}>
            Download
          </Button>
          {access.canEdit && (
            <>
              {canShare && (
                <Button size='sm' iconLeft='I030' onClick={() => setDialog('share')}>
                  Share
                </Button>
              )}
              <Button
                variant='destructive'
                size='sm'
                iconLeft='I061'
                onClick={() => setDialog('delete')}
              >
                Delete
              </Button>
            </>
          )}
        </>
      )}
    </ControlBar>
  )

  if (recordState === 'missing' && !embedded && !leaving) notFound()
  if (recordState === 'missing' && embedded)
    return (
      <WorkspaceEmpty
        title='File not found'
        description='This file may have been deleted or moved.'
      />
    )

  const viewer = file && (
    <FileViewer
      key={file.id}
      file={file}
      workspaceId={workspaceId}
      canEdit={access.canEdit}
      previewMode={previewMode}
      autoFocus={composing}
      onDirtyChange={setIsDirty}
      onSaveStatusChange={handleSaveStatusChange}
      saveRef={saveRef}
      downloadSourceRef={downloadSourceRef}
      discardRef={discardRef}
      onAddToChat={addToChat}
      onDownload={() => void download()}
      collaborative
      onDeriveTitleFromHeading={deriveTitle}
      enableFind
      streamingContent={stream?.streamingContent}
      isAgentEditing={stream?.isAgentEditing}
      streamIsIncremental={stream?.streamIsIncremental}
      streamOperation={stream?.streamOperation}
      disableStreamingAutoScroll={stream?.disableStreamingAutoScroll}
      previewContextKey={stream?.previewContextKey}
    />
  )

  const subjectActions = file && (
    <>
      {access.canEdit && (
        <Button variant='destructive' onClick={() => setDialog('delete')}>
          Delete
        </Button>
      )}
      {access.canEdit && <Button onClick={() => setDialog('rename')}>Rename</Button>}
      <Button onClick={() => void download()}>Download</Button>
      <Button onClick={copyLink}>{linkCopied ? 'Copied' : 'Copy link'}</Button>
      {canShare && (
        <Button variant='outline' onClick={() => setDialog('share')}>
          Invite
        </Button>
      )}
    </>
  )

  return (
    <FileDocRoomProvider>
      {embedded ? (
        <LiveWorkspacePage
          workspaceId={workspaceId}
          current='files'
          layout='fill'
          controls={controls}
          read={
            recordState === 'failed'
              ? {
                  status: 'error',
                  message: getErrorMessage(record.error, 'This file could not be loaded.'),
                  retrying: record.isFetching,
                  onRetry: () => void record.refetch(),
                }
              : recordState === 'found'
                ? { status: 'ready' }
                : { status: 'pending' }
          }
        >
          {viewer}
        </LiveWorkspacePage>
      ) : (
        <DirectoryPage>
          <DirectoryBack href={filesListHref(workspaceId, file?.folderId)} />
          {recordState === 'failed' && (
            <FailureNotice
              message={getErrorMessage(record.error, 'This file could not be loaded.')}
              retrying={record.isFetching}
              onRetry={() => void record.refetch()}
            />
          )}
          {file && (
            <>
              <DirectorySubject
                leading={<Icon name={fileIcon(file)} />}
                title={file.name}
                detail={`${fileBrowserTypeLabel(file.type, file.name)} · ${formatFileSize(file.size, { includeBytes: true })}`}
                actions={subjectActions}
              />
              <Tabs
                label='File'
                current={fileTab}
                onSelect={(id) => void setFileView({ fileTab: id === 'access' ? 'access' : null })}
                actions={
                  fileTab === 'details' && (
                    <>
                      <FileDocAvatars />
                      {modeAction && (
                        <Button onClick={() => setChosenMode(modeAction.next)}>
                          {modeAction.label}
                        </Button>
                      )}
                    </>
                  )
                }
                items={[
                  {
                    id: 'details',
                    label: 'Details',
                    content: <div className={styles.viewer}>{viewer}</div>,
                  },
                  {
                    id: 'access',
                    label: 'Access',
                    content: (
                      <FileAccess workspaceId={workspaceId} file={file} canEdit={access.canEdit} />
                    ),
                  },
                ]}
              />
            </>
          )}
        </DirectoryPage>
      )}
      <RenameDialog
        target={file && dialog === 'rename' ? file : null}
        noun='file'
        onClose={() => setDialog(null)}
        onRename={(id, name) => renameFile({ workspaceId, fileId: id, name, quiet: true })}
      />
      {file && (
        <ShareModal
          open={dialog === 'share'}
          onOpenChange={(open) => setDialog(open ? 'share' : null)}
          workspaceId={workspaceId}
          fileId={file.id}
          fileName={file.name}
          initialShare={file.share ?? null}
        />
      )}
      <AlertDialog
        target={dialog === 'delete' ? file : null}
        onClose={() => setDialog(null)}
        title='Delete file'
        description={(target) =>
          `Are you sure you want to delete ${target.name}? You can restore it from Recently deleted in Settings.`
        }
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (target) => {
          setLeaving(true)
          try {
            await deleteFile.mutateAsync({ workspaceId, fileId: target.id })
          } catch (error) {
            setLeaving(false)
            throw error
          }
          setIsDirty(false)
          if (!embedded) router.push(filesListHref(workspaceId, target.folderId))
        }}
      />
    </FileDocRoomProvider>
  )
}
