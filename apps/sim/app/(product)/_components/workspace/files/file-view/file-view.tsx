'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Menu } from '@sim/emcn/menu'
import { SidePanel } from '@sim/emcn/side-panel'
import { getErrorMessage } from '@sim/utils/errors'
import { notFound, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import {
  FileDocAvatars,
  FileDocRoomProvider,
} from '@/components/file-viewer/collaboration/file-doc-room'
import { FileControlsProvider, FileControlsSlot } from '@/components/file-viewer/file-controls'
import {
  FileViewer,
  isCsvStreamOnly,
  isMarkdownFile,
  isPreviewable,
} from '@/components/file-viewer/file-viewer'
import type { FileStreamProps, PreviewMode } from '@/components/file-viewer/types'
import { workspacePath } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { FileAccess } from '@/app/(product)/_components/workspace/files/file-access/file-access'
import { FileControlBar } from '@/app/(product)/_components/workspace/files/file-view/file-control-bar'
import styles from '@/app/(product)/_components/workspace/files/file-view/file-view.module.css'
import { useSaveConflict } from '@/app/(product)/_components/workspace/files/file-view/use-save-conflict'
import { ShareModal } from '@/app/(product)/_components/workspace/files/share-modal/share-modal'
import { folderTrail } from '@/app/(product)/_components/workspace/resource-table/list-menus'
import {
  RecordButton,
  useEmbeddedWorkspacePage,
  WorkspaceEmpty,
  WorkspaceRecordPage,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import {
  type FileDownloadSource,
  fileAbsoluteHref,
  filesParsers,
  filesUrlKeys,
  fileViewParams,
  fileViewUrlKeys,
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

/** Whether a file reads as its source, its rendered view, or both side by side. */
function offersModes(file: WorkspaceFileRecord) {
  return (
    isPreviewable(file) &&
    !isCsvStreamOnly(file) &&
    !isMarkdownFile(file) &&
    file.type !== SIM_PAGE_CONTENT_TYPE
  )
}

/**
 * A workspace file opened from Files (docs/platform-brief.md L635–639): its trail with the commands
 * on the file itself, its one control bar, then the viewer or editor filling the pane and scrolling
 * itself, with Access (who its share reaches) docked beside it as a side panel. The bar is about what
 * is open: how it is shown and its own controls on the left and, on the right, who is here, what its
 * editor offers, Download and Access. A chat panel tab shows the same without Access.
 */
export function FileView({ workspaceId, fileId, stream }: FileViewProps) {
  const router = useRouter()
  const embedded = useEmbeddedWorkspacePage()
  const access = useResourceListAccess(workspaceId, 'hideFilesTab')
  // A `workspace-files-changed` broadcast refetches this file and its folder trail, as on the list.
  useWorkspaceFilesRoom(workspaceId)
  const record = useWorkspaceFileRecord(workspaceId, fileId)
  const { data: folders } = useWorkspaceFileFolders(workspaceId)
  const folderById = useMemo(
    () => Object.fromEntries((folders ?? []).map((folder) => [folder.id, folder])),
    [folders]
  )
  const recordState = workspaceFileRecordState(record)
  const file = record.data ?? null
  const shareOffered = useCanOpenFileShare(workspaceId, file?.id, access.isCapabilityAllowed)
  const canShare = access.canEdit && shareOffered
  const [{ new: isNewFile }, setFilesParams] = useQueryStates(filesParsers, filesUrlKeys)
  const [{ fileTab }, setFileView] = useQueryStates(fileViewParams, fileViewUrlKeys)
  /** `?new=1` is read once: it opens the editor for a file just created, then leaves the URL. */
  const [composing] = useState(isNewFile)
  const deriveTitle = useDeriveFileTitle(workspaceId)
  const addToChat = useAddToChat()
  const deleteFile = useDeleteWorkspaceFile()
  const { mutateAsync: renameFile } = useRenameWorkspaceFile()
  const { copy } = useClipboard()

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

  const fileName = file?.name ?? 'file'
  const { onSaveConflictChange, draftControls, discardDialog } = useSaveConflict(fileId, fileName)
  const handleSaveStatusChange = useCallback(
    (status: SaveStatus, retry?: () => Promise<void>) => {
      setSaveStatus(status)
      if (status === 'error') {
        toast.error(`Failed to save "${fileName}"`, {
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
      gutter={embedded ? 'compact' : 'page'}
      autoFocus={composing}
      onDirtyChange={setIsDirty}
      onSaveStatusChange={handleSaveStatusChange}
      onSaveConflictChange={onSaveConflictChange}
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

  const copyLink = async () => {
    const copied = await copy(fileAbsoluteHref(workspaceId, fileId))
    if (copied) toast.success('Copied link to clipboard')
    else toast.error('Failed to copy')
  }

  const trail = (
    <Breadcrumbs
      label='Location'
      items={[
        ...folderTrail({
          rootLabel: 'Files',
          chain: folderChain(folderById, file?.folderId),
          hrefFor: (folderId) => filesListHref(workspaceId, folderId),
        }),
        ...(file ? [{ id: file.id, label: file.name }] : []),
      ]}
    />
  )

  const read: WorkspaceRead =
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

  const accessOpen = !embedded && fileTab === 'access'
  const setAccessOpen = (open: boolean) => void setFileView({ fileTab: open ? 'access' : null })

  return (
    <FileDocRoomProvider>
      <FileControlsProvider>
        <WorkspaceRecordPage
          trail={trail}
          actions={
            <>
              <RecordButton label='Copy link' icon='I006' onClick={() => void copyLink()} />
              {access.canEdit && (
                <RecordButton label='Rename' icon='I036' onClick={() => setDialog('rename')} />
              )}
              {canShare && (
                <RecordButton label='Invite' icon='invite' onClick={() => setDialog('share')} />
              )}
              {access.canEdit && (
                <RecordButton
                  label='Delete'
                  icon='trash'
                  destructive
                  onClick={() => setDialog('delete')}
                />
              )}
            </>
          }
          controls={
            <FileControlBar
              view={
                file &&
                offersModes(file) && (
                  <Menu
                    label='View'
                    triggerSize='default'
                    options={[
                      {
                        value: 'editor',
                        label: access.canEdit ? 'Edit' : 'Source',
                        icon: access.canEdit ? 'I036' : 'code',
                      },
                      { value: 'split', label: 'Split', icon: 'columns' },
                      { value: 'preview', label: 'Preview', icon: 'eye' },
                    ]}
                    value={previewMode}
                    onValueChange={(mode) => setChosenMode(mode as PreviewMode)}
                  />
                )
              }
            >
              <FileDocAvatars />
              {draftControls}
              <FileControlsSlot side='end' />
              <RecordButton label='Download' icon='I049' onClick={() => void download()} />
              {!embedded && (
                <RecordButton
                  label='Access'
                  icon='I133'
                  selected={accessOpen}
                  onClick={() => setAccessOpen(!accessOpen)}
                />
              )}
            </FileControlBar>
          }
          layout='canvas'
          read={read}
        >
          <div className={styles.workspace}>
            <div className={styles.viewer}>{viewer}</div>
            {accessOpen && file && (
              <SidePanel
                title='Access'
                width='rail'
                storageKey='file-access'
                onClose={() => setAccessOpen(false)}
              >
                <FileAccess workspaceId={workspaceId} file={file} canEdit={access.canEdit} />
              </SidePanel>
            )}
          </div>
        </WorkspaceRecordPage>
      </FileControlsProvider>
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
      {discardDialog}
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
