import { GMAIL_API_BASE, parseGmailIdList } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'

/** Gmail's documented per-request limit on `ids` for `messages.batchModify`. */
const GMAIL_BATCH_MODIFY_MAX_IDS = 1000

interface GmailBatchModifyParams {
  accessToken: string
  messageIds: string | string[]
  addLabelIds?: string | string[]
  removeLabelIds?: string | string[]
}

interface GmailBatchModifyResponse {
  success: boolean
  output: {
    messageIds: string[]
    addedLabelIds: string[]
    removedLabelIds: string[]
    modifiedCount: number
  }
}

/** Builds and validates the `messages.batchModify` body from the tool params. */
function buildBatchModifyBody(params: GmailBatchModifyParams) {
  const ids = parseGmailIdList(params.messageIds)
  const addLabelIds = parseGmailIdList(params.addLabelIds)
  const removeLabelIds = parseGmailIdList(params.removeLabelIds)
  if (ids.length === 0) {
    throw new Error('At least one message ID is required')
  }
  if (ids.length > GMAIL_BATCH_MODIFY_MAX_IDS) {
    throw new Error(
      `Gmail accepts at most ${GMAIL_BATCH_MODIFY_MAX_IDS} message IDs per batch modify (got ${ids.length})`
    )
  }
  if (addLabelIds.length === 0 && removeLabelIds.length === 0) {
    throw new Error('Provide at least one label ID to add or remove')
  }
  return { ids, addLabelIds, removeLabelIds }
}

/** The request body Gmail expects: empty label arrays are omitted. */
function toBatchModifyRequestBody(params: GmailBatchModifyParams) {
  const { ids, addLabelIds, removeLabelIds } = buildBatchModifyBody(params)
  return {
    ids,
    ...(addLabelIds.length > 0 ? { addLabelIds } : {}),
    ...(removeLabelIds.length > 0 ? { removeLabelIds } : {}),
  }
}

export const gmailBatchModifyV2Tool: ToolConfig<GmailBatchModifyParams, GmailBatchModifyResponse> =
  {
    id: 'gmail_batch_modify_v2',
    name: 'Gmail Batch Modify Labels',
    description:
      'Add or remove labels on up to 1000 Gmail messages in one request (e.g., archive by removing INBOX, mark read by removing UNREAD)',
    version: '2.0.0',
    effect: 'write',

    oauth: {
      required: true,
      provider: 'google-email',
    },

    params: {
      accessToken: {
        type: 'string',
        required: true,
        visibility: 'hidden',
        description: 'Access token for Gmail API',
      },
      messageIds: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Comma-separated Gmail message IDs to modify (max 1000)',
      },
      addLabelIds: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Comma-separated label IDs to add (e.g., STARRED,Label_123)',
      },
      removeLabelIds: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Comma-separated label IDs to remove (e.g., INBOX,UNREAD)',
      },
    },

    request: {
      url: () => `${GMAIL_API_BASE}/messages/batchModify`,
      method: 'POST',
      headers: (params: GmailBatchModifyParams) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
      body: (params: GmailBatchModifyParams) => toBatchModifyRequestBody(params),
    },

    transformResponse: async (response, params) => {
      await response.body?.cancel()
      if (!params) throw new Error('Gmail batch modify params are required')
      const { ids, addLabelIds, removeLabelIds } = buildBatchModifyBody(params)
      return {
        success: true,
        output: {
          messageIds: ids,
          addedLabelIds: addLabelIds,
          removedLabelIds: removeLabelIds,
          modifiedCount: ids.length,
        },
      }
    },

    outputs: {
      messageIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'IDs of the messages that were modified',
      },
      addedLabelIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Label IDs added to every message',
      },
      removedLabelIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Label IDs removed from every message',
      },
      modifiedCount: { type: 'number', description: 'Number of messages modified' },
    },
  }
