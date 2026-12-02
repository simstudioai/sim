'use client'

import { useEffect, useRef, useState } from 'react'
import { Button, ChipSwitch, toast } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { compareStrings } from '@sim/utils/string'
import type { FileCommentThread } from '@/lib/api/contracts/workspace-file-comments'
import { CommentComposer } from '@/app/workspace/[workspaceId]/files/components/file-comments/comment-composer'
import { CommentThreadCard } from '@/app/workspace/[workspaceId]/files/components/file-comments/comment-thread-card'
import {
  type FileCommentLayout,
  useFileCommentLayout,
  useFileCommentsContext,
} from '@/app/workspace/[workspaceId]/files/components/file-comments/file-comments-context'
import { useCreateFileCommentThread } from '@/hooks/queries/workspace-file-comments'

type ThreadFilter = 'open' | 'resolved'

const FILTER_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
] as const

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
  const [chosenFilter, setChosenFilter] = useState<ThreadFilter | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const createThread = useCreateFileCommentThread()
  const activeThreadId = comments?.activeThreadId ?? null

  useEffect(() => {
    if (!activeThreadId) return
    listRef.current
      ?.querySelector(`[data-comment-thread-card="${CSS.escape(activeThreadId)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [activeThreadId])

  if (!comments?.isPanelOpen) return null

  const activeThread = comments.threads.find((thread) => thread.id === activeThreadId)
  const filter: ThreadFilter = chosenFilter ?? (activeThread?.resolvedAt ? 'resolved' : 'open')
  const visible = orderThreads(comments.threads, filter, layout)
  const detached = new Set(layout.detached)
  const draft = comments.draft

  const close = () => comments.setPanelOpen(false)

  return (
    <aside
      aria-label='Comments'
      className='flex h-full w-[340px] shrink-0 flex-col border-[var(--border)] border-l bg-[var(--bg)] max-md:absolute max-md:inset-0 max-md:z-[var(--z-dropdown)] max-md:w-full'
    >
      <div className='flex h-[44px] shrink-0 items-center gap-2 border-[var(--border)] border-b px-3'>
        <h2 className='flex-1 text-[var(--text-body)] text-sm'>Comments</h2>
        <ChipSwitch
          size='compact'
          aria-label='Show threads'
          options={FILTER_OPTIONS}
          value={filter}
          onChange={setChosenFilter}
        />
        <Button variant='ghost' size='icon' aria-label='Close comments' onClick={close}>
          <X />
        </Button>
      </div>
      <div ref={listRef} className='flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2'>
        {draft && (
          <div className='flex flex-col gap-3 rounded-xl border border-[var(--border)] p-3 shadow-medium'>
            <p className='line-clamp-2 border-[var(--color-amber-400)] border-l-2 pl-2 text-[var(--text-secondary)] text-caption'>
              {draft.exact}
            </p>
            <CommentComposer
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
                      setChosenFilter('open')
                      comments.selectThread(thread.id)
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
