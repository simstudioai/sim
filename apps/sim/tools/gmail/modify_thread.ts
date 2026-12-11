import { GMAIL_API_BASE, parseGmailIdList } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Gmail's documented limit on each of `addLabelIds` and `removeLabelIds` for `threads.modify`. */
const GMAIL_THREAD_MODIFY_MAX_LABELS = 100

interface GmailModifyThreadParams {
  accessToken: string
  threadId: string
  addLabelIds?: string | string[]
  removeLabelIds?: string | string[]
}

interface GmailModifyThreadResponse {
  success: boolean
  output: {
    id: string
    historyId: string | null
    messages: Array<{ id: string; threadId: string; labelIds: string[] }>
  }
}

function labelList(value: unknown, field: string): string[] {
  const labels = parseGmailIdList(value)
  if (labels.length > GMAIL_THREAD_MODIFY_MAX_LABELS) {
    throw new Error(
      `Gmail accepts at most ${GMAIL_THREAD_MODIFY_MAX_LABELS} label IDs in ${field} (got ${labels.length})`
    )
  }
  return labels
}

export const gmailModifyThreadV2Tool: ToolConfig<
  GmailModifyThreadParams,
  GmailModifyThreadResponse
> = {
  id: 'gmail_modify_thread_v2',
  name: 'Gmail Modify Thread Labels',
  description: 'Add or remove labels on every message in a Gmail thread',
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
    threadId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the thread to modify',
    },
    addLabelIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated label IDs to add (max 100)',
    },
    removeLabelIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated label IDs to remove (max 100)',
    },
  },

  request: {
    url: (params: GmailModifyThreadParams) =>
      `${GMAIL_API_BASE}/threads/${safeUrlPathSegment(params.threadId, 'threadId')}/modify`,
    method: 'POST',
    headers: (params: GmailModifyThreadParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params: GmailModifyThreadParams) => {
      const addLabelIds = labelList(params.addLabelIds, 'addLabelIds')
      const removeLabelIds = labelList(params.removeLabelIds, 'removeLabelIds')
      if (addLabelIds.length === 0 && removeLabelIds.length === 0) {
        throw new Error('Provide at least one label ID to add or remove')
      }
      return {
        ...(addLabelIds.length > 0 ? { addLabelIds } : {}),
        ...(removeLabelIds.length > 0 ? { removeLabelIds } : {}),
      }
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const messages = Array.isArray(data.messages) ? data.messages : []
    return {
      success: true,
      output: {
        id: data.id,
        historyId: data.historyId ?? null,
        messages: messages.map(
          (message: { id: string; threadId: string; labelIds?: string[] }) => ({
            id: message.id,
            threadId: message.threadId,
            labelIds: message.labelIds ?? [],
          })
        ),
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Thread ID' },
    historyId: { type: 'string', description: 'History ID of the thread', optional: true },
    messages: {
      type: 'json',
      description: 'Messages in the thread with their updated labels [{id, threadId, labelIds}]',
    },
  },
}
