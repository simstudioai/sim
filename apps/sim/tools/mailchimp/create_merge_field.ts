import type { MailchimpMergeField } from '@/tools/mailchimp/types'
import {
  buildMailchimpUrl,
  buildMergeFieldBody,
  MAILCHIMP_ERROR_EXTRACTOR,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpCreateMergeFieldParams {
  apiKey: string
  listId: string
  mergeName: string
  mergeType: string
  mergeTag?: string
  mergeRequired?: boolean | string
  mergePublic?: boolean | string
  defaultValue?: string
  helpText?: string
  displayOrder?: number | string
  mergeOptions?: string
}

export interface MailchimpCreateMergeFieldResponse {
  success: boolean
  output: {
    mergeField: MailchimpMergeField
    merge_id: string
    success: boolean
  }
}

export const mailchimpCreateMergeFieldTool: ToolConfig<
  MailchimpCreateMergeFieldParams,
  MailchimpCreateMergeFieldResponse
> = {
  id: 'mailchimp_create_merge_field',
  name: 'Create Merge Field in Mailchimp Audience',
  description: 'Create a new merge field in a Mailchimp audience',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the audience/list (e.g., "abc123def4")',
    },
    mergeName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the merge field (e.g., "First Name")',
    },
    mergeType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The type of the merge field: "text", "number", "address", "phone", "date", "url", "imageurl", "radio", "dropdown", "birthday", or "zip"',
    },
    mergeTag: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Merge tag used in campaigns and contact data (e.g., "COMPANY")',
    },
    mergeRequired: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the field is required to import a contact',
    },
    mergePublic: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the field is shown on the signup form',
    },
    defaultValue: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Default value used when the field is empty',
    },
    helpText: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Extra text to help the subscriber fill out the field',
    },
    displayOrder: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Position of the field on the signup form',
    },
    mergeOptions: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of type-specific options (e.g., {"choices": ["Small", "Large"]} for a dropdown, {"date_format": "MM/DD/YYYY"} for a date)',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/lists/${safeUrlPathSegment(params.listId, 'listId')}/merge-fields`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      ...buildMergeFieldBody(params),
      name: params.mergeName,
      type: params.mergeType,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        mergeField: data,
        merge_id: data.merge_id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Created merge field data',
      properties: {
        mergeField: { type: 'json', description: 'Created merge field object' },
        merge_id: { type: 'string', description: 'Created merge field ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
