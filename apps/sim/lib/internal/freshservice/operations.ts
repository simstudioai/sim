import { createLogger } from '@sim/logger'
import {
  type FreshworksWriteContext,
  type FreshworksWriteInput,
  sendFreshworksWrite,
} from '@/lib/internal/freshworks/attachment-write'
import { freshserviceHeaders, freshserviceId, freshserviceUrl } from '@/tools/freshservice/utils'

const logger = createLogger('FreshserviceOperation')

/** Freshservice's limit for all the files on one ticket. */
const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024

function writePath(toolId: string, ticketId: string | undefined): string {
  switch (toolId) {
    case 'freshservice_create_ticket':
      return '/tickets'
    case 'freshservice_reply_to_ticket':
      return `/tickets/${freshserviceId(ticketId, 'ticketId')}/reply`
    case 'freshservice_add_ticket_note':
      return `/tickets/${freshserviceId(ticketId, 'ticketId')}/notes`
    default:
      throw new Error(`Unsupported Freshservice tool: ${toolId}`)
  }
}

export async function executeFreshserviceWrite(
  toolId: string,
  input: FreshworksWriteInput,
  context: FreshworksWriteContext
): Promise<Response> {
  return sendFreshworksWrite(
    {
      url: freshserviceUrl(input.domain, writePath(toolId, input.ticketId)),
      headers: freshserviceHeaders(input),
      maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
      label: 'Freshservice',
      logger,
    },
    input,
    context
  )
}
