import type {
  FreshdeskMergeTicketsParams,
  FreshdeskMergeTicketsResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskBoolean,
  freshdeskId,
  freshdeskIds,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksBody,
  freshworksNumericId,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

function mergeNote(body: string | undefined, isPrivate: unknown) {
  if (!body?.trim()) return undefined
  return freshworksBody({ body, private: freshdeskBoolean(isPrivate, 'privateNotes') })
}

function mergedIds(params: FreshdeskMergeTicketsParams) {
  const primaryId = freshworksNumericId(freshdeskId(params.primaryId, 'primaryId'), 'primaryId')
  const ticketIds = freshdeskIds(params.ticketIds, 'ticketIds') ?? []
  if (!ticketIds.some((id) => id !== primaryId)) {
    throw new Error('ticketIds must name at least one ticket besides the primary ticket')
  }
  return {
    primaryId,
    ticketIds: ticketIds.includes(primaryId) ? ticketIds : [primaryId, ...ticketIds],
  }
}

export const freshdeskMergeTicketsTool: ToolConfig<
  FreshdeskMergeTicketsParams,
  FreshdeskMergeTicketsResponse
> = {
  id: 'freshdesk_merge_tickets',
  name: 'Freshdesk Merge Tickets',
  description:
    'Merge duplicate tickets into a primary ticket, which keeps the conversations of the others.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    primaryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the ticket to merge into',
    },
    ticketIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated IDs of the tickets to merge into it',
    },
    noteInPrimary: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Note added to the primary ticket; a default note when omitted',
    },
    noteInSecondary: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Note added to the merged tickets; a default note when omitted',
    },
    privateNotes: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether those notes are private',
    },
    convertRecipientsToCc: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to copy the requesters of the merged tickets on the primary ticket',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) => freshdeskUrl(params.domain, '/tickets/merge'),
    method: 'PUT',
    body: (params) => {
      const { primaryId, ticketIds } = mergedIds(params)
      return freshworksBody({
        primary_id: primaryId,
        ticket_ids: ticketIds,
        note_in_primary: mergeNote(params.noteInPrimary, params.privateNotes),
        note_in_secondary: mergeNote(params.noteInSecondary, params.privateNotes),
        convert_recepients_to_cc: freshdeskBoolean(
          params.convertRecipientsToCc,
          'convertRecipientsToCc'
        ),
      })
    },
  },
  transformResponse: async (_response, params) => {
    const { primaryId, ticketIds } = params
      ? mergedIds(params)
      : { primaryId: 0, ticketIds: [] as number[] }
    return { success: true, output: { primaryId: String(primaryId), ticketIds } }
  },
  outputs: {
    primaryId: { type: 'string', description: 'ID of the ticket merged into' },
    ticketIds: {
      type: 'array',
      description: 'IDs of all the tickets in the merge',
      items: { type: 'number' },
    },
  },
}
