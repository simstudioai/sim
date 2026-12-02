'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import { ListFilter, X } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { compareStrings } from '@sim/utils/string'
import { useQueryStates } from 'nuqs'
import type { FileCommentThread } from '@/lib/api/contracts/workspace-file-comments'
import { CommentComposer } from '@/app/workspace/[workspaceId]/files/components/file-comments/comment-composer'
import { CommentThreadCard } from '@/app/workspace/[workspaceId]/files/components/file-comments/comment-thread-card'
import {
  type FileCommentLayout,
  useFileCommentLayout,
  useFileCommentsContext,
} from '@/app/workspace/[workspaceId]/files/components/file-comments/file-comments-context'
import { filesParsers, filesUrlKeys } from '@/app/workspace/[workspaceId]/files/search-params'
import { useCreateFileCommentThread } from '@/hooks/queries/workspace-file-comments'

type ThreadFilter = 'open' | 'resolved'

const FILTER_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
] as const satisfies readonly { value: ThreadFilter; label: string }[]

/** Open threads in the order their passages appear, detached ones last; resolved ones newest first. */
function orderThreads(
  threads: readonly FileCommentThread[],
  filter: ThreadFilter,
  layout: FileCommentLayout
): FileCommentThread[] {
  if (filter === 'resolved') {
    return threads
      .filter((thread) => thread.resolvedAt !== null)
      .sort((a, b) => compareStrings(b.resolvedAt ?? '', a.resolvedAt ?? ''))
  }
  const rank = new Map(layout.attached.map((id, index) => [id, index]))
  const rankOf = (thread: FileCommentThread) => rank.get(thread.id) ?? Number.POSITIVE_INFINITY
  return threads
    .filter((thread) => thread.resolvedAt === null)
    .sort((a, b) => rankOf(a) - rankOf(b) || compareStrings(a.createdAt, b.createdAt))
}

/**
 * The comments side panel beside the document. Pushes the editor over rather than covering it, so
 * a highlighted passage and its thread are always visible together.
 */
export function FileCommentsPanel() {
  const comments = useFileCommentsContext()
  const layout = useFileCommentLayout()
  const [{ comments: chosenTab }, setUrlState] = useQueryStates(filesParsers, filesUrlKeys)
  const [listElement, setListElement] = useState<HTMLDivElement | null>(null)
  const scrollEdges = useScrollEdges(listElement)
  const createThread = useCreateFileCommentThread()
  /** Whether the panel is open now, read when a post lands: closing it mid-post must not reopen it. */
  const isOpenRef = useRef(false)
  useEffect(() => {
    isOpenRef.current = comments?.isPanelOpen ?? false
  })
  const activeThreadId = comments?.activeThreadId ?? null
  const activeThread = comments?.threads.find((thread) => thread.id === activeThreadId)

  useEffect(() => {
    if (!activeThread || !listElement) return
    listElement
      .querySelector(`[data-comment-thread-card="${CSS.escape(activeThread.id)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeThread, listElement])

  if (!comments?.isPanelOpen) return null

  /** A selected thread shows the tab it belongs to; otherwise the tab chosen in the URL. */
  const filter: ThreadFilter = activeThread
    ? activeThread.resolvedAt
      ? 'resolved'
      : 'open'
    : (chosenTab ?? 'open')
  const visible = orderThreads(comments.threads, filter, layout)
  const detached = new Set(layout.detached)
  const resolvedCount = comments.threads.filter((thread) => thread.resolvedAt !== null).length
  const counts: Record<ThreadFilter, number> = {
    open: comments.threads.length - resolvedCount,
    resolved: resolvedCount,
  }
  /** Keyed by its passage below, so starting a comment elsewhere never carries this text over. */
  const draft = comments.draft

  const chooseTab = (tab: ThreadFilter) => {
    comments.setPanelOpen(true)
    void setUrlState(
      { comments: tab === 'resolved' ? 'resolved' : null, comment: null },
      { history: 'replace' }
    )
  }

  const close = () => comments.setPanelOpen(false)

  return (
    <aside
      aria-label='Comments'
      className='flex h-full w-[340px] shrink-0 flex-col border-[var(--border)] border-l bg-[var(--bg)] max-md:absolute max-md:inset-0 max-md:z-[var(--z-dropdown)] max-md:w-full'
    >
      <div
        className={cn(
          'flex h-[44px] shrink-0 items-center gap-2 px-3',
          scrollEdges.top && 'border-[var(--border)] border-b'
        )}
      >
        <h2 className='flex-1 text-[var(--text-body)] text-sm'>
          {filter === 'open' ? 'Comments' : 'Resolved comments'}
        </h2>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant='ghost'
              size='icon'
              aria-label='Filter comments'
              className={cn(filter === 'resolved' && 'bg-[var(--surface-active)]')}
            >
              <ListFilter />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end'>
            <DropdownMenuRadioGroup
              value={filter}
              onValueChange={(value) => chooseTab(value === 'resolved' ? 'resolved' : 'open')}
            >
              {FILTER_OPTIONS.map((option) => (
                <DropdownMenuRadioItem key={option.value} value={option.value}>
                  <span className='flex-1'>{option.label}</span>
                  <span className='text-[var(--text-muted)] tabular-nums'>
                    {counts[option.value]}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant='ghost' size='icon' aria-label='Close comments' onClick={close}>
          <X />
        </Button>
      </div>
      <div
        ref={setListElement}
        {...scrollFadeAttributes(scrollEdges)}
        className={cn('flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2', scrollFadeClass)}
      >
        {draft && (
          <div className='flex flex-col gap-2 rounded-lg bg-[var(--surface-4)] p-2.5'>
            <OverflowText
              label={draft.exact}
              className='min-w-0 text-[var(--text-muted)] text-caption'
            />
            <CommentComposer
              key={`${draft.prefix}\u0000${draft.exact}\u0000${draft.suffix}`}
              members={comments.members}
              placeholder='Add a comment'
              submitLabel='Comment'
              autoFocus
              isPending={createThread.isPending}
              onCancel={comments.cancelDraft}
              onSubmit={(body) =>
                createThread.mutate(
                  {
                    workspaceId: comments.workspaceId,
                    fileId: comments.fileId,
                    anchor: draft,
                    body,
                  },
                  {
                    onSuccess: ({ thread }) => {
                      if (isOpenRef.current) comments.selectThread(thread.id)
                    },
                    onError: (error) =>
                      toast.error(getErrorMessage(error, 'Could not post the comment')),
                  }
                )
              }
            />
          </div>
        )}
        {visible.map((thread) => (
          <CommentThreadCard key={thread.id} thread={thread} isDetached={detached.has(thread.id)} />
        ))}
        {comments.isError && visible.length === 0 && (
          <p className='px-6 py-8 text-center text-[var(--text-error)] text-small'>
            Could not load comments
          </p>
        )}
        {!draft && visible.length === 0 && !comments.isLoading && !comments.isError && (
          <div className='flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center'>
            <p className='text-[var(--text-body)] text-small'>
              {filter === 'open' ? 'No open comments' : 'No resolved comments'}
            </p>
            {filter === 'open' && (
              <p className='text-[var(--text-muted)] text-caption'>
                Select text in the file and choose Comment.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
