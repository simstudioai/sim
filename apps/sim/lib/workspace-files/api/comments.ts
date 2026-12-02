import type { FileCommentThread } from '@/lib/api/contracts/workspace-file-comments'
import { internalRateLimits } from '@/lib/api/server/routes'
import type { FileCommentThreadRecord } from '@/lib/workspace-files/comments/repository'

/** The wire form of a comment thread: dates as ISO strings, everything else as stored. */
export function toFileCommentThread(thread: FileCommentThreadRecord): FileCommentThread {
  return {
    id: thread.id,
    anchor: thread.anchor,
    createdBy: thread.createdBy,
    resolvedAt: thread.resolvedAt?.toISOString() ?? null,
    resolvedBy: thread.resolvedBy,
    createdAt: thread.createdAt.toISOString(),
    comments: thread.comments.map((comment) => ({
      id: comment.id,
      author: comment.author,
      body: comment.body,
      createdAt: comment.createdAt.toISOString(),
      editedAt: comment.editedAt?.toISOString() ?? null,
    })),
  }
}

/**
 * Comment writes can email the people they mention, so they draw from a bucket sized for a person
 * in a busy review rather than the default; reads use the default per-user bucket.
 */
export const fileCommentRateLimits = {
  read: internalRateLimits.user({ bucketName: 'workspace-files.comments.read' }),
  write: internalRateLimits.user({
    bucketName: 'workspace-files.comments.write',
    config: { maxTokens: 60, refillRate: 30, refillIntervalMs: 60_000 },
  }),
  mention: internalRateLimits.user({
    bucketName: 'workspace-files.mentions',
    config: { maxTokens: 30, refillRate: 15, refillIntervalMs: 60_000 },
  }),
} as const
