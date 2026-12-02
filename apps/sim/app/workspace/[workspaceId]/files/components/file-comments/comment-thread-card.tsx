'use client'

import { useState } from 'react'
import {
  Avatar,
  Button,
  ChipConfirmModal,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  OverflowText,
  RowActions,
  rowActionsGroupClass,
  Tooltip,
  toast,
} from '@sim/emcn'
import { CircleCheck, MoreHorizontal, Pencil, Trash, Undo } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { formatRelativeTime } from '@sim/utils/formatting'
import type { FileComment, FileCommentThread } from '@/lib/api/contracts/workspace-file-comments'
import { CommentBody } from '@/app/workspace/[workspaceId]/files/components/file-comments/comment-body'
import { CommentComposer } from '@/app/workspace/[workspaceId]/files/components/file-comments/comment-composer'
import { useFileCommentsContext } from '@/app/workspace/[workspaceId]/files/components/file-comments/file-comments-context'
import {
  useDeleteFileComment,
  useEditFileComment,
  useReplyToFileCommentThread,
  useResolveFileCommentThread,
} from '@/hooks/queries/workspace-file-comments'

interface CommentRowProps {
  thread: FileCommentThread
  comment: FileComment
  opensThread: boolean
}

function CommentRow({ thread, comment, opensThread }: CommentRowProps) {
  const comments = useFileCommentsContext()
  const [isEditing, setIsEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const editComment = useEditFileComment()
  const deleteComment = useDeleteFileComment()
  if (!comments) return null

  const isAuthor = comment.author !== null && comment.author.id === comments.currentUserId
  const target = {
    workspaceId: comments.workspaceId,
    fileId: comments.fileId,
    threadId: thread.id,
    commentId: comment.id,
  }

  const remove = () =>
    deleteComment.mutate(target, {
      onSuccess: () => {
        setConfirmDelete(false)
        if (opensThread && comments.activeThreadId === thread.id) comments.selectThread(null)
      },
      onError: (error) => toast.error(getErrorMessage(error, 'Could not delete the comment')),
    })

  return (
    <div className={cn(rowActionsGroupClass, 'flex flex-col gap-1')}>
      <div className='flex min-w-0 items-center gap-2'>
        <Avatar
          size='sm'
          name={comment.author?.name ?? 'Deleted user'}
          src={comment.author?.image ?? undefined}
        />
        <OverflowText
          label={comment.author?.name ?? 'Deleted user'}
          className='min-w-0 text-[var(--text-body)] text-small'
        />
        <span className='shrink-0 text-[var(--text-muted)] text-caption'>
          {formatRelativeTime(comment.createdAt)}
          {comment.editedAt ? ' · edited' : ''}
        </span>
        {isAuthor && !isEditing && (
          <RowActions open={menuOpen} size='md' className='ml-auto'>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant='ghost'
                  size='icon'
                  aria-label='Comment actions'
                  className='pointer-events-auto'
                  onClick={(event) => event.stopPropagation()}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end'>
                <DropdownMenuItem onSelect={() => setIsEditing(true)}>
                  <Pencil />
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setConfirmDelete(true)}>
                  <Trash />
                  {opensThread ? 'Delete thread' : 'Delete comment'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </RowActions>
        )}
      </div>
      {isEditing ? (
        <CommentComposer
          members={comments.members}
          placeholder='Edit comment'
          submitLabel='Save'
          initialBody={comment.body}
          autoFocus
          isPending={editComment.isPending}
          onCancel={() => setIsEditing(false)}
          onSubmit={(body) =>
            editComment.mutate(
              { ...target, body },
              {
                onSuccess: () => setIsEditing(false),
                onError: (error) =>
                  toast.error(getErrorMessage(error, 'Could not save the comment')),
              }
            )
          }
        />
      ) : (
        <CommentBody body={comment.body} currentUserId={comments.currentUserId} />
      )}
      <ChipConfirmModal
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={opensThread ? 'Delete Thread' : 'Delete Comment'}
        text={
          opensThread
            ? 'This deletes the comment and every reply to it.'
            : 'This deletes the comment.'
        }
        confirm={{ label: 'Delete', onClick: remove, pending: deleteComment.isPending }}
      />
    </div>
  )
}

interface CommentThreadCardProps {
  thread: FileCommentThread
  /** Whether the passage this thread is about is no longer in the document. */
  isDetached: boolean
}

/** One discussion in the comments panel: the quoted passage, its comments, and a reply box. */
export function CommentThreadCard({ thread, isDetached }: CommentThreadCardProps) {
  const comments = useFileCommentsContext()
  const reply = useReplyToFileCommentThread()
  const resolve = useResolveFileCommentThread()
  /** Bumped after the viewer's own reply posts, to clear the box; others' replies leave it alone. */
  const [sentReplies, setSentReplies] = useState(0)
  if (!comments) return null

  const isActive = comments.activeThreadId === thread.id
  const isResolved = thread.resolvedAt !== null
  const canResolve =
    comments.canEdit || (thread.createdBy !== null && thread.createdBy === comments.currentUserId)
  const target = { workspaceId: comments.workspaceId, fileId: comments.fileId, threadId: thread.id }

  const activate = () => {
    if (isActive) return
    comments.selectThread(thread.id)
    if (!isDetached && !isResolved) comments.scrollToThread(thread.id)
  }

  const toggleResolved = () =>
    resolve.mutate(
      { ...target, resolved: !isResolved },
      {
        onSuccess: () => {
          if (!isResolved && isActive) comments.selectThread(null)
        },
        onError: (error) => toast.error(getErrorMessage(error, 'Could not update the thread')),
      }
    )

  return (
    <div
      data-comment-thread-card={thread.id}
      onClick={activate}
      className={cn(
        'flex cursor-pointer flex-col gap-3 rounded-xl border p-3 transition-colors',
        isActive
          ? 'border-[var(--border)] bg-[var(--bg)] shadow-medium'
          : 'border-transparent hover:bg-[var(--surface-hover)]'
      )}
    >
      <div className='flex items-start gap-2'>
        <button
          type='button'
          aria-pressed={isActive}
          aria-label='Show this thread'
          className={cn(
            'line-clamp-2 min-w-0 flex-1 border-l-2 pl-2 text-left text-caption',
            isDetached
              ? 'border-[var(--border)] text-[var(--text-muted)] line-through'
              : 'border-[var(--color-amber-400)] text-[var(--text-secondary)]'
          )}
        >
          {thread.anchor.exact}
        </button>
        {canResolve && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Button
                variant='ghost'
                size='icon'
                aria-label={isResolved ? 'Reopen thread' : 'Resolve thread'}
                disabled={resolve.isPending}
                onClick={(event) => {
                  event.stopPropagation()
                  toggleResolved()
                }}
              >
                {isResolved ? <Undo /> : <CircleCheck />}
              </Button>
            </Tooltip.Trigger>
            <Tooltip.Content>{isResolved ? 'Reopen' : 'Resolve'}</Tooltip.Content>
          </Tooltip.Root>
        )}
      </div>
      {isDetached && (
        <p className='text-[var(--text-muted)] text-caption'>
          The text this thread was about is no longer in the file.
        </p>
      )}
      {thread.comments.map((comment, index) => (
        <CommentRow key={comment.id} thread={thread} comment={comment} opensThread={index === 0} />
      ))}
      {isResolved && thread.resolvedBy && (
        <p className='text-[var(--text-muted)] text-caption'>
          Resolved by {thread.resolvedBy.name}
        </p>
      )}
      {isActive && !isResolved && (
        <CommentComposer
          key={sentReplies}
          members={comments.members}
          placeholder='Reply'
          submitLabel='Reply'
          isPending={reply.isPending}
          onSubmit={(body) =>
            reply.mutate(
              { ...target, body },
              {
                onSuccess: () => setSentReplies((count) => count + 1),
                onError: (error) => toast.error(getErrorMessage(error, 'Could not post the reply')),
              }
            )
          }
        />
      )}
    </div>
  )
}
