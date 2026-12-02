'use client'

import { useRef, useState } from 'react'
import {
  Button,
  badgeVariants,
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
import { UserAvatar } from '@/app/workspace/[workspaceId]/components/user-avatar/user-avatar'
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
    <div className={cn(rowActionsGroupClass, 'flex flex-col gap-0.5')}>
      <div className='flex h-6 min-w-0 items-center gap-2'>
        <UserAvatar
          size='sm'
          userId={comment.author?.id ?? comment.id}
          name={comment.author?.name ?? 'Deleted user'}
          image={comment.author?.image}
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
      <div className='pl-8'>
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
      </div>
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

/**
 * One discussion in the comments panel. At rest it shows its passage on one line, who opened it
 * and what they said; selected, it shows every reply, the reply box and its Resolve control (which
 * also appears on hover, and always on touch screens, where there is no hover).
 */
export function CommentThreadCard({ thread, isDetached }: CommentThreadCardProps) {
  const comments = useFileCommentsContext()
  const reply = useReplyToFileCommentThread()
  const resolve = useResolveFileCommentThread()
  /** Bumped after the viewer's own reply posts, to clear the box; others' replies leave it alone. */
  const [sentReplies, setSentReplies] = useState(0)
  /** The unsent reply, kept here because the reply box closes whenever another thread is selected. */
  const replyDraftRef = useRef('')
  if (!comments) return null

  const isActive = comments.activeThreadId === thread.id
  const isResolved = thread.resolvedAt !== null
  const canResolve =
    comments.canEdit || (thread.createdBy !== null && thread.createdBy === comments.currentUserId)
  const target = { workspaceId: comments.workspaceId, fileId: comments.fileId, threadId: thread.id }
  const shown = isActive ? thread.comments : thread.comments.slice(0, 1)
  const hiddenReplies = thread.comments.length - shown.length

  const activate = () => {
    if (isActive) return
    comments.selectThread(thread.id)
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
        'group/thread relative flex cursor-pointer flex-col gap-2 rounded-lg p-2.5 transition-colors',
        isActive ? 'bg-[var(--surface-4)]' : 'hover-hover:bg-[var(--surface-1)]'
      )}
    >
      {canResolve && (
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <Button
              variant='ghost'
              size='icon'
              aria-label={isResolved ? 'Reopen thread' : 'Resolve thread'}
              disabled={resolve.isPending}
              className={cn(
                'absolute top-2 right-2 size-6',
                !isActive &&
                  'opacity-0 focus-visible:opacity-100 group-hover/thread:opacity-100 [@media(hover:none)]:opacity-100'
              )}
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
      <button
        type='button'
        aria-pressed={isActive}
        aria-label='Show this thread'
        className='flex min-w-0 pr-8 text-left'
      >
        {isDetached ? (
          <span className={badgeVariants({ variant: 'gray-secondary', size: 'sm' })}>
            Text removed
          </span>
        ) : (
          <OverflowText
            label={thread.anchor.exact}
            focusTarget='nearest-interactive'
            className='min-w-0 text-[var(--text-muted)] text-caption'
          />
        )}
      </button>
      {shown.map((comment, index) => (
        <CommentRow key={comment.id} thread={thread} comment={comment} opensThread={index === 0} />
      ))}
      {hiddenReplies > 0 && (
        <span className='pl-8 text-[var(--text-secondary)] text-caption'>
          {hiddenReplies} more {hiddenReplies === 1 ? 'reply' : 'replies'}
        </span>
      )}
      {isResolved && thread.resolvedBy && (
        <p className='pl-8 text-[var(--text-muted)] text-caption'>
          Resolved by {thread.resolvedBy.name}
        </p>
      )}
      {isActive && !isResolved && (
        <div className='pl-8'>
          <CommentComposer
            key={sentReplies}
            members={comments.members}
            placeholder='Reply'
            submitLabel='Reply'
            initialBody={replyDraftRef.current}
            onDraftChange={(body) => {
              replyDraftRef.current = body
            }}
            isPending={reply.isPending}
            onSubmit={(body) =>
              reply.mutate(
                { ...target, body },
                {
                  onSuccess: () => {
                    replyDraftRef.current = ''
                    setSentReplies((count) => count + 1)
                  },
                  onError: (error) =>
                    toast.error(getErrorMessage(error, 'Could not post the reply')),
                }
              )
            }
          />
        </div>
      )}
    </div>
  )
}
