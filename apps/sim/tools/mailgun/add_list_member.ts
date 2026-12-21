import { toBooleanFromInput } from '@sim/utils/coerce'
import type { AddListMemberParams, AddListMemberResult } from '@/tools/mailgun/types'
import { getMailgunApiBaseUrl, mailgunPathSegment } from '@/tools/mailgun/utils'
import { MAILGUN_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const mailgunAddListMemberTool: ToolConfig<AddListMemberParams, AddListMemberResult> = {
  id: 'mailgun_add_list_member',
  name: 'Mailgun Add List Member',
  description: 'Add a member to a mailing list',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILGUN_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailgun API key',
    },
    region: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Mailgun account region: "us" (default) or "eu"',
    },
    listAddress: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Mailing list address (e.g., list@mg.example.com)',
    },
    address: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Member email address to add (e.g., user@example.com)',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Member name',
    },
    vars: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON string of custom variables',
    },
    subscribed: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the member is subscribed',
    },
  },

  request: {
    url: (params) =>
      `${getMailgunApiBaseUrl(params.region)}/lists/${mailgunPathSegment(params.listAddress, 'listAddress')}/members`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Basic ${Buffer.from(`api:${params.apiKey}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    }),
    body: (params) => {
      const formData = new URLSearchParams()
      formData.append('address', params.address)

      if (params.name) {
        formData.append('name', params.name)
      }
      if (params.vars) {
        formData.append('vars', params.vars)
      }
      const subscribed = toBooleanFromInput(params.subscribed)
      if (subscribed !== undefined) {
        formData.append('subscribed', subscribed ? 'yes' : 'no')
      }

      return { body: formData.toString() }
    },
  },

  transformResponse: async (response): Promise<AddListMemberResult> => {
    if (!response.ok) {
      const error = await response.json()
      throw new Error(error.message || 'Failed to add list member')
    }

    const result = await response.json()

    return {
      success: true,
      output: {
        success: true,
        message: result.message,
        member: {
          address: result.member.address,
          name: result.member.name,
          subscribed: result.member.subscribed,
          vars: result.member.vars,
        },
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the member was added successfully' },
    message: { type: 'string', description: 'Response message' },
    member: { type: 'json', description: 'Added member details' },
  },
}
