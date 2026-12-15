import { z } from 'zod'
import {
  mountedSecretNamesSchema,
  secretMountScopeSchema,
} from '@/lib/api/contracts/secret-mount-policy'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { inboxSettingsPatchSchema } from '@/lib/mothership/inbox/settings-input'

export const inboxWorkspaceParamsSchema = z.object({
  id: z.string().min(1),
})

const inboxTaskStatusSchema = z.enum([
  'all',
  'received',
  'processing',
  'completed',
  'failed',
  'rejected',
])

const inboxConfigSchema = z.object({
  enabled: z.boolean(),
  address: z.string().nullable(),
  secretScope: secretMountScopeSchema,
  mountedSecrets: mountedSecretNamesSchema,
  entitled: z.boolean(),
  /**
   * Whether the deployment has every key Sim Mailer needs; without them no plan unlocks it.
   * Optional for rolling compatibility with servers that predate it; readers treat absent as set.
   */
  configured: z.boolean().optional(),
  taskStats: z.object({
    total: z.number(),
    completed: z.number(),
    processing: z.number(),
    failed: z.number(),
  }),
})

export type InboxConfig = z.output<typeof inboxConfigSchema>
export type InboxTaskStatus = z.output<typeof inboxTaskStatusSchema>

const updateInboxConfigBodySchema = inboxSettingsPatchSchema

const updateInboxConfigResponseSchema = z.object({
  enabled: z.boolean(),
  address: z.string().nullable(),
  providerId: z.string().nullable().optional(),
  secretScope: secretMountScopeSchema,
  mountedSecrets: mountedSecretNamesSchema,
})

const inboxSenderSchema = z.object({
  id: z.string(),
  email: z.string(),
  label: z.string().nullable(),
  createdAt: z.string(),
})

const inboxMemberSchema = z.object({
  email: z.string(),
  name: z.string().nullable(),
  isAutoAllowed: z.boolean(),
})

const inboxSendersResponseSchema = z.object({
  senders: z.array(inboxSenderSchema),
  workspaceMembers: z.array(inboxMemberSchema),
})

export type InboxSendersResponseBody = z.output<typeof inboxSendersResponseSchema>

const createInboxSenderBodySchema = z.object({
  email: z.string().email('Invalid email address'),
  label: z.string().max(100).optional(),
})

const deleteInboxSenderBodySchema = z.object({
  senderId: z.string().min(1),
})

export const inboxTasksQuerySchema = z.object({
  status: inboxTaskStatusSchema.optional(),
  cursor: z.string().optional(),
  limit: z.preprocess(
    (value) => (value === undefined || value === '' ? undefined : value),
    z.coerce
      .number()
      .optional()
      .transform((value) => (value === undefined ? undefined : Math.min(value, 50)))
  ),
})

const inboxTaskSchema = z.object({
  id: z.string(),
  fromEmail: z.string(),
  fromName: z.string().nullable(),
  subject: z.string(),
  bodyPreview: z.string().nullable(),
  status: inboxTaskStatusSchema.exclude(['all']),
  hasAttachments: z.boolean(),
  resultSummary: z.string().nullable(),
  errorMessage: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  chatId: z.string().nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
})

export type InboxTask = z.output<typeof inboxTaskSchema>

const inboxTasksResponseSchema = z.object({
  tasks: z.array(inboxTaskSchema),
  pagination: z.object({
    limit: z.number(),
    hasMore: z.boolean(),
    nextCursor: z.string().nullable(),
  }),
})

export type InboxTasksResponseBody = z.output<typeof inboxTasksResponseSchema>

export const getInboxConfigContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/inbox',
  params: inboxWorkspaceParamsSchema,
  response: {
    mode: 'json',
    schema: inboxConfigSchema,
  },
})

export const updateInboxConfigContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/workspaces/[id]/inbox',
  params: inboxWorkspaceParamsSchema,
  body: updateInboxConfigBodySchema,
  response: {
    mode: 'json',
    schema: updateInboxConfigResponseSchema,
  },
})

export const listInboxSendersContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/inbox/senders',
  params: inboxWorkspaceParamsSchema,
  response: {
    mode: 'json',
    schema: inboxSendersResponseSchema,
  },
})

export const addInboxSenderContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/inbox/senders',
  params: inboxWorkspaceParamsSchema,
  body: createInboxSenderBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      sender: inboxSenderSchema.extend({
        workspaceId: z.string().optional(),
        addedBy: z.string().optional(),
      }),
    }),
  },
})

export const removeInboxSenderContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/inbox/senders',
  params: inboxWorkspaceParamsSchema,
  body: deleteInboxSenderBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      ok: z.literal(true),
    }),
  },
})

export const listInboxTasksContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/inbox/tasks',
  params: inboxWorkspaceParamsSchema,
  query: inboxTasksQuerySchema,
  response: {
    mode: 'json',
    schema: inboxTasksResponseSchema,
  },
})
