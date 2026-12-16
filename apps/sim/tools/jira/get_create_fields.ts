import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraGetCreateFieldsParams, JiraGetCreateFieldsResponse } from '@/tools/jira/types'
import { CREATE_FIELD_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface RawCreateFields {
  startAt?: number
  maxResults?: number
  total?: number
  fields?: Array<{
    fieldId?: string
    key?: string
    name?: string
    required?: boolean
    hasDefaultValue?: boolean
    defaultValue?: unknown
    operations?: string[]
    allowedValues?: unknown[]
    schema?: { type?: string; items?: string; custom?: string } | null
  }>
}

function getCreateFieldsCall(params: JiraGetCreateFieldsParams) {
  return {
    path: `/rest/api/3/issue/createmeta/${safeUrlPathSegment(params.projectId, 'projectId')}/issuetypes/${safeUrlPathSegment(params.issueTypeId, 'issueTypeId')}`,
    query: { startAt: params.startAt, maxResults: params.maxResults },
  }
}

export const jiraGetCreateFieldsTool: ToolConfig<
  JiraGetCreateFieldsParams,
  JiraGetCreateFieldsResponse
> = {
  id: 'jira_get_create_fields',
  name: 'Jira Get Create Fields',
  description:
    'List the fields available when creating an issue of a given type in a Jira project, including which are required and their allowed values',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'jira',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Jira',
    },
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Your Jira domain (e.g., yourcompany.atlassian.net)',
    },
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID or key',
    },
    issueTypeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue type ID, from Get Project or List Issue Types',
    },
    startAt: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Index of the first item to return (default: 0)',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of items to return per page (default: 50, max: 200)',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getCreateFieldsCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<RawCreateFields, JiraGetCreateFieldsParams>(
      response,
      params,
      getCreateFieldsCall,
      context
    )
    const fields = data?.fields ?? []

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        fields: fields.map((field) => ({
          fieldId: field.fieldId ?? '',
          key: field.key ?? '',
          name: field.name ?? '',
          required: field.required ?? false,
          hasDefaultValue: field.hasDefaultValue ?? null,
          defaultValue: field.defaultValue ?? null,
          operations: field.operations ?? [],
          schemaType: field.schema?.type ?? null,
          itemType: field.schema?.items ?? null,
          customType: field.schema?.custom ?? null,
          allowedValues: field.allowedValues ?? null,
        })),
        total: data?.total ?? fields.length,
        startAt: data?.startAt ?? 0,
        maxResults: data?.maxResults ?? fields.length,
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    fields: {
      type: 'array',
      description: 'Fields on the create screen',
      items: { type: 'object', properties: CREATE_FIELD_PROPERTIES },
    },
    total: { type: 'number', description: 'Total number of fields' },
    startAt: { type: 'number', description: 'Pagination start index' },
    maxResults: { type: 'number', description: 'Maximum results per page' },
  },
}
