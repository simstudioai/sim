import { createLogger } from '@sim/logger'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  buildZendeskUrl,
  handleZendeskError,
  TICKET_OUTPUT_PROPERTIES,
  ZENDESK_CREDENTIAL_PARAMS,
  zendeskAuthorization,
} from '@/tools/zendesk/types'

const logger = createLogger('ZendeskCreateTicket')

export interface ZendeskCreateTicketParams {
  email: string
  apiToken: string
  subdomain: string
  subject: string
  description: string
  priority?: string
  status?: string
  type?: string
  tags?: string
  assigneeId?: string
  groupId?: string
  requesterId?: string
  organizationId?: string
  customFields?: string
}

export interface ZendeskCreateTicketResponse {
  success: boolean
  output: {
    ticket: any
    ticket_id: number
    success: boolean
  }
}

export const zendeskCreateTicketTool: ToolConfig<
  ZendeskCreateTicketParams,
  ZendeskCreateTicketResponse
> = {
  id: 'zendesk_create_ticket',
  name: 'Create Ticket in Zendesk',
  description: 'Create a new ticket in Zendesk with support for custom fields',
  version: '1.0.0',
  effect: 'write',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_CREDENTIAL_PARAMS,
    email: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Zendesk email address',
    },
    apiToken: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Zendesk API token',
    },
    subdomain: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Zendesk subdomain',
    },
    subject: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Ticket subject (optional - will be auto-generated if not provided)',
    },
    description: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket description text (first comment)',
    },
    priority: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Priority: "low", "normal", "high", or "urgent"',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Status: "new", "open", "pending", "hold", "solved", or "closed"',
    },
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Type: "problem", "incident", "question", or "task"',
    },
    tags: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated tags (e.g., "billing, urgent")',
    },
    assigneeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Assignee user ID as a numeric string (e.g., "12345")',
    },
    groupId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Group ID as a numeric string (e.g., "67890")',
    },
    requesterId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Requester user ID as a numeric string (e.g., "11111")',
    },
    organizationId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Organization ID as a numeric string (e.g., "67890"). Must be an organization the requester belongs to',
    },
    customFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom fields as JSON object (e.g., {"field_id": "value"})',
    },
  },

  request: {
    url: (params) => buildZendeskUrl(params.subdomain, '/tickets'),
    method: 'POST',
    headers: (params) => ({
      Authorization: zendeskAuthorization(params),
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const ticket: any = {
        subject: params.subject,
        comment: { body: params.description },
      }

      if (params.priority) ticket.priority = params.priority
      if (params.status) ticket.status = params.status
      if (params.type) ticket.type = params.type
      if (params.assigneeId) ticket.assignee_id = params.assigneeId
      if (params.groupId) ticket.group_id = params.groupId
      if (params.requesterId) ticket.requester_id = params.requesterId
      if (params.organizationId) ticket.organization_id = params.organizationId
      if (params.tags) ticket.tags = params.tags.split(',').map((t) => t.trim())

      if (params.customFields) {
        try {
          const customFields = JSON.parse(params.customFields)
          ticket.custom_fields = Object.entries(customFields).map(([id, value]) => ({ id, value }))
        } catch (error) {
          logger.warn('Failed to parse custom fields', { error })
        }
      }

      return { ticket }
    },
  },

  /**
   * A dry run's placeholder holds the subject, first comment and the priority, status, type,
   * assignee, group, requester and organization the call sets on the ticket it creates (each id as
   * the number Zendesk returns); Zendesk's defaults and the ticket's id stay placeholders.
   */
  dryRunOutput: (params) => {
    const ids = Object.entries({
      assignee_id: params.assigneeId,
      group_id: params.groupId,
      requester_id: params.requesterId,
      organization_id: params.organizationId,
    }).flatMap(([field, id]) => {
      const digits = id ? String(id).trim() : ''
      return /^\d+$/.test(digits) ? [[field, Number(digits)] as const] : []
    })
    return {
      ticket: {
        subject: params.subject,
        raw_subject: params.subject,
        description: params.description,
        ...(params.priority ? { priority: params.priority } : {}),
        ...(params.status ? { status: params.status } : {}),
        ...(params.type ? { type: params.type } : {}),
        ...Object.fromEntries(ids),
      },
    }
  },

  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const data = await response.json()
      handleZendeskError(data, response.status, 'create_ticket')
    }

    const data = await response.json()

    return {
      success: true,
      output: {
        ticket: data.ticket,
        ticket_id: data.ticket?.id,
        success: true,
      },
    }
  },

  outputs: {
    ticket: {
      type: 'object',
      description: 'Created ticket object',
      properties: TICKET_OUTPUT_PROPERTIES,
    },
    ticket_id: { type: 'number', description: 'The created ticket ID' },
  },
}
