import { z } from 'zod'
import {
  ORGANIZATION_SEARCH_OPERATIONS,
  ORGANIZATION_TOOL_CATALOG,
  ORGANIZATION_TOOL_NAMES,
  organizationSearchToolId,
  type OrganizationToolEntry,
  type OrganizationToolName,
} from '@/lib/internal/organization-search/catalog'
import { documentIdList, presentFields } from '@/tools/organization/utils'
import type {
  InternalToolConfig,
  ToolDefinition,
  ToolParameterItemSchema,
  ToolResponse,
} from '@/tools/types'

/** Each tool's output is its Search MCP tool's result, unchanged. */
interface OrganizationToolResponse extends ToolResponse {
  output: Record<string, unknown>
}

type ToolParams = ToolDefinition['params']

/** Inputs the block does not expose. */
const HIDDEN_PARAMS: Partial<Record<OrganizationToolName, readonly string[]>> = {
  read_document: ['limit'],
}

const OUTPUTS: Record<OrganizationToolName, NonNullable<ToolDefinition['outputs']>> = {
  search: {
    results: {
      type: 'array',
      description:
        'Matching documents: documentId, title, citationUrl, sourceDate, connectorType, author, and a content passage',
    },
    retrieval: {
      type: 'json',
      description:
        'Whether retrieval was complete or partial; with reason no_connected_sources and connectUrl when the person running the workflow has no connected source and nothing came back from Sim itself',
    },
    live: {
      type: 'json',
      description: 'Per-account search status, continuation cursors, and provider query guidance',
    },
  },
  read_document: {
    documentId: { type: 'string', description: 'The document read' },
    title: { type: 'string', description: 'Document title' },
    citationUrl: { type: 'string', description: 'Link to the document in its source' },
    chunks: { type: 'array', description: 'The text read, with its offsets' },
    hasMore: { type: 'boolean', description: 'Whether more of the document remains' },
    next: { type: 'json', description: 'Where to continue reading, when hasMore is true' },
    documents: {
      type: 'array',
      description: 'Each document of a documentIds read, or its error',
    },
  },
  search_people: {
    people: {
      type: 'array',
      description:
        'Matching people: personId, name, title, email, department, location, startDate, timezone, costCenter, division, employeeType, slackUserId, manager, managerPersonId, managerEmail, totalDirectReports',
    },
    person: {
      type: 'json',
      description:
        'The one matching person with managerChain, directReports, totalDirectReports and totalOrgSize',
    },
    changes: {
      type: 'array',
      description:
        'With changedSince, the directory changes, newest first: change (joined, changed or no_longer_in_directory), at, personId, name, email, title, department, manager, returned, and changes with each field before and after',
      optional: true,
    },
    counts: {
      type: 'json',
      description: 'With changedSince, the number of changes of each kind, on the first page only',
      optional: true,
    },
    nextCursor: { type: 'string', description: 'Cursor for the next page of the same query' },
    total: {
      type: 'number',
      description: 'With groupBy: the number of people the filters match',
      optional: true,
    },
    groups: {
      type: 'array',
      description:
        'With groupBy: value and count for each of the 50 largest values, largest first; with manager, also the manager’s personId',
      optional: true,
      items: {
        type: 'object',
        properties: {
          value: { type: 'string', description: 'The value, in its most common spelling' },
          count: { type: 'number', description: 'People with this value' },
          personId: {
            type: 'string',
            description: 'With groupBy manager: the manager’s personId',
            optional: true,
          },
        },
      },
    },
    unset: {
      type: 'number',
      description: 'With groupBy: people with no value, or with no manager',
      optional: true,
    },
    other: {
      type: 'json',
      description: 'With groupBy: values past the first 50 and the people they hold',
      optional: true,
      properties: {
        values: { type: 'number', description: 'Values past the first 50' },
        people: { type: 'number', description: 'People with those values' },
      },
    },
    withoutStartDate: {
      type: 'number',
      description:
        'With startedAfter or startedBefore: people left out for having no start date, on a count or a listing’s first page',
      optional: true,
    },
    note: { type: 'string', description: 'Guidance when no one matches, or about change times' },
  },
  search_experts: {
    experts: {
      type: 'array',
      description:
        'Ranked experts: personId, name, email, title, department, costCenter, division, employeeType, location, slackUserId, manager, managerPersonId, managerEmail, score, contributions, evidence',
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
  list_my_activity: {
    window: { type: 'json', description: 'The window read: startDate and endDate' },
    items: {
      type: 'array',
      description:
        'Activity entries, newest first: documentId, timestamp, source, action, title, citationUrl, collaborators, snippet',
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page, present while more entries remain',
    },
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
  list_my_chat_history: {
    window: { type: 'json', description: 'The window read: startDate and endDate' },
    questions: {
      type: 'array',
      description:
        'The questions, newest first by default: timestamp, question, chatId, conversationUrl, surface, answerExcerpt',
    },
    total: {
      type: 'number',
      description: 'Questions in the window, on the first page only',
      optional: true,
    },
    nextCursor: { type: 'string', description: 'Cursor for the next page of the same window' },
  },
}

/**
 * The block params of a tool: its input schema's fields, described as every surface describes them,
 * each carrying its full JSON Schema so a model sees the enums, bounds, formats and item fields the
 * input is validated against.
 */
function paramsFromSchema(schema: z.ZodType, hidden: readonly string[] = []): ToolParams {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as {
    properties?: Record<string, ToolParameterItemSchema>
    required?: string[]
  }
  return Object.fromEntries(
    Object.entries(json.properties ?? {})
      .filter(([name]) => !hidden.includes(name))
      .map(([name, { description, ...declared }]) => {
        // A format already tells the model the shape; Zod's equivalent regex only adds tokens.
        const { pattern, ...property } = declared
        return [
          name,
          {
            type: property.type === 'integer' ? 'number' : (property.type ?? 'string'),
            required: json.required?.includes(name) ?? false,
            visibility: 'user-or-llm' as const,
            description,
            schema: property.format ? property : declared,
            ...(property.type === 'array'
              ? {
                  items: { type: property.items?.type ?? 'string' },
                  ...(property.minItems === undefined ? {} : { minItems: property.minItems }),
                  ...(property.maxItems === undefined ? {} : { maxItems: property.maxItems }),
                }
              : {}),
          },
        ]
      })
  )
}

/** The block tool of an organization tool: its catalog input, description and secret paths. */
function organizationBlockTool(
  name: OrganizationToolName
): InternalToolConfig<Record<string, unknown>, OrganizationToolResponse> {
  const tool: OrganizationToolEntry = ORGANIZATION_TOOL_CATALOG[name]
  const params = paramsFromSchema(tool.inputSchema, HIDDEN_PARAMS[name])
  const { modelInputPaths } = tool
  return {
    id: organizationSearchToolId(name),
    name: `Organization ${tool.label}`,
    // A block run offers every operation the block lists; each one's own gates refuse at run time.
    description: tool.description({
      surface: 'workflow',
      offers: (other) => ORGANIZATION_SEARCH_OPERATIONS.some(({ id }) => id === other),
    }),
    version: '1.0.0',
    effect: 'read',
    params,
    operation: {
      ...(modelInputPaths.length
        ? {
            modelInput: {
              mode: 'private-provenance' as const,
              inputPaths: () => modelInputPaths.map((path) => [path]),
            },
          }
        : {}),
      secretProvenance: { response: { incomplete: 'reject' } },
      input: (values) =>
        presentFields(
          Object.fromEntries(
            Object.keys(params).map((key) => [
              key,
              key === 'documentIds'
                ? documentIdList(values[key] as string[] | string)
                : values[key],
            ])
          )
        ),
    },
    transformResponse: async (response) => ({ success: true, output: await response.json() }),
    outputs: OUTPUTS[name],
  }
}

/** The Organization Search block's tools, by internal tool id. */
export const ORGANIZATION_BLOCK_TOOLS = Object.fromEntries(
  ORGANIZATION_TOOL_NAMES.map((name) => [
    organizationSearchToolId(name),
    organizationBlockTool(name),
  ])
)
