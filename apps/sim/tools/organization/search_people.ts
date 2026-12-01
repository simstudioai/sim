import { searchPeopleInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import type {
  OrganizationSearchPeopleParams,
  OrganizationToolResponse,
} from '@/tools/organization/types'
import { organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

const peopleFields = searchPeopleInputSchema.shape

/** Looks people up in the organization's directory, as the Search MCP `search_people` tool does. */
export const organizationSearchPeopleTool: InternalToolConfig<
  OrganizationSearchPeopleParams,
  OrganizationToolResponse
> = {
  id: 'organization_search_people',
  name: 'Organization Search People',
  description:
    'Look up people in this organization’s directory by name, email, title, department, or location, as the person running the workflow, with query across all of them or a filter per field; managerPersonId lists someone’s direct reports. Returns each person’s title, department, location, email, start date, time zone, Slack user ID, manager, and direct report count. When exactly one person matches, or with a personId, returns that person with managerChain (direct manager first) and directReports. Covers only this organization’s people; use Organization Search for customers, vendors, and other outside contacts. Results are returned to the workflow and appear in its run logs, which other workspace members can read.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.query.description,
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.name.description,
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.email.description,
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.title.description,
    },
    department: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.department.description,
    },
    location: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.location.description,
    },
    managerPersonId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.managerPersonId.description,
    },
    personId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.personId.description,
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: peopleFields.cursor.description,
    },
  },

  operation: {
    modelInput: {
      mode: 'private-provenance',
      inputPaths: () =>
        (
          [
            'query',
            'name',
            'email',
            'title',
            'department',
            'location',
            'managerPersonId',
            'personId',
          ] as const
        ).map((field) => [field]),
    },
    secretProvenance: { response: { incomplete: 'reject' } },
    input: (params) =>
      presentFields({
        query: params.query,
        name: params.name,
        email: params.email,
        title: params.title,
        department: params.department,
        location: params.location,
        managerPersonId: params.managerPersonId,
        personId: params.personId,
        cursor: params.cursor,
      }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    people: {
      type: 'array',
      description:
        'Matching people: personId, name, title, email, department, location, startDate, timezone, slackUserId, manager, managerPersonId, managerEmail, totalDirectReports',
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
