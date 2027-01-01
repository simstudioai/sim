import { createLogger } from '@sim/logger'
import {
  type FreshworksWriteContext,
  type FreshworksWriteInput,
  sendFreshworksWrite,
} from '@/lib/internal/freshworks/attachment-write'
import { freshdeskId, freshdeskUrl } from '@/tools/freshdesk/utils'
import { freshworksBasicHeaders } from '@/tools/shared/freshworks'

const logger = createLogger('FreshdeskOperation')

/** Freshdesk's limit for all the files on one ticket. */
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

function writePath(toolId: string, ticketId: string | undefined): string {
  switch (toolId) {
    case 'freshdesk_create_ticket':
      return '/tickets'
    case 'freshdesk_reply_to_ticket':
      return `/tickets/${freshdeskId(ticketId, 'ticketId')}/reply`
    case 'freshdesk_add_note':
      return `/tickets/${freshdeskId(ticketId, 'ticketId')}/notes`
    default:
      throw new Error(`Unsupported Freshdesk tool: ${toolId}`)
  }
}

export async function executeFreshdeskWrite(
  toolId: string,
  input: FreshworksWriteInput,
  context: FreshworksWriteContext
): Promise<Response> {
  return sendFreshworksWrite(
    {
      url: freshdeskUrl(input.domain, writePath(toolId, input.ticketId)),
      headers: freshworksBasicHeaders(input),
      maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
      label: 'Freshdesk',
      logger,
    },
    input,
    context
  )
}
