import { db } from '@sim/db'
import {
  user,
  type WorkspaceFileCommentAnchor,
  workspaceFileComment,
  workspaceFileCommentThread,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, asc, count, eq, inArray } from 'drizzle-orm'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import {
  FILE_COMMENT_COMMENTS_PER_THREAD_MAX,
  FILE_COMMENT_THREADS_PER_FILE_MAX,
} from '@/lib/workspace-files/comments/format'

/** The file a comment operation is confined to; every query below is predicated on both ids. */
export interface FileCommentScope {
  workspaceId: string
  fileId: string
}

interface FileCommentPerson {
  id: string
  name: string
  image: string | null
}

interface FileCommentRecord {
  id: string
  /** `null` once the author's account is gone. */
  author: FileCommentPerson | null
  body: string
  createdAt: Date
  editedAt: Date | null
}

/** A thread as stored: its anchor, who opened and resolved it, and its comments oldest first. */
export interface FileCommentThreadRecord {
  id: string
  anchor: WorkspaceFileCommentAnchor
  createdBy: string | null
  resolvedAt: Date | null
  resolvedBy: FileCommentPerson | null
  createdAt: Date
  /** Oldest first; the first comment opened the thread. */
  comments: FileCommentRecord[]
}

function threadScope(scope: FileCommentScope, threadId?: string) {
  return and(
    eq(workspaceFileCommentThread.workspaceId, scope.workspaceId),
    eq(workspaceFileCommentThread.fileId, scope.fileId),
    ...(threadId ? [eq(workspaceFileCommentThread.id, threadId)] : [])
  )
}

async function readPeople(ids: Iterable<string>): Promise<Map<string, FileCommentPerson>> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return new Map()
  const rows = await db
    .select({ id: user.id, name: user.name, image: user.image })
    .from(user)
    .where(inArray(user.id, unique))
  return new Map(rows.map((row) => [row.id, { ...row, image: row.image ?? null }]))
}

async function readThreads(
  scope: FileCommentScope,
  threadId?: string
): Promise<FileCommentThreadRecord[]> {
  const threads = await db
    .select({
      id: workspaceFileCommentThread.id,
      anchor: workspaceFileCommentThread.anchor,
      createdBy: workspaceFileCommentThread.createdBy,
      resolvedAt: workspaceFileCommentThread.resolvedAt,
      resolvedBy: workspaceFileCommentThread.resolvedBy,
      createdAt: workspaceFileCommentThread.createdAt,
    })
    .from(workspaceFileCommentThread)
    .where(threadScope(scope, threadId))
    .orderBy(asc(workspaceFileCommentThread.createdAt), asc(workspaceFileCommentThread.id))
    .limit(FILE_COMMENT_THREADS_PER_FILE_MAX)
  if (threads.length === 0) return []

  const comments = await db
    .select({
      id: workspaceFileComment.id,
      threadId: workspaceFileComment.threadId,
      authorId: workspaceFileComment.authorId,
      body: workspaceFileComment.body,
      createdAt: workspaceFileComment.createdAt,
      editedAt: workspaceFileComment.editedAt,
    })
    .from(workspaceFileComment)
    .where(
      and(
        eq(workspaceFileComment.workspaceId, scope.workspaceId),
        inArray(
          workspaceFileComment.threadId,
          threads.map((thread) => thread.id)
        )
      )
    )
    .orderBy(asc(workspaceFileComment.createdAt), asc(workspaceFileComment.id))

  const people = await readPeople(
    [
      ...comments.map((comment) => comment.authorId),
      ...threads.map((thread) => thread.resolvedBy),
    ].filter((id): id is string => id !== null)
  )
  const byThread = new Map<string, FileCommentRecord[]>()
  for (const comment of comments) {
    const list = byThread.get(comment.threadId) ?? []
    list.push({
      id: comment.id,
      author: comment.authorId ? (people.get(comment.authorId) ?? null) : null,
      body: comment.body,
      createdAt: comment.createdAt,
      editedAt: comment.editedAt,
    })
    byThread.set(comment.threadId, list)
  }

  return threads
    .map((thread) => ({
      ...thread,
      resolvedBy: thread.resolvedBy ? (people.get(thread.resolvedBy) ?? null) : null,
      comments: byThread.get(thread.id) ?? [],
    }))
    .filter((thread) => thread.comments.length > 0)
}

/** Every thread on the file, oldest first, with its comments and the people who wrote them. */
export function listFileCommentThreads(
  scope: FileCommentScope
): Promise<FileCommentThreadRecord[]> {
  return readThreads(scope)
}

/** One thread on the file, or `null` when it is not there. */
export async function readFileCommentThread(
  scope: FileCommentScope,
  threadId: string
): Promise<FileCommentThreadRecord | null> {
  const [thread] = await readThreads(scope, threadId)
  return thread ?? null
}

type InsertFileCommentThreadResult =
  | { status: 'inserted'; threadId: string }
  | { status: 'limit_reached' }

/**
 * Opens a thread on the file with its first comment. Openers on one file take a lock for the count,
 * so concurrent creates can never pass the cap together and push a thread out of the listing.
 */
export async function insertFileCommentThread(input: {
  scope: FileCommentScope
  anchor: WorkspaceFileCommentAnchor
  authorId: string
  body: string
}): Promise<InsertFileCommentThreadResult> {
  return db.transaction(async (tx) => {
    await acquireAdvisoryXactLock(tx, 'file_comment_threads', `file-comments:${input.scope.fileId}`)
    const [existing] = await tx
      .select({ total: count() })
      .from(workspaceFileCommentThread)
      .where(threadScope(input.scope))
    if ((existing?.total ?? 0) >= FILE_COMMENT_THREADS_PER_FILE_MAX) {
      return { status: 'limit_reached' as const }
    }

    const threadId = generateId()
    await tx.insert(workspaceFileCommentThread).values({
      id: threadId,
      workspaceId: input.scope.workspaceId,
      fileId: input.scope.fileId,
      anchor: input.anchor,
      createdBy: input.authorId,
    })
    await tx.insert(workspaceFileComment).values({
      id: generateId(),
      threadId,
      workspaceId: input.scope.workspaceId,
      authorId: input.authorId,
      body: input.body,
    })
    return { status: 'inserted' as const, threadId }
  })
}

type InsertFileCommentResult =
  | { status: 'inserted'; commentId: string }
  | { status: 'missing' }
  | { status: 'limit_reached' }

/** Adds a reply to a thread on the file. The thread row is locked so its cap holds exactly. */
export async function insertFileComment(input: {
  scope: FileCommentScope
  threadId: string
  authorId: string
  body: string
}): Promise<InsertFileCommentResult> {
  return db.transaction(async (tx) => {
    const [thread] = await tx
      .select({ id: workspaceFileCommentThread.id })
      .from(workspaceFileCommentThread)
      .where(threadScope(input.scope, input.threadId))
      .for('update')
    if (!thread) return { status: 'missing' as const }

    const [existing] = await tx
      .select({ total: count() })
      .from(workspaceFileComment)
      .where(eq(workspaceFileComment.threadId, input.threadId))
    if ((existing?.total ?? 0) >= FILE_COMMENT_COMMENTS_PER_THREAD_MAX) {
      return { status: 'limit_reached' as const }
    }

    const commentId = generateId()
    await tx.insert(workspaceFileComment).values({
      id: commentId,
      threadId: input.threadId,
      workspaceId: input.scope.workspaceId,
      authorId: input.authorId,
      body: input.body,
    })
    await tx
      .update(workspaceFileCommentThread)
      .set({ updatedAt: new Date() })
      .where(eq(workspaceFileCommentThread.id, input.threadId))
    return { status: 'inserted' as const, commentId }
  })
}

interface FileCommentTarget {
  authorId: string | null
  body: string
  /** Whether this comment opened its thread; removing it removes the whole thread. */
  opensThread: boolean
}

/** The comment's author, text, and place in its thread, or `null` when it is not on the file. */
export async function readFileCommentTarget(
  scope: FileCommentScope,
  threadId: string,
  commentId: string
): Promise<FileCommentTarget | null> {
  const [comment] = await db
    .select({ authorId: workspaceFileComment.authorId, body: workspaceFileComment.body })
    .from(workspaceFileComment)
    .innerJoin(
      workspaceFileCommentThread,
      eq(workspaceFileCommentThread.id, workspaceFileComment.threadId)
    )
    .where(and(eq(workspaceFileComment.id, commentId), threadScope(scope, threadId)))
  if (!comment) return null
  const [opener] = await db
    .select({ id: workspaceFileComment.id })
    .from(workspaceFileComment)
    .where(eq(workspaceFileComment.threadId, threadId))
    .orderBy(asc(workspaceFileComment.createdAt), asc(workspaceFileComment.id))
    .limit(1)
  return { ...comment, opensThread: opener?.id === commentId }
}

/** Who opened a thread on the file, or `undefined` when the thread is not there. */
export async function readFileCommentThreadOpener(
  scope: FileCommentScope,
  threadId: string
): Promise<{ createdBy: string | null } | undefined> {
  const [thread] = await db
    .select({ createdBy: workspaceFileCommentThread.createdBy })
    .from(workspaceFileCommentThread)
    .where(threadScope(scope, threadId))
  return thread
}

/** The comment, provided its thread is on the file. */
function commentInScope(scope: FileCommentScope, threadId: string, commentId: string) {
  return and(
    eq(workspaceFileComment.id, commentId),
    eq(workspaceFileComment.threadId, threadId),
    inArray(
      workspaceFileComment.threadId,
      db
        .select({ id: workspaceFileCommentThread.id })
        .from(workspaceFileCommentThread)
        .where(threadScope(scope, threadId))
    )
  )
}

/** Replaces a comment's text; `false` when the comment is no longer on the file. */
export async function updateFileCommentBody(input: {
  scope: FileCommentScope
  threadId: string
  commentId: string
  body: string
}): Promise<boolean> {
  const updated = await db
    .update(workspaceFileComment)
    .set({ body: input.body, editedAt: new Date() })
    .where(commentInScope(input.scope, input.threadId, input.commentId))
    .returning({ id: workspaceFileComment.id })
  return updated.length > 0
}

/** Removes one reply, or the whole thread when `opensThread`; `false` when it was already gone. */
export async function deleteFileComment(input: {
  scope: FileCommentScope
  threadId: string
  commentId: string
  opensThread: boolean
}): Promise<boolean> {
  const deleted = input.opensThread
    ? await db
        .delete(workspaceFileCommentThread)
        .where(threadScope(input.scope, input.threadId))
        .returning({ id: workspaceFileCommentThread.id })
    : await db
        .delete(workspaceFileComment)
        .where(commentInScope(input.scope, input.threadId, input.commentId))
        .returning({ id: workspaceFileComment.id })
  return deleted.length > 0
}

/** Marks a thread resolved by `resolvedBy`, or reopens it with `null`; `false` when it is gone. */
export async function setFileCommentThreadResolution(input: {
  scope: FileCommentScope
  threadId: string
  resolvedBy: string | null
}): Promise<boolean> {
  const now = new Date()
  const updated = await db
    .update(workspaceFileCommentThread)
    .set({
      resolvedAt: input.resolvedBy ? now : null,
      resolvedBy: input.resolvedBy,
      updatedAt: now,
    })
    .where(threadScope(input.scope, input.threadId))
    .returning({ id: workspaceFileCommentThread.id })
  return updated.length > 0
}
