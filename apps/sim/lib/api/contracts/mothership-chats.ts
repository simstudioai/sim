import { z } from 'zod'
import { persistedContentBlockSchema } from '@/lib/api/contracts/copilot-messages'
import {
  mothershipResourceRemovalSchema,
  mothershipResourceSchema,
} from '@/lib/api/contracts/mothership-resources'
import { organizationIdSchema, requiredFieldSchema } from '@/lib/api/contracts/primitives'
import { scheduleContextSchema } from '@/lib/api/contracts/schedules'
import {
  mountedSecretNamesSchema,
  secretMountScopeSchema,
} from '@/lib/api/contracts/secret-mount-policy'
import { defineRouteContract } from '@/lib/api/contracts/types'
import type { RESOLVED_SECRET_PROVENANCE_FIELD } from '@/lib/execution/private-tool-metadata'
import {
  MAX_CHAT_CONTEXT_LABEL_LENGTH,
  MAX_CHAT_CONTEXTS,
  MAX_CHAT_MESSAGE_LENGTH,
} from '@/lib/mothership/chat/context-limits'
import { ChatPayloadSchema } from '@/lib/mothership/generated/protocol'
import type { AgentStreamEvent, TextDeltaClassification } from '@/providers/stream-events'

const dateStringSchema = z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
  message: 'Expected a valid date string',
})

const mothershipChatScopeSchema = z.enum(['active', 'archived'])
export type MothershipChatScope = z.output<typeof mothershipChatScopeSchema>

const mothershipChatOwnerSchema = z.union([
  z.object({ workspaceId: z.string().min(1), organizationId: z.never().optional() }),
  z.object({ organizationId: z.string().min(1), workspaceId: z.never().optional() }),
])

const listMothershipChatsQuerySchema = mothershipChatOwnerSchema.and(
  z.object({
    scope: mothershipChatScopeSchema.default('active'),
  })
)

const mothershipChatParamsSchema = z.object({
  chatId: z.string().min(1),
})

/** The effort the user picked for a chat; null while the chat follows the default. */
const mothershipChatEffortChoiceSchema = ChatPayloadSchema.shape.effort.unwrap().nullable()

const setMothershipChatEffortBodySchema = z.object({
  effort: ChatPayloadSchema.shape.effort.unwrap(),
})
export type SetMothershipChatEffortBody = z.input<typeof setMothershipChatEffortBodySchema>

const updateMothershipChatBodySchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    isUnread: z.boolean().optional(),
    pinned: z.boolean().optional(),
  })
  .refine(
    (data) => data.title !== undefined || data.isUnread !== undefined || data.pinned !== undefined,
    {
      message: 'At least one field must be provided',
    }
  )

const createMothershipChatBodySchema = mothershipChatOwnerSchema.and(
  z.object({ mode: z.enum(['agent', 'assistant', 'plan']).optional() })
)

const markMothershipChatReadBodySchema = z.object({
  chatId: z.string().min(1),
})

export const markMothershipChatReadContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/chats/read',
  body: markMothershipChatReadBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

const mothershipExecuteMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().max(MAX_CHAT_MESSAGE_LENGTH),
})

const mothershipContextInputSchema = scheduleContextSchema.extend({
  label: z.string().max(MAX_CHAT_CONTEXT_LABEL_LENGTH),
})

const mothershipExecuteFileAttachmentSchema = z
  .object({
    type: z.enum(['text', 'image', 'document', 'audio', 'video']),
    source: z
      .object({
        type: z.literal('base64'),
        media_type: z.string().min(1),
        data: z.string().min(1),
      })
      .optional(),
    filename: z.string().optional(),
  })
  .passthrough()

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ])
)
const mothershipExecuteMcpInputSchema = z.record(z.string(), jsonValueSchema)

const mothershipExecuteMcpToolSchema = z
  .object({
    type: z.literal('mcp'),
    usageControl: z.enum(['auto', 'force', 'none']).optional(),
    title: z.string().optional(),
    schema: mothershipExecuteMcpInputSchema.optional(),
    params: z
      .object({
        serverId: z.string().min(1),
        toolName: z.string().min(1),
        serverName: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough()

const mothershipExecuteBodySchema = z.object({
  useConversationHistory: z.boolean().optional(),
  effort: ChatPayloadSchema.shape.effort,
  modelSelection: ChatPayloadSchema.shape.modelSelection,
  messages: z.array(mothershipExecuteMessageSchema).min(1, 'At least one message is required'),
  responseFormat: z.any().optional(),
  workspaceId: z.string().min(1, 'workspaceId is required'),
  userId: z.string().min(1, 'userId is required'),
  chatId: z.string().optional(),
  messageId: z.string().optional(),
  requestId: z.string().optional(),
  fileAttachments: z.array(mothershipExecuteFileAttachmentSchema).optional(),
  /**
   * `@`-mentioned resources / `/`-invoked skills to resolve into the agent run,
   * mirroring the interactive chat path. Headless executions use this to pass
   * captured contexts into the run without a live client.
   */
  contexts: z.array(mothershipContextInputSchema).max(MAX_CHAT_CONTEXTS).optional(),
  mcpTools: z.array(mothershipExecuteMcpToolSchema).optional(),
  workflowId: z.string().optional(),
  executionId: z.string().optional(),
  secretScope: secretMountScopeSchema.optional(),
  mountedSecrets: mountedSecretNamesSchema.optional(),
  userMetadata: z
    .object({
      name: z.string().optional(),
      timezone: z.string().optional(),
    })
    .optional(),
})

export const mothershipEventsQuerySchema = mothershipChatOwnerSchema

export const mothershipChatPostEnvelopeSchema = z
  .object({
    message: z.string().max(MAX_CHAT_MESSAGE_LENGTH).optional(),
    contexts: z.array(mothershipContextInputSchema).max(MAX_CHAT_CONTEXTS).optional(),
    chatId: z.string().optional(),
    workflowId: z.string().optional(),
    workspaceId: z.string().optional(),
    organizationId: z.string().optional(),
  })
  .passthrough()

export const adminMothershipQuerySchema = z
  .object({
    env: z.preprocess(
      (value) => (value === '' || value === undefined ? 'dev' : value),
      z.string().min(1).default('dev')
    ),
    endpoint: z.string().min(1, 'endpoint query param required'),
  })
  .passthrough()

const mothershipChatResourcesResponseSchema = z.object({
  success: z.literal(true),
  resources: z.array(mothershipResourceSchema),
})

export const addMothershipChatResourceBodySchema = z
  .object({
    chatId: requiredFieldSchema('chatId cannot be empty'),
    resource: mothershipResourceSchema,
    clearViewId: z.literal(true).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.clearViewId !== true) return
    if (body.resource.type !== 'table') {
      ctx.addIssue({
        code: 'custom',
        path: ['clearViewId'],
        message: 'clearViewId is only valid for table resources',
      })
    }
    if (body.resource.viewId !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['resource', 'viewId'],
        message: 'viewId must be omitted when clearViewId is true',
      })
    }
  })

const reorderMothershipChatResourcesBodySchema = z.object({
  chatId: z.string().min(1),
  resources: z.array(mothershipResourceSchema),
})

const removeMothershipChatResourceBodySchema = mothershipResourceRemovalSchema.safeExtend({
  chatId: z.string().min(1),
})

export const addMothershipChatResourceContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/chat/resources',
  body: addMothershipChatResourceBodySchema,
  response: {
    mode: 'json',
    schema: mothershipChatResourcesResponseSchema,
  },
})

export const reorderMothershipChatResourcesContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/mothership/chat/resources',
  body: reorderMothershipChatResourcesBodySchema,
  response: {
    mode: 'json',
    schema: mothershipChatResourcesResponseSchema,
  },
})

export const removeMothershipChatResourceContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/mothership/chat/resources',
  body: removeMothershipChatResourceBodySchema,
  response: {
    mode: 'json',
    schema: mothershipChatResourcesResponseSchema,
  },
})

const mothershipChatStreamQuerySchema = z.object({
  streamId: z.string().optional().default(''),
  after: z.string().optional().default(''),
  batch: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  /** `log` once the reader was re-synced from the worker log: its cursor is a log position. */
  source: z.enum(['ring', 'log']).optional(),
})

/** Re-attaches to a chat run's event stream from a cursor, or returns one batch of it. */
export const mothershipChatStreamContract = defineRouteContract({
  method: 'GET',
  path: '/api/mothership/chat/stream',
  query: mothershipChatStreamQuerySchema,
  response: { mode: 'stream' },
})

export const mothershipChatStopBodySchema = z.object({
  chatId: z.string(),
  streamId: z.string(),
  /**
   * Partial assistant content to persist. Optional: the worker backend persists partials
   * itself, so a Stop with nothing client-buffered is valid — requiring this made bare
   * stops 400 and left the turn running detached.
   */
  content: z.string().default(''),
  contentBlocks: z.array(persistedContentBlockSchema).optional(),
  requestId: z.string().optional(),
})
export type MothershipChatStopBody = z.input<typeof mothershipChatStopBodySchema>

export const mothershipChatStopContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/chat/stop',
  body: mothershipChatStopBodySchema,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})

const mothershipChatAbortBodySchema = z
  .object({
    streamId: z.string().min(1, 'streamId is required'),
    chatId: z.string().optional(),
    workspaceId: z.string().min(1).optional(),
    organizationId: z.string().min(1).optional(),
  })
  .refine((body) => !(body.workspaceId && body.organizationId), {
    message: 'Choose either workspaceId or organizationId, not both',
    path: ['organizationId'],
  })
export type MothershipChatAbortBody = z.input<typeof mothershipChatAbortBodySchema>

export const mothershipChatAbortContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/chat/abort',
  headers: z.object({ traceparent: z.string().max(512).optional() }),
  body: mothershipChatAbortBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      aborted: z.boolean(),
      /** Execution ended, or admission was durably cancelled before execution could start. */
      settled: z.boolean(),
      forceReleased: z.boolean().optional(),
    }),
  },
})

const mothershipChatSchema = z.object({
  mode: z.enum(['agent', 'assistant', 'plan']),
  id: z.string(),
  title: z.string().nullable(),
  updatedAt: dateStringSchema,
  activeStreamId: z.string().nullable(),
  lastSeenAt: dateStringSchema.nullable(),
  pinned: z.boolean(),
  deletedAt: dateStringSchema.nullable(),
})

/** Maximum search length in characters. */
export const CHAT_SEARCH_QUERY_MAX_LENGTH = 200

const chatSearchMatchSchema = z.object({
  id: z.string(),
  mode: z.enum(['agent', 'assistant', 'plan']),
  title: z.string().nullable(),
  updatedAt: dateStringSchema,
  /**
   * Text around the first match in the chat's messages, as plain text. Absent when only the title
   * matched. `highlights` are `[start, end)` offsets of the matched words in `text`.
   */
  snippet: z
    .object({
      text: z.string(),
      highlights: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])),
    })
    .optional(),
})
export type ChatSearchMatch = z.output<typeof chatSearchMatchSchema>

export const searchOrganizationChatsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/chats/search',
  params: z.object({ id: organizationIdSchema }),
  query: z.object({
    q: z
      .string()
      .trim()
      .min(1, 'Search query is required')
      .max(
        CHAT_SEARCH_QUERY_MAX_LENGTH,
        `Search query is at most ${CHAT_SEARCH_QUERY_MAX_LENGTH} characters`
      ),
    cursor: z.string().min(1).max(512).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      topMatches: z.array(chatSearchMatchSchema).optional(),
      chats: z.array(chatSearchMatchSchema),
      /** Continues the search past this page; null on the last page. */
      nextCursor: z.string().nullable(),
    }),
  },
})

export const listMothershipChatsContract = defineRouteContract({
  method: 'GET',
  path: '/api/mothership/chats',
  query: listMothershipChatsQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      data: z.array(mothershipChatSchema),
    }),
  },
})

export const updateMothershipChatContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/mothership/chats/[chatId]',
  params: mothershipChatParamsSchema,
  body: updateMothershipChatBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const setMothershipChatEffortContract = defineRouteContract({
  method: 'PUT',
  path: '/api/mothership/chats/[chatId]/effort',
  params: mothershipChatParamsSchema,
  body: setMothershipChatEffortBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const deleteMothershipChatContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/mothership/chats/[chatId]',
  params: mothershipChatParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const restoreMothershipChatContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/chats/[chatId]/restore',
  params: mothershipChatParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

const forkMothershipChatBodySchema = z.object({
  upToMessageId: z.string().min(1, 'upToMessageId is required'),
})

export const forkMothershipChatContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/chats/[chatId]/fork',
  params: mothershipChatParamsSchema,
  body: forkMothershipChatBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      id: z.string(),
      /**
       * Present (and > 0) when some file blobs could not be byte-copied: the
       * new chat exists and its transcript references those copies, but their
       * bytes are missing (blob copies are best-effort, post-transaction).
       * Callers should surface a warning.
       */
      failedFileCopies: z.number().optional(),
    }),
  },
})

const createMothershipChatResponseSchema = z.object({
  success: z.literal(true),
  id: z.string(),
})

const mothershipExecuteResponseSchema = z
  .object({
    content: z.string().optional(),
    model: z.literal('mothership'),
    conversationId: z.string(),
    tokens: z
      .object({
        prompt: z.number().optional(),
        completion: z.number().optional(),
        total: z.number().optional(),
      })
      .passthrough(),
    cost: z.unknown().optional(),
    toolCalls: z.array(z.unknown()).optional(),
  })
  .passthrough()

const mothershipChatStreamSnapshotSchema = z
  .object({
    events: z.array(z.unknown()),
    previewSessions: z.array(z.unknown()),
    status: z.string(),
  })
  .passthrough()

export const getMothershipChatResponseSchema = z.object({
  success: z.literal(true),
  chat: z
    .object({
      id: z.string(),
      title: z.string().nullable(),
      mode: z.enum(['agent', 'assistant', 'plan']),
      messages: z.array(z.unknown()),
      activeStreamId: z.string().nullable(),
      resources: z.array(z.unknown()),
      /** Optional so a client still loads chats from a server that predates the field. */
      effort: mothershipChatEffortChoiceSchema.optional(),
      createdAt: z.union([z.string(), z.date()]).nullable().optional(),
      updatedAt: z.union([z.string(), z.date()]).nullable().optional(),
      streamSnapshot: mothershipChatStreamSnapshotSchema.optional(),
      /** Where the messages before this window end; null or absent when the window starts the chat. */
      olderCursor: z.string().nullable().optional(),
      /** This window's first message, for a reload that extends it with newer messages. */
      windowStartCursor: z.string().nullable().optional(),
    })
    .passthrough(),
})

export const createMothershipChatContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/chats',
  body: createMothershipChatBodySchema,
  response: {
    mode: 'json',
    schema: createMothershipChatResponseSchema,
  },
})

const mothershipExecuteHeadersSchema = z.object({
  'x-sim-mcp-delegation': z
    .string()
    .min(1, 'Signed MCP workflow provenance is required')
    .max(16384),
})

export const mothershipExecuteContract = defineRouteContract({
  method: 'POST',
  path: '/api/mothership/execute',
  headers: mothershipExecuteHeadersSchema,
  body: mothershipExecuteBodySchema,
  response: {
    mode: 'json',
    schema: mothershipExecuteResponseSchema,
  },
})

const transcriptCursorSchema = z.string().min(1).max(512)

/**
 * Which messages a chat read returns: `window=latest` for the newest messages, `from` for every
 * message at or after a cursor; neither returns the whole transcript.
 */
const getMothershipChatQuerySchema = z.object({
  window: z.literal('latest').optional(),
  from: transcriptCursorSchema.optional(),
})

export const getMothershipChatContract = defineRouteContract({
  method: 'GET',
  path: '/api/mothership/chats/[chatId]',
  params: mothershipChatParamsSchema,
  query: getMothershipChatQuerySchema,
  response: {
    mode: 'json',
    schema: getMothershipChatResponseSchema,
  },
})

/** A page of the messages before `before` in a chat, oldest first. */
export const listMothershipChatOlderMessagesContract = defineRouteContract({
  method: 'GET',
  path: '/api/mothership/chats/[chatId]/messages',
  params: mothershipChatParamsSchema,
  query: z.object({ before: transcriptCursorSchema }),
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      messages: z.array(z.unknown()),
      olderCursor: z.string().nullable(),
    }),
  },
})

/**
 * The chat's live stream, without its transcript: what a tab polls while it
 * waits for a finished turn to be saved, so each check costs a row and a lock
 * lookup instead of the whole conversation.
 */
export const getMothershipChatStreamStatusContract = defineRouteContract({
  method: 'GET',
  path: '/api/mothership/chats/[chatId]/stream-status',
  params: mothershipChatParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      activeStreamId: z.string().nullable(),
    }),
  },
})

export type MothershipChat = z.infer<typeof mothershipChatSchema>

export type MothershipExecuteResult = {
  content?: string
  model?: string
  conversationId?: string
  tokens?: Record<string, unknown>
  toolCalls?: Array<{
    name?: string
    status?: string
    arguments?: Record<string, unknown>
    params?: Record<string, unknown>
    input?: Record<string, unknown>
    result?: unknown
    output?: unknown
    error?: string
    durationMs?: number
  }>
  cost?: unknown
} & Partial<Record<typeof RESOLVED_SECRET_PROVENANCE_FIELD, unknown>>

export type MothershipExecuteStreamEvent =
  | { type: 'heartbeat'; timestamp?: string }
  | { type: 'chunk'; v?: 1; content?: string; turn?: TextDeltaClassification }
  | { type: 'agent_event'; v?: 1; event: AgentStreamEvent }
  | { type: 'final'; data: MothershipExecuteResult }
  | ({ type: 'error'; error?: string } & Partial<
      Record<typeof RESOLVED_SECRET_PROVENANCE_FIELD, unknown>
    >)
