import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroShareBoardParams, MiroShareBoardResponse } from '@/tools/miro/types'
import {
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_OAUTH,
  miroBoardPath,
  miroEmails,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroShareBoardTool: ToolConfig<MiroShareBoardParams, MiroShareBoardResponse> = {
  id: 'miro_share_board',
  name: 'Miro Share Board',
  description:
    'Invite up to 20 people to a board by email with a role. Miro emails each invitation; the board’s sharing policy may require invitees to join the team.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    emails: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email addresses to invite, comma separated (up to 20)',
    },
    role: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Role to grant: viewer, commenter, editor, or coowner (Miro default: commenter)',
    },
    message: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message to include in the invitation email',
    },
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'members')),
    method: 'POST',
    headers: miroHeaders,
    body: (params) => ({
      emails: miroEmails(params.emails),
      role: miroText(params.role),
      message: miroText(params.message),
    }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        successful: toArray(data.successful)
          .map(toNumberOrNull)
          .filter((id): id is number => id !== null),
        failed: toArray(data.failed).map((entry) => {
          const record = toRecord(entry)
          return { email: toStringOrNull(record.email), reason: toStringOrNull(record.reason) }
        }),
      },
    }
  },
  outputs: {
    successful: {
      type: 'array',
      description: 'IDs Miro returned for the invitations it sent',
      items: { type: 'number' },
    },
    failed: {
      type: 'array',
      description: 'Invitations that failed',
      items: {
        type: 'json',
        properties: {
          email: { type: 'string', description: 'Email that could not be invited', nullable: true },
          reason: { type: 'string', description: 'Why the invitation failed', nullable: true },
        },
      },
    },
  },
}
