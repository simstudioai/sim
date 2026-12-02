'use client'

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { FILE_DOC_EVENTS, type FileDocCommentsChanged } from '@sim/realtime-protocol/file-doc'
import { useQueryClient } from '@tanstack/react-query'
import { useQueryStates } from 'nuqs'
import type {
  FileCommentAnchor,
  FileCommentThread,
} from '@/lib/api/contracts/workspace-file-comments'
import { useSession } from '@/lib/auth/client'
import { filesParsers, filesUrlKeys } from '@/app/workspace/[workspaceId]/files/search-params'
import { useSocket } from '@/app/workspace/providers/socket-provider'
import { useWorkspaceMembersQuery, type WorkspaceMember } from '@/hooks/queries/workspace'
import { fileCommentKeys, useFileComments } from '@/hooks/queries/workspace-file-comments'

/** Where each thread's passage sits, as reported by the editor. */
export interface FileCommentLayout {
  /** Threads whose passage is in the document, in document order. */
  attached: readonly string[]
  /** Threads whose passage is no longer in the document. */
  detached: readonly string[]
}

const EMPTY_LAYOUT: FileCommentLayout = { attached: [], detached: [] }

function sameLayout(a: FileCommentLayout, b: FileCommentLayout): boolean {
  const same = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && x.every((id, index) => id === y[index])
  return same(a.attached, b.attached) && same(a.detached, b.detached)
}

/** Who is looking at which file, and what they can do: stable for the life of the open file. */
interface FileCommentActions {
  workspaceId: string
  fileId: string
  currentUserId: string | null
  /** Whether the viewer can edit the file, which also lets them resolve any thread. */
  canEdit: boolean
  setPanelOpen: (open: boolean) => void
  selectThread: (threadId: string | null) => void
  startDraft: (anchor: FileCommentAnchor) => void
  cancelDraft: () => void
  /** Set by the editor; the panel orders threads by it. */
  reportLayout: (layout: FileCommentLayout) => void
  /** The editor registers how to bring a thread's passage into view; returns the unregister. */
  registerScrollHandler: (handler: (threadId: string) => void) => () => void
  scrollToThread: (threadId: string) => void
}

/** What changes as people comment: the threads, the selection, the draft and the panel. */
interface FileCommentsState {
  threads: readonly FileCommentThread[]
  isLoading: boolean
  /** The threads could not be loaded, so an empty list does not mean the file has none. */
  isError: boolean
  members: readonly WorkspaceMember[]
  isPanelOpen: boolean
  activeThreadId: string | null
  /** The passage a new comment is being written for, before it is saved. */
  draft: FileCommentAnchor | null
}

/**
 * Three contexts so each reader re-renders only for what it uses: the editor reads the stable
 * actions, a small highlight child reads the state, and only the panel reads the layout, which
 * moves whenever someone types above a commented passage.
 */
const FileCommentActionsContext = createContext<FileCommentActions | null>(null)
const FileCommentsStateContext = createContext<FileCommentsState | null>(null)
const FileCommentLayoutContext = createContext<FileCommentLayout>(EMPTY_LAYOUT)

/** The open file's comment actions, or `null` on surfaces that do not offer comments. */
export function useFileCommentActions(): FileCommentActions | null {
  return useContext(FileCommentActionsContext)
}

/** The open file's comment state, or `null` on surfaces that do not offer comments. */
export function useFileCommentsState(): FileCommentsState | null {
  return useContext(FileCommentsStateContext)
}

/** Actions and state together, for the panel's components, which render from both. */
export function useFileCommentsContext(): (FileCommentActions & FileCommentsState) | null {
  const actions = useFileCommentActions()
  const state = useFileCommentsState()
  return actions && state ? { ...actions, ...state } : null
}

export function useFileCommentLayout(): FileCommentLayout {
  return useContext(FileCommentLayoutContext)
}

interface FileCommentsProviderProps {
  workspaceId: string
  fileId: string
  canEdit: boolean
  children: ReactNode
}

/**
 * Owns comments for one open file: the threads, which one is selected (kept in the URL so a link
 * from a notification email opens it), the draft being written, and the panel. The editor and the
 * panel both read it; it also refetches the threads whenever the file's realtime room reports a
 * change, so other people's comments appear without a reload.
 */
export function FileCommentsProvider({
  workspaceId,
  fileId,
  canEdit,
  children,
}: FileCommentsProviderProps) {
  const queryClient = useQueryClient()
  const { data: session } = useSession()
  const { socket } = useSocket()
  const { data: threads = [], isLoading, isError } = useFileComments(workspaceId, fileId)
  const { data: members = [] } = useWorkspaceMembersQuery(workspaceId)
  const [{ comment: activeThreadId }, setUrlState] = useQueryStates(filesParsers, filesUrlKeys)
  const [isPanelToggledOpen, setPanelToggledOpen] = useState(false)
  const [draft, setDraft] = useState<FileCommentAnchor | null>(null)
  const [layout, setLayout] = useState<FileCommentLayout>(EMPTY_LAYOUT)
  const scrollHandlerRef = useRef<((threadId: string) => void) | null>(null)

  useEffect(() => {
    if (!socket) return
    const handleChanged = (payload: FileDocCommentsChanged) => {
      if (payload.fileId !== fileId) return
      void queryClient.invalidateQueries({ queryKey: fileCommentKeys.list(workspaceId, fileId) })
    }
    socket.on(FILE_DOC_EVENTS.COMMENTS_CHANGED, handleChanged)
    return () => {
      socket.off(FILE_DOC_EVENTS.COMMENTS_CHANGED, handleChanged)
    }
  }, [socket, queryClient, workspaceId, fileId])

  /** A selected thread or a draft keeps the panel open; a link to a thread that is gone does not. */
  const isPanelOpen =
    isPanelToggledOpen || draft !== null || threads.some((thread) => thread.id === activeThreadId)

  const setPanelOpen = useCallback(
    (open: boolean) => {
      setPanelToggledOpen(open)
      if (open) return
      setDraft(null)
      void setUrlState({ comment: null }, { history: 'replace' })
    },
    [setUrlState]
  )

  const selectThread = useCallback(
    (threadId: string | null) => {
      void setUrlState({ comment: threadId }, { history: 'replace' })
      if (!threadId) return
      setPanelToggledOpen(true)
      setDraft(null)
    },
    [setUrlState]
  )

  const startDraft = useCallback(
    (anchor: FileCommentAnchor) => {
      setDraft(anchor)
      setPanelToggledOpen(true)
      void setUrlState({ comment: null }, { history: 'replace' })
    },
    [setUrlState]
  )

  const cancelDraft = useCallback(() => setDraft(null), [])

  const reportLayout = useCallback(
    (next: FileCommentLayout) =>
      setLayout((current) => (sameLayout(current, next) ? current : next)),
    []
  )

  const registerScrollHandler = useCallback((handler: (threadId: string) => void) => {
    scrollHandlerRef.current = handler
    return () => {
      if (scrollHandlerRef.current === handler) scrollHandlerRef.current = null
    }
  }, [])

  const scrollToThread = useCallback((threadId: string) => {
    scrollHandlerRef.current?.(threadId)
  }, [])

  const currentUserId = session?.user?.id ?? null
  const actions = useMemo<FileCommentActions>(
    () => ({
      workspaceId,
      fileId,
      currentUserId,
      canEdit,
      setPanelOpen,
      selectThread,
      startDraft,
      cancelDraft,
      reportLayout,
      registerScrollHandler,
      scrollToThread,
    }),
    [
      workspaceId,
      fileId,
      currentUserId,
      canEdit,
      setPanelOpen,
      selectThread,
      startDraft,
      cancelDraft,
      reportLayout,
      registerScrollHandler,
      scrollToThread,
    ]
  )
  const state = useMemo<FileCommentsState>(
    () => ({ threads, isLoading, isError, members, isPanelOpen, activeThreadId, draft }),
    [threads, isLoading, isError, members, isPanelOpen, activeThreadId, draft]
  )

  return (
    <FileCommentActionsContext value={actions}>
      <FileCommentsStateContext value={state}>
        <FileCommentLayoutContext value={layout}>{children}</FileCommentLayoutContext>
      </FileCommentsStateContext>
    </FileCommentActionsContext>
  )
}
