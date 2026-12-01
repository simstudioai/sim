import type {
  OrganizationSearchPeopleParams,
  OrganizationToolResponse,
} from '@/tools/organization/types'
import { organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

/** Looks people up in the organization's directory, as the Search MCP `search_people` tool does. */
export const organizationSearchPeopleTool: InternalToolConfig<
  OrganizationSearchPeopleParams,
  OrganizationToolResponse
> = {
  id: 'organization_search_people',
  name: 'Organization Search People',
  description:
    'Look up people in this organization’s directory by name, email, title, department, or location, as the person running the workflow. Returns each person’s title, department, location, email, and manager. When exactly one person matches, or with a personId, returns that person with managerChain (direct manager first) and directReports.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Up to 8 words from a name, email, title, department, or location; a person matches when every word appears in one of them.',
    },
    personId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'A personId from an earlier result, to show that person with their managers and direct reports. Used instead of query.',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextCursor from the previous page of the same query.',
    },
  },

  operation: {
    modelInput: { mode: 'private-provenance', inputPaths: () => [['query']] },
    secretProvenance: { response: { incomplete: 'reject' } },
    input: (params) =>
      presentFields({ query: params.query, personId: params.personId, cursor: params.cursor }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    people: {
      type: 'array',
      description: 'Matching people: personId, name, title, email, department, location, manager',
    },
    person: {
      type: 'json',
      description:
        'The one matching person with managerChain, directReports and totalDirectReports',
    },
    nextCursor: { type: 'string', description: 'Cursor for the next page of the same query' },
    note: { type: 'string', description: 'Guidance when no one matches' },
  },
}
