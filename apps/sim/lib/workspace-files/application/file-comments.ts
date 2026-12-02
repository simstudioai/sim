import { AuditAction, AuditResourceType } from '@sim/audit'
import type { WorkspaceFileCommentAnchor } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  type AuthorizedWorkspaceUseCaseContext,
  InsufficientWorkspacePermissionsError,
  requireCurrentHumanRole,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { notifyFileCommentsChanged } from '@/lib/realtime/notify'
import {
  type ActiveWorkspaceFileContext,
  getWorkspaceFile,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { isMarkdownFile } from '@/lib/uploads/utils/file'
import { defineAuthorizedWorkspaceFileUseCase } from '@/lib/workspace-files/application/authorized-workspace-file-use-case'
import {
  resolveActiveWorkspaceFileContext,
  type WorkspaceFileTargetInput,
} from '@/lib/workspace-files/application/file-context'
import { type FileOperation, fileOperations } from '@/lib/workspace-files/application/operations'
import {
  commentBodyToPlainText,
  FILE_COMMENT_MENTIONS_MAX,
  mentionedUserIds,
} from '@/lib/workspace-files/comments/format'
import {
  type FileCommentNotification,
  sendFileCommentNotifications,
} from '@/lib/workspace-files/comments/notifications'
import {
  deleteFileComment as deleteStoredFileComment,
  type FileCommentScope,
  type FileCommentThreadRecord,
  insertFileComment,
  insertFileCommentThread,
  listFileCommentThreads,
  readFileCommentTarget,
  readFileCommentThread,
  readFileCommentThreadOpener,
  setFileCommentThreadResolution,
  updateFileCommentBody,
} from '@/lib/workspace-files/comments/repository'

const logger = createLogger('WorkspaceFileComments')

const THREAD_NOT_FOUND = 'Comment thread not found'
const COMMENT_NOT_FOUND = 'Comment not found'

function scopeOf(context: ActiveWorkspaceFileContext): FileCommentScope {
  return { workspaceId: context.workspaceId, fileId: context.fileId }
}

async function requireThread(
  scope: FileCommentScope,
  threadId: string
): Promise<FileCommentThreadRecord> {
  const thread = await readFileCommentThread(scope, threadId)
  if (!thread) throw new OrchestrationError('not_found', THREAD_NOT_FOUND)
  return thread
}

/** Comments and people tags live in the Markdown editor, so only Markdown files take them. */
async function requireMarkdownFile(context: ActiveWorkspaceFileContext): Promise<void> {
  const file = await getWorkspaceFile(context.workspaceId, context.fileId, { throwOnError: true })
  if (!file) throw new OrchestrationError('not_found', 'File not found')
  if (!isMarkdownFile(file)) {
    throw new OrchestrationError('validation', 'Comments are available on Markdown files')
  }
}

/** The people a body names, capped so one comment cannot fan out to the whole workspace. */
function mentionsIn(body: string): string[] {
  return mentionedUserIds(body).slice(0, FILE_COMMENT_MENTIONS_MAX)
}

/**
 * The comment, when it is on the file and the caller wrote it: no role lets one person reword or
 * remove another's comment.
 */
async function requireOwnComment(
  scope: FileCommentScope,
  input: { threadId: string; commentId: string },
  userId: string
) {
  const target = await readFileCommentTarget(scope, input.threadId, input.commentId)
  if (!target) throw new OrchestrationError('not_found', COMMENT_NOT_FOUND)
  if (target.authorId !== userId) {
    throw new OrchestrationError('forbidden', 'Only the author can change this comment')
  }
  return target
}

type FileNotification = Omit<
  FileCommentNotification,
  'workspaceId' | 'workspaceOrganizationId' | 'fileId'
>

/**
 * Tells open viewers the threads changed and emails whoever the change concerns, together. Emails
 * follow a comment that already committed, so a failure there is logged rather than surfaced.
 */
async function announce(
  context: ActiveWorkspaceFileContext,
  notification?: FileNotification
): Promise<void> {
  await Promise.all([
    notifyFileCommentsChanged(context.workspaceId, context.fileId),
    notification &&
      sendFileCommentNotifications({
        ...notification,
        workspaceId: context.workspaceId,
        workspaceOrganizationId: context.workspaceOrganizationId,
        fileId: context.fileId,
      }).catch((error: unknown) => {
        logger.error('Failed to send file comment notifications', error, {
          workspaceId: context.workspaceId,
          fileId: context.fileId,
        })
      }),
  ])
}

/** What a comment use case receives once its operation has been authorized. */
type CommentUseCaseArgs<O extends FileOperation, I> = AuthorizedWorkspaceUseCaseContext<
  O,
  I,
  ActiveWorkspaceFileContext
>

export const listWorkspaceFileComments = defineAuthorizedWorkspaceFileUseCase({
  operation: fileOperations.listComments,
  resolveContext: ({ input }: { input: WorkspaceFileTargetInput }) =>
    resolveActiveWorkspaceFileContext(input),
  execute: async ({ context }) => ({ threads: await listFileCommentThreads(scopeOf(context)) }),
})

export interface FileCommentThreadResult {
  /** The file's workspace, as resolved from the file itself. */
  workspaceId: string
  thread: FileCommentThreadRecord
  /** The people this change newly mentions. */
  mentions: string[]
}

export const createWorkspaceFileCommentThread = defineAuthorizedWorkspaceFileUseCase({
  operation: fileOperations.postComment,
  resolveContext: ({ input }) => resolveActiveWorkspaceFileContext(input),
  execute: async ({
    principal,
    input,
    context,
  }: CommentUseCaseArgs<
    typeof fileOperations.postComment,
    WorkspaceFileTargetInput & { anchor: WorkspaceFileCommentAnchor; body: string }
  >): Promise<FileCommentThreadResult> => {
    await requireMarkdownFile(context)
    const scope = scopeOf(context)
    const inserted = await insertFileCommentThread({
      scope,
      anchor: input.anchor,
      authorId: principal.userId,
      body: input.body,
    })
    if (inserted.status === 'limit_reached') {
      throw new OrchestrationError('conflict', 'This file has reached its comment thread limit')
    }
    return {
      workspaceId: context.workspaceId,
      thread: await requireThread(scope, inserted.threadId),
      mentions: mentionsIn(input.body),
    }
  },
  projectAudit: ({ context, result }) => ({
    action: AuditAction.FILE_COMMENT_CREATED,
    resourceType: AuditResourceType.FILE,
    resourceId: context.fileId,
    metadata: { threadId: result.thread.id },
  }),
  afterSuccess: ({ principal, input, context, result }) =>
    announce(context, {
      actorId: principal.userId,
      recipients: { 'comment-mention': result.mentions },
      threadId: result.thread.id,
      quote: input.anchor.exact,
      commentText: commentBodyToPlainText(input.body),
    }),
})

export const replyToWorkspaceFileCommentThread = defineAuthorizedWorkspaceFileUseCase({
  operation: fileOperations.postComment,
  resolveContext: ({ input }) => resolveActiveWorkspaceFileContext(input),
  execute: async ({
    principal,
    input,
    context,
  }: CommentUseCaseArgs<
    typeof fileOperations.postComment,
    WorkspaceFileTargetInput & { threadId: string; body: string }
  >): Promise<FileCommentThreadResult> => {
    await requireMarkdownFile(context)
    const scope = scopeOf(context)
    const inserted = await insertFileComment({
      scope,
      threadId: input.threadId,
      authorId: principal.userId,
      body: input.body,
    })
    if (inserted.status === 'missing') throw new OrchestrationError('not_found', THREAD_NOT_FOUND)
    if (inserted.status === 'limit_reached') {
      throw new OrchestrationError('conflict', 'This thread has reached its comment limit')
    }
    return {
      workspaceId: context.workspaceId,
      thread: await requireThread(scope, input.threadId),
      mentions: mentionsIn(input.body),
    }
  },
  projectAudit: ({ context, result }) => ({
    action: AuditAction.FILE_COMMENT_UPDATED,
    resourceType: AuditResourceType.FILE,
    resourceId: context.fileId,
    description: 'Replied to a comment thread',
    metadata: { threadId: result.thread.id },
  }),
  afterSuccess: ({ principal, input, context, result }) =>
    announce(context, {
      actorId: principal.userId,
      recipients: {
        'comment-mention': result.mentions,
        reply: result.thread.comments.flatMap((comment) =>
          comment.author ? [comment.author.id] : []
        ),
      },
      threadId: result.thread.id,
      quote: result.thread.anchor.exact,
      commentText: commentBodyToPlainText(input.body),
    }),
})

export const editWorkspaceFileComment = defineAuthorizedWorkspaceFileUseCase({
  operation: fileOperations.changeComment,
  resolveContext: ({ input }) => resolveActiveWorkspaceFileContext(input),
  execute: async ({
    principal,
    input,
    context,
  }: CommentUseCaseArgs<
    typeof fileOperations.changeComment,
    WorkspaceFileTargetInput & { threadId: string; commentId: string; body: string }
  >): Promise<FileCommentThreadResult> => {
    const scope = scopeOf(context)
    const target = await requireOwnComment(scope, input, principal.userId)
    const updated = await updateFileCommentBody({
      scope,
      threadId: input.threadId,
      commentId: input.commentId,
      body: input.body,
    })
    if (!updated) throw new OrchestrationError('not_found', COMMENT_NOT_FOUND)
    const before = new Set(mentionsIn(target.body))
    return {
      workspaceId: context.workspaceId,
      thread: await requireThread(scope, input.threadId),
      mentions: mentionsIn(input.body).filter((id) => !before.has(id)),
    }
  },
  projectAudit: ({ context, input }) => ({
    action: AuditAction.FILE_COMMENT_UPDATED,
    resourceType: AuditResourceType.FILE,
    resourceId: context.fileId,
    description: 'Edited a comment',
    metadata: { threadId: input.threadId, commentId: input.commentId },
  }),
  afterSuccess: ({ principal, input, context, result }) =>
    announce(context, {
      actorId: principal.userId,
      recipients: { 'comment-mention': result.mentions },
      threadId: result.thread.id,
      quote: result.thread.anchor.exact,
      commentText: commentBodyToPlainText(input.body),
    }),
})

export const deleteWorkspaceFileComment = defineAuthorizedWorkspaceFileUseCase({
  operation: fileOperations.changeComment,
  resolveContext: ({ input }) => resolveActiveWorkspaceFileContext(input),
  execute: async ({
    principal,
    input,
    context,
  }: CommentUseCaseArgs<
    typeof fileOperations.changeComment,
    WorkspaceFileTargetInput & { threadId: string; commentId: string }
  >): Promise<{ thread: FileCommentThreadRecord | null }> => {
    const scope = scopeOf(context)
    const target = await requireOwnComment(scope, input, principal.userId)
    const deleted = await deleteStoredFileComment({
      scope,
      threadId: input.threadId,
      commentId: input.commentId,
      opensThread: target.opensThread,
    })
    if (!deleted) throw new OrchestrationError('not_found', COMMENT_NOT_FOUND)
    return {
      thread: target.opensThread ? null : await readFileCommentThread(scope, input.threadId),
    }
  },
  projectAudit: ({ context, input, result }) => ({
    action: AuditAction.FILE_COMMENT_DELETED,
    resourceType: AuditResourceType.FILE,
    resourceId: context.fileId,
    description: result.thread ? 'Deleted a comment' : 'Deleted a comment thread',
    metadata: { threadId: input.threadId, commentId: input.commentId },
  }),
  afterSuccess: ({ context }) => announce(context),
})

export interface ResolveFileCommentThreadInput extends WorkspaceFileTargetInput {
  threadId: string
  resolved: boolean
}

export const resolveWorkspaceFileCommentThread = defineAuthorizedWorkspaceFileUseCase({
  operation: fileOperations.resolveComment,
  resolveContext: ({ input }) => resolveActiveWorkspaceFileContext(input),
  execute: async ({
    principal,
    input,
    context,
  }: CommentUseCaseArgs<
    typeof fileOperations.resolveComment,
    ResolveFileCommentThreadInput
  >): Promise<{ workspaceId: string; thread: FileCommentThreadRecord }> => {
    const scope = scopeOf(context)
    const opener = await readFileCommentThreadOpener(scope, input.threadId)
    if (!opener) throw new OrchestrationError('not_found', THREAD_NOT_FOUND)
    if (opener.createdBy !== principal.userId) {
      await requireCurrentHumanRole(principal.userId, context, 'write').catch((error: unknown) => {
        if (!(error instanceof InsufficientWorkspacePermissionsError)) throw error
        throw new OrchestrationError(
          'forbidden',
          'Only the person who opened this thread or an editor can resolve it'
        )
      })
    }
    const updated = await setFileCommentThreadResolution({
      scope,
      threadId: input.threadId,
      resolvedBy: input.resolved ? principal.userId : null,
    })
    if (!updated) throw new OrchestrationError('not_found', THREAD_NOT_FOUND)
    return { workspaceId: context.workspaceId, thread: await requireThread(scope, input.threadId) }
  },
  projectAudit: ({ context, input }) => ({
    action: AuditAction.FILE_COMMENT_RESOLVED,
    resourceType: AuditResourceType.FILE,
    resourceId: context.fileId,
    description: input.resolved ? 'Resolved a comment thread' : 'Reopened a comment thread',
    metadata: { threadId: input.threadId },
  }),
  afterSuccess: ({ context }) => announce(context),
})

export const notifyWorkspaceFileMention = defineAuthorizedWorkspaceFileUseCase({
  operation: fileOperations.notifyMention,
  resolveContext: ({ input }) => resolveActiveWorkspaceFileContext(input),
  execute: async ({
    principal,
    input,
    context,
  }: CommentUseCaseArgs<
    typeof fileOperations.notifyMention,
    WorkspaceFileTargetInput & { userId: string; excerpt: string }
  >) => {
    await requireMarkdownFile(context)
    await sendFileCommentNotifications({
      workspaceId: context.workspaceId,
      workspaceOrganizationId: context.workspaceOrganizationId,
      fileId: context.fileId,
      actorId: principal.userId,
      recipients: { 'document-mention': [input.userId] },
      quote: input.excerpt || undefined,
    }).catch((error: unknown) => {
      logger.error('Failed to send document mention notification', error, {
        workspaceId: context.workspaceId,
        fileId: context.fileId,
      })
    })
    return { workspaceId: context.workspaceId }
  },
})
