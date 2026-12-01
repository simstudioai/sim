import { searchExpertsInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import type {
  OrganizationSearchExpertsParams,
  OrganizationToolResponse,
} from '@/tools/organization/types'
import { organizationToolOutput, presentFields } from '@/tools/organization/utils'
import type { InternalToolConfig } from '@/tools/types'

const expertFields = searchExpertsInputSchema.shape

/** Finds who knows a topic from the items the run's person can read, as `search_experts` does. */
export const organizationSearchExpertsTool: InternalToolConfig<
  OrganizationSearchExpertsParams,
  OrganizationToolResponse
> = {
  id: 'organization_search_experts',
  name: 'Organization Search Experts',
  description:
    'Find who in the organization knows a topic: people ranked by what they did on matching items the person running the workflow can read (Jira, Confluence, Drive, Slack, GitLab, GitHub, Linear), each with a score, their directory profile, what they did by source, and evidence links. Results are returned to the workflow and appear in its run logs, which other workspace members can read.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: expertFields.query.description,
    },
    source: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: expertFields.source.description,
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: expertFields.startDate.description,
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: expertFields.endDate.description,
    },
    department: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: expertFields.department.description,
    },
    location: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: expertFields.location.description,
    },
    topK: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: expertFields.topK.description,
    },
  },

  operation: {
    modelInput: {
      mode: 'private-provenance',
      inputPaths: () =>
        (['query', 'source', 'startDate', 'endDate', 'department', 'location'] as const).map(
          (field) => [field]
        ),
    },
    secretProvenance: { response: { incomplete: 'reject' } },
    input: (params) =>
      presentFields({
        query: params.query,
        source: params.source,
        startDate: params.startDate,
        endDate: params.endDate,
        department: params.department,
        location: params.location,
        topK: params.topK,
      }),
  },

  transformResponse: organizationToolOutput,

  outputs: {
    experts: {
      type: 'array',
      description:
        'Ranked experts: personId, name, email, title, department, location, slackUserId, score, contributions, evidence',
    },
    otherContributors: {
      type: 'array',
      description: 'Strong contributors not found in the directory, as their sources name them',
    },
    sources: { type: 'array', description: 'Per-source status of the search behind the ranking' },
    coverage: {
      type: 'string',
      description: 'complete, or partial when a source was not fully read',
    },
    note: { type: 'string', description: 'Guidance when the ranking is limited or empty' },
  },
}
