import { toStringOrNull } from '@sim/utils/coerce'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  CleanedOutlookContact,
  OutlookCreateContactParams,
  OutlookResultsResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_CONTACT_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { cleanOutlookContact, outlookGraphHeaders, splitOutlookList } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'

const CONTACT_TEXT_FIELDS = [
  'givenName',
  'surname',
  'mobilePhone',
  'companyName',
  'jobTitle',
] as const

export const outlookCreateContactTool: ToolConfig<
  OutlookCreateContactParams,
  OutlookResultsResponse<CleanedOutlookContact>
> = {
  id: 'outlook_create_contact',
  name: 'Outlook Create Contact',
  description: "Create a contact in the user's default Outlook contacts folder",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'outlook',
    requiredScopes: ['Contacts.ReadWrite'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
    givenName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'First name',
    },
    surname: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Last name',
    },
    emailAddresses: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email addresses, comma-separated',
    },
    businessPhones: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Business phone numbers, comma-separated',
    },
    mobilePhone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Mobile phone number',
    },
    companyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company name',
    },
    jobTitle: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Job title',
    },
  },

  request: {
    url: () => microsoftGraphUrl('/v1.0/me/contacts'),
    method: 'POST',
    headers: (params) => outlookGraphHeaders(params.accessToken, true),
    body: (params) => {
      const body: Record<string, unknown> = {}
      for (const field of CONTACT_TEXT_FIELDS) {
        const value = toStringOrNull(params[field])?.trim()
        if (value) body[field] = value
      }
      const emails = splitOutlookList(params.emailAddresses)
      if (emails.length > 0) body.emailAddresses = emails.map((address) => ({ address }))
      const phones = splitOutlookList(params.businessPhones)
      if (phones.length > 0) body.businessPhones = phones
      if (Object.keys(body).length === 0) {
        throw new Error('Provide at least one contact field, such as a name, email, or phone')
      }
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const contact = cleanOutlookContact(await response.json())
    return {
      success: true,
      output: {
        message: `Created contact "${contact.displayName || contact.id}".`,
        results: contact,
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'The created contact',
      properties: OUTLOOK_CONTACT_OUTPUT_PROPERTIES,
    },
  },
}
