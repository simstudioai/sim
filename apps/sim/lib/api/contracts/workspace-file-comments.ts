import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { workspaceFileParamsSchema } from '@/lib/api/contracts/workspace-files'
import {
  FILE_COMMENT_ANCHOR_CONTEXT_CHARS,
  FILE_COMMENT_BODY_MAX_CHARS,
  FILE_COMMENT_QUOTE_MAX_CHARS,
} from '@/lib/workspace-files/comments/format'

const threadParamsSchema = workspaceFileParamsSchema.extend({
  threadId: z.string().min(1, 'Thread ID is required'),
})
const commentParamsSchema = threadParamsSchema.extend({
  commentId: z.string().min(1, 'Comment ID is required'),
})

const commentBodySchema = z
  .string()
  .trim()
  .min(1, 'Write a comment first')
  .max(FILE_COMMENT_BODY_MAX_CHARS, `Keep comments under ${FILE_COMMENT_BODY_MAX_CHARS} characters`)

const fileCommentAnchorSchema = z.object({
  exact: z
    .string()
    .max(FILE_COMMENT_QUOTE_MAX_CHARS, 'Select less text to comment on')
    .refine((value) => value.trim().length > 0, 'Select the text to comment on'),
  prefix: z.string().max(FILE_COMMENT_ANCHOR_CONTEXT_CHARS),
  suffix: z.string().max(FILE_COMMENT_ANCHOR_CONTEXT_CHARS),
})

const personSchema = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string().nullable(),
})

const fileCommentSchema = z.object({
  id: z.string(),
  author: personSchema.nullable(),
  body: z.string(),
  createdAt: z.string().datetime(),
  editedAt: z.string().datetime().nullable(),
})

const fileCommentThreadSchema = z.object({
  id: z.string(),
  anchor: fileCommentAnchorSchema,
  createdBy: z.string().nullable(),
  resolvedAt: z.string().datetime().nullable(),
  resolvedBy: personSchema.nullable(),
  createdAt: z.string().datetime(),
  comments: z.array(fileCommentSchema),
})

/** Where a thread sits: the quoted passage and the text just before and after it. */
export type FileCommentAnchor = z.output<typeof fileCommentAnchorSchema>
/** One comment in a thread, with its author (`null` once the author's account is deleted). */
export type FileComment = z.output<typeof fileCommentSchema>
/** A thread on a file: its anchor, resolution state and comments, oldest first. */
export type FileCommentThread = z.output<typeof fileCommentThreadSchema>

const threadResponseSchema = z.object({ thread: fileCommentThreadSchema })

export const listWorkspaceFileCommentsContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/files/[fileId]/comments',
  params: workspaceFileParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ threads: z.array(fileCommentThreadSchema) }),
  },
})

export const createWorkspaceFileCommentThreadContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/files/[fileId]/comments',
  params: workspaceFileParamsSchema,
  body: z.object({ anchor: fileCommentAnchorSchema, body: commentBodySchema }),
  response: { mode: 'json', schema: threadResponseSchema },
})

export const resolveWorkspaceFileCommentThreadContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/workspaces/[id]/files/[fileId]/comments/[threadId]',
  params: threadParamsSchema,
  body: z.object({ resolved: z.boolean() }),
  response: { mode: 'json', schema: threadResponseSchema },
})

export const replyToWorkspaceFileCommentThreadContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/files/[fileId]/comments/[threadId]/messages',
  params: threadParamsSchema,
  body: z.object({ body: commentBodySchema }),
  response: { mode: 'json', schema: threadResponseSchema },
})

export const editWorkspaceFileCommentContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/workspaces/[id]/files/[fileId]/comments/[threadId]/messages/[commentId]',
  params: commentParamsSchema,
  body: z.object({ body: commentBodySchema }),
  response: { mode: 'json', schema: threadResponseSchema },
})

export const deleteWorkspaceFileCommentContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/files/[fileId]/comments/[threadId]/messages/[commentId]',
  params: commentParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ thread: fileCommentThreadSchema.nullable() }),
  },
})

export const notifyWorkspaceFileMentionContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/files/[fileId]/mentions',
  params: workspaceFileParamsSchema,
  body: z.object({
    userId: z.string().min(1, 'Choose who to mention'),
    excerpt: z.string().max(300),
  }),
  response: { mode: 'json', schema: z.object({ notified: z.boolean() }) },
})
