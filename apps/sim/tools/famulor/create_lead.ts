import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorCreateLeadParams, FamulorCreateLeadResponse } from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_OAUTH,
  famulorJsonHeaders,
  famulorUrl,
  optionalText,
  parseFamulorJsonObject,
  parseFamulorStringList,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

export const famulorCreateLeadTool: ToolConfig<FamulorCreateLeadParams, FamulorCreateLeadResponse> =
  {
    id: 'famulor_create_lead',
    name: 'Famulor Create Lead',
    description:
      'Create an unassigned Famulor Audience contact, or enrich an existing contact with the same phone or email. Provide a phone number or an email.',
    version: '1.0.0',
    effect: 'write',
    oauth: FAMULOR_OAUTH,
    errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

    params: {
      ...FAMULOR_AUTH_PARAMS,
      phone: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Phone number, normalized to E.164. Required unless an email is given',
      },
      email: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Email address. Required unless a phone number is given',
      },
      name: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Contact name',
      },
      tags: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Tags, comma-separated or as a JSON array (at most 32)',
      },
      customFields: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: 'Custom contact fields as a JSON object',
      },
    },

    request: {
      url: (params) => famulorUrl(params, '/leads'),
      method: 'POST',
      headers: (params) => famulorJsonHeaders(params.accessToken),
      body: (params) => {
        const phone = optionalText(params.phone)
        const email = optionalText(params.email)
        if (!phone && !email) throw new Error('Provide a phone number or an email for the lead')
        const body: Record<string, unknown> = {}
        if (phone) body.phone = phone
        if (email) body.email = email
        const name = optionalText(params.name)
        if (name) body.name = name
        const tags = parseFamulorStringList(params.tags, 'Tags')
        if (tags) body.tags = tags
        const customFields = parseFamulorJsonObject(params.customFields, 'Custom Fields')
        if (customFields) body.custom_fields = customFields
        return body
      },
    },

    transformResponse: async (response) => {
      const data = toRecord(toRecord(await response.json()).data)
      return {
        success: true,
        output: { id: toStringOrNull(data.id), created: toBooleanOrNull(data.created) },
      }
    },

    outputs: {
      id: { type: 'string', description: 'ID of the created or matched contact', nullable: true },
      created: {
        type: 'boolean',
        description: 'True when a new contact was created, false when an existing one was enriched',
        nullable: true,
      },
    },
  }
