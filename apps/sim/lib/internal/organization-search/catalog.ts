import type { z } from 'zod'
import {
  listMyActivityMcpSchema,
  listMyChatHistoryMcpSchema,
  liveSearchMcpSchema,
  readLiveDocumentMcpSchema,
  searchExpertsMcpSchema,
} from '@/lib/api/contracts/knowledge/mcp'
import {
  SEARCH_EXPERTS_DESCRIPTION,
  searchPeopleInputSchema,
} from '@/lib/api/contracts/mothership-assistant-tools'

/**
 * The organization tools every surface offers: the Search MCP server, the Organization Search
 * workflow block, and the organization Assistant. This catalog is the one place a tool is named,
 * given its input and the arguments a secret could fill, and described for the MCP server and the
 * block; the Assistant's descriptions stay in its contract, which the Mothership copies. It is
 * client-safe, so the block reads it too. Each tool's execution lives beside it in `ORGANIZATION_TOOLS`
 * (`lib/knowledge/application/organization-tool-registry.ts`). Adding a tool:
 *
 * 1. Add its name to `ORGANIZATION_TOOL_NAMES`, its entry here, and its execution to
 *    `ORGANIZATION_TOOLS`, calling one use case; the MCP server and the block pick both up.
 * 2. Admit `'executor'` in the organization `delegatedServices` of that use case's operation.
 * 3. Give it outputs in `tools/organization/index.ts` and, in `blocks/blocks/organization.ts`,
 *    fields, a canvas sentence and outputs.
 * 4. For the Assistant, add its contract to `assistantToolContracts` and its server tool to the
 *    router, with a Mothership companion for the contract.
 * 5. Run `bun run generate`; `catalog.test.ts` fails until every surface has the tool.
 */

/** Where a tool is described: the Search MCP server, or a workflow block run. */
type DescriptionSurface = 'mcp' | 'workflow'

/** What a description may say on its surface. */
interface DescriptionContext {
  surface: DescriptionSurface
  /** Whether this caller has the tool, so a description points only to tools it can call. */
  offers: (name: OrganizationToolName) => boolean
}

/** The organization tools, named as the Search MCP tools and the block operations, in the order clients list them. */
export const ORGANIZATION_TOOL_NAMES = [
  'search',
  'read_document',
  'search_people',
  'list_my_chat_history',
  'search_experts',
  'list_my_activity',
] as const

/** An organization tool, named as the Search MCP tool and the block operation. */
export type OrganizationToolName = (typeof ORGANIZATION_TOOL_NAMES)[number]

export interface OrganizationToolEntry {
  /** The block operation's label; the MCP tool's title is the same words in sentence case. */
  label: string
  /** The input every surface parses: the Search MCP schema, which reads a date without an offset as UTC. */
  inputSchema: z.ZodType
  /** The arguments a workflow run's secret could fill, projected out of what the tool returns. */
  modelInputPaths: readonly string[]
  /** Who may call it: anyone, only a person (not a workspace API key), or callers with People on. */
  requires?: 'person' | 'people'
  description: (context: DescriptionContext) => string
}

/** A workflow run's result goes to its logs, which the description says on that surface. */
const RUN_LOGS =
  ' Results are returned to the workflow and appear in its run logs, which other workspace members can read.'

const SEARCH_ROUTES: readonly (readonly [OrganizationToolName, string])[] = [
  ['list_my_activity', 'your own activity'],
  ['search_experts', 'who knows a topic'],
  ['search_people', 'colleagues by name/role'],
]

/** Where an expert’s full reporting line is, given the people tool as the caller names it. */
export function expertReportingLineHint(searchPeople: string): string {
  return `For an expert’s full reporting line or direct reports, use ${searchPeople} with their personId.`
}

function nameOn(surface: DescriptionSurface, name: OrganizationToolName): string {
  if (surface === 'mcp') return name
  return ORGANIZATION_TOOL_CATALOG[name].label
}

/** Each organization tool, by name; `ORGANIZATION_TOOL_NAMES` orders them. */
export const ORGANIZATION_TOOL_CATALOG = {
  search: {
    label: 'Search',
    inputSchema: liveSearchMcpSchema,
    modelInputPaths: ['query', 'source', 'involving', 'nativeQueries', 'documentIds'],
    description: ({ surface, offers }): string => {
      const routes = SEARCH_ROUTES.filter(([name]) => offers(name)).map(
        ([name, use]) =>
          `${surface === 'mcp' ? use : use.replace('your', 'their')}: ${nameOn(surface, name)}`
      )
      return `Search this organization’s sources through their live APIs, ${surface === 'mcp' ? 'within your access' : 'as the person running the workflow, within their access'} and the admin’s source settings. Use source and date filters to narrow results, or nativeQueries for provider queries and pagination. Results carry a passage around their match where the source provides text. Inspect live.accounts for provider status and continuation cursors (a true flag on an account, such as moreBelow, means the live.notes sentence under that key applies to it), and live.guidance for query syntax. Results are candidates, not proof of complete coverage. When a passage does not answer the question, use ${nameOn(surface, 'read_document')} with the exact returned documentId, and cite citationUrl when available.${routes.length ? ` Other tools: ${routes.join('; ')}.` : ''}${surface === 'workflow' ? RUN_LOGS : ''}`
    },
  },
  read_document: {
    label: 'Read Document',
    inputSchema: readLiveDocumentMcpSchema,
    modelInputPaths: ['documentId', 'documentIds'],
    description: ({ surface }): string =>
      `Read live documents using the exact document IDs returned by ${nameOn(surface, 'search')}: documentId for one, or documentIds to read several in one call rather than one call each. ${surface === 'mcp' ? 'A link the user shares' : 'A link'} to a Google Drive, Gmail, Calendar, Slack, Jira, Confluence, GitHub, GitLab, Linear, Notion, Fireflies or Airtable item reads the same way, without searching for it first. Access and the admin’s source settings are checked again on every read. When a document’s hasMore is true, pass its next.startChunkIndex and next.startOffset with the returned documentId to continue. Cite citationUrl when available.${surface === 'workflow' ? RUN_LOGS : ''}`,
  },
  search_people: {
    label: 'Search People',
    inputSchema: searchPeopleInputSchema,
    modelInputPaths: [
      'query',
      'name',
      'email',
      'title',
      'department',
      'location',
      'costCenter',
      'division',
      'employeeType',
      'managerPersonId',
      'underPersonId',
      'startedAfter',
      'startedBefore',
      'groupBy',
      'personId',
    ],
    requires: 'people',
    description: ({ surface, offers }): string =>
      `Look up people in this organization’s directory by name, email, title, department, or location, with query across all of them or a filter per field, which also covers cost center, division, and employee type; managerPersonId lists someone’s direct reports, and underPersonId everyone under them at any depth (add name to check whether someone is in their org). Returns each person’s title, department, location, email, start date, time zone, cost center, division, employee type, Slack user ID, manager, and direct report count. When exactly one person matches, or with a personId, returns that person with managerChain (direct manager first), directReports, and totalOrgSize, the number of people under them at every level. To count the matching people, or break them down by department, division, cost center, employee type, location, time zone or manager (span of control), use groupBy instead of paging through them; startedAfter and startedBefore narrow to people who started between two dates, such as new hires. Covers only this organization’s people; use ${nameOn(surface, 'search')} for customers, vendors, and other outside contacts.${offers('search_experts') ? ` Who knows a topic: ${nameOn(surface, 'search_experts')}.` : ''}${surface === 'workflow' ? RUN_LOGS : ''}`,
  },
  list_my_chat_history: {
    label: 'List My Chat History',
    inputSchema: listMyChatHistoryMcpSchema,
    modelInputPaths: [],
    requires: 'person',
    description: ({ surface }): string =>
      surface === 'mcp'
        ? 'List the questions you asked Sim between startDate (inclusive, 7 days before endDate by default) and endDate (exclusive, now by default; at most 92 days apart), newest first unless sortBy is oldest: the Assistant, agent chats, the Slack app and this server’s chat tool. Each carries its time, a link to the conversation and, with includeAnswers, the start of the answer. Only your own conversations that still exist are listed. The first page carries total, the number of questions in the window; follow nextCursor for the next page. Pass a question’s chatId to chat to follow up on it.'
        : `List the questions the person running the workflow asked Sim between startDate (inclusive, 7 days before endDate by default) and endDate (exclusive, now by default; at most 92 days apart), newest first unless sortBy is oldest: the Assistant, agent chats, the Slack app and Search MCP chat. Each carries its time, a link to the conversation and, with includeAnswers, the start of the answer. Only their own conversations that still exist are listed. The first page carries total, the number of questions in the window; follow nextCursor for the next page.${RUN_LOGS}`,
  },
  search_experts: {
    label: 'Search Experts',
    inputSchema: searchExpertsMcpSchema,
    modelInputPaths: ['query', 'source', 'startDate', 'endDate', 'department', 'location'],
    requires: 'person',
    description: ({ surface, offers }): string => {
      const base =
        surface === 'mcp'
          ? SEARCH_EXPERTS_DESCRIPTION
          : SEARCH_EXPERTS_DESCRIPTION.replace(
              'items you can read',
              'items the person running the workflow can read'
            )
              .replace('your own access', 'their own access')
              .replace('read_document', nameOn(surface, 'read_document'))
      const reportingLine = offers('search_people')
        ? ` ${expertReportingLineHint(nameOn(surface, 'search_people'))}`
        : ''
      return `${base}${reportingLine}${surface === 'workflow' ? RUN_LOGS : ''}`
    },
  },
  list_my_activity: {
    label: 'List My Activity',
    inputSchema: listMyActivityMcpSchema,
    modelInputPaths: [],
    requires: 'person',
    description: ({ surface }): string => {
      const [who, they, their] =
        surface === 'mcp'
          ? ['you', 'you', 'your']
          : ['the person running the workflow', 'they', 'their']
      return `List what ${who} did across ${their} connected sources in a date window, always newest first, each at its activity time: Slack messages and Gmail mail ${they} sent (replied when the message answers another), Google Calendar meetings ${they} organized or accepted (attended), Jira issues ${they} created or that were assigned to ${surface === 'mcp' ? 'you' : 'them'}, Confluence pages ${they} created or edited and comments ${they} wrote, GitHub issues and pull requests ${they} opened (created) and commits ${they} authored (committed), GitLab issues and merge requests ${they} opened, changed, approved or commented on and commits ${they} pushed, Linear issues ${they} created, Google Drive files ${they} created or edited, and the GitHub issues and pull requests ${they} take part in, such as by being assigned, reviewing or commenting, and the Linear issues assigned to ${surface === 'mcp' ? 'you' : 'them'} (involved, at the item’s last update, which may be someone else’s). Use it for standups, weekly reports and open action items. Defaults to the last 7 days; the window spans at most 92 days. Each item has a documentId for ${nameOn(surface, 'read_document')} and, when available, a citationUrl to cite. While nextCursor is present, call again with it and the same startDate, endDate and source (topK may change): pages continue without gaps, though a source that failed and recovers on a later page can return entries older than that page. sources reports every source: not_connected and reconnect carry connect.url, where ${they} connect that account. unsupported names connected sources this listing does not cover; search those for the same dates with the filters each supports. For a colleague’s activity, use ${nameOn(surface, 'search')} with involving.${surface === 'workflow' ? RUN_LOGS : ''}`
    },
  },
} as const satisfies Record<OrganizationToolName, OrganizationToolEntry>

/** The block's operations, one per tool. */
export const ORGANIZATION_SEARCH_OPERATIONS = ORGANIZATION_TOOL_NAMES.map((name) => ({
  id: name,
  label: ORGANIZATION_TOOL_CATALOG[name].label,
}))

/** The internal tool that runs an operation. */
export type OrganizationSearchToolId = `organization_${OrganizationToolName}`

/** The MCP tool's title: its block label in sentence case, such as `Read document`. */
export function organizationToolTitle(name: OrganizationToolName): string {
  const { label } = ORGANIZATION_TOOL_CATALOG[name]
  return label.charAt(0) + label.slice(1).toLowerCase()
}

/** The tool an operation runs. */
export function organizationSearchToolId(
  operation: OrganizationToolName
): OrganizationSearchToolId {
  return `organization_${operation}`
}

/** Every operation's tool, for the block's tool access and the internal tool registry. */
export const ORGANIZATION_SEARCH_TOOL_IDS = ORGANIZATION_TOOL_NAMES.map(organizationSearchToolId)

/** The tool an internal tool id runs, or none for an id that names no organization tool. */
export function organizationToolNameForId(toolId: string): OrganizationToolName | undefined {
  return ORGANIZATION_TOOL_NAMES.find((name) => organizationSearchToolId(name) === toolId)
}
