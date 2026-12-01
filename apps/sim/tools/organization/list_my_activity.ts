import type {
  OrganizationListMyActivityParams,
  OrganizationToolResponse,
} from '@/tools/organization/types'
import { organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

/** Lists what the run's person did across their connected sources, as the Search MCP `list_my_activity` tool does. */
export const organizationListMyActivityTool: InternalToolConfig<
  OrganizationListMyActivityParams,
  OrganizationToolResponse
> = {
  id: 'organization_list_my_activity',
  name: 'Organization List My Activity',
  description:
    'List what the person running the workflow did across their connected sources in a date window, newest first: Slack messages and Gmail mail they sent or replied to, Google Calendar meetings they attended, Jira issues they created or that were assigned to them, Confluence pages they created or edited and comments they wrote, GitHub issues and pull requests they opened and commits they authored, Linear issues they created, Google Drive files they created or edited, and GitHub issues and pull requests and Linear issues they are involved in (involved, at their last update, which may be someone else’s). Defaults to the last 7 days; the window spans at most 92 days. When truncated is true, pass nextCursor as cursor with the same other arguments for the next page. sources reports each source, including the ones the person has not connected. Results are returned to the workflow and appear in its run logs, which other workspace members can read.',
  version: '1.0.0',
  effect: 'read',

  params: {
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Inclusive start of the window, an ISO datetime with a timezone offset. Defaults to 7 days before endDate.',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Exclusive end of the window, an ISO datetime with a timezone offset. Defaults to now.',
    },
    source: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'One source to read, such as slack, gmail, google_calendar, jira, confluence, github, linear or google_drive. Omit for every connected source.',
    },
    topK: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum entries on this page, 1 to 50; 50 by default.',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextCursor from the previous page, with the same other arguments.',
    },
  },

  operation: {
    secretProvenance: { response: { incomplete: 'reject' } },
    input: (params) =>
      presentFields({
        startDate: params.startDate,
        endDate: params.endDate,
        source: params.source,
        topK: params.topK,
        cursor: params.cursor,
      }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    window: { type: 'json', description: 'The window read: startDate and endDate' },
    items: {
      type: 'array',
      description:
        'Activity entries, newest first: documentId, timestamp, source, action, title, url, collaborators, snippet',
    },
    truncated: { type: 'boolean', description: 'Whether more entries remain' },
    nextCursor: { type: 'string', description: 'Cursor for the next page' },
    coverage: { type: 'string', description: 'complete or partial' },
    sources: {
      type: 'array',
      description: 'Each source’s status, with where to connect the ones not connected',
    },
    unsupported: {
      type: 'json',
      description:
        'Connected sources the listing does not cover, named once, with how to include them',
    },
  },
}
