import { OrganizationSearchIcon } from '@/components/icons'
import {
  ORGANIZATION_SEARCH_OPERATIONS,
  ORGANIZATION_SEARCH_TOOL_IDS,
  organizationSearchToolId,
} from '@/lib/internal/organization-search/catalog'
import type { BlockConfig } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  parseOptionalJsonInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'

const OPERATION_IDS = new Set<string>(ORGANIZATION_SEARCH_OPERATIONS.map(({ id }) => id))

/** Organization Search: the Search MCP tools as one workflow block, run as the run's person. */
export const OrganizationBlock: BlockConfig = {
  type: 'organization',
  name: 'Organization Search',
  description:
    'Search your organization’s sources and people directory, find who knows a topic, and list your own chat history and activity',
  longDescription:
    'Search the organization’s connected sources through their live APIs, read the documents they return, look people up in the People directory, find who knows a topic with Search Experts, list your own questions to Sim over a date window, and list what you did across your connected sources. Every operation runs as the person who started the run, within their own access. When your own Slack bot starts the run, that is the person who mentioned or messaged the bot, once they have connected their Slack account to Sim. When a deployed chat with SSO access starts the run, that is the signed-in visitor, if their email is verified and they belong to the organization. A run without a person, such as a schedule, fails instead of borrowing anyone’s access. Results are returned to the workflow and appear in its run logs, which other workspace members can read.',
  bestPractices: `
  - Use Search to find candidates, then Read Document with a returned documentId when the passage is not enough.
  - Search People covers only this organization's people; use Search for customers, vendors, and other outside contacts.
  - Search Experts finds who knows a topic, ranked by what people did on matching items; use Search People to look someone up by name or role.
  - List My Activity covers only the run's person's own activity, newest first; use Search with involving to find what a colleague did.
  - In a workflow your own Slack bot starts, this searches as the person who mentioned the bot or sent it a direct message. They must have connected their Slack account to Sim, and the bot needs permission to read message history where they asked. Other channel messages, reactions, buttons and slash commands have no person to search as.
  - In a deployed chat, this searches as the signed-in visitor only when the chat's access is SSO. Public, password and email chats have no person to search as.
  - Runs started by a schedule, any other webhook, or a workspace API key have no person to search as, and fail; so does a run resumed by someone other than the person who started it, or a Slack or deployed chat run anyone resumed by hand.
  - Results are returned to the workflow and appear in its run logs, which other workspace members can read. Pass on only what the workflow needs.
  `,
  bgColor: '#2563EB',
  icon: OrganizationSearchIcon,
  canvasPresentation: {
    defaultTitle: 'Organization Search',
    sentences: {
      byOperation: {
        search: [
          'Search organization sources',
          { text: 'for', field: 'query' },
          { text: 'in', field: 'source' },
        ],
        read_document: [{ text: 'Read', field: 'documentId', core: true }],
        search_people: [
          'Find people',
          { text: 'matching', field: 'query' },
          { text: ', counted by', field: 'groupBy' },
          { text: ', changed since', field: 'changedSince' },
        ],
        list_my_chat_history: [
          'List my questions to Sim',
          { text: 'since', field: 'historyStartDate' },
        ],
        list_my_activity: ['List my activity', { text: 'in', field: 'source' }],
        search_experts: ['Find experts', { text: 'on', field: 'query' }],
      },
    },
  },
  category: 'blocks',
  docsLink: 'https://docs.sim.ai/integrations/organization',
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [...ORGANIZATION_SEARCH_OPERATIONS],
      value: () => 'search',
    },
    {
      id: 'query',
      title: 'Query',
      type: 'long-input',
      placeholder: 'What to look for',
      condition: { field: 'operation', value: ['search', 'search_people', 'search_experts'] },
    },
    {
      id: 'source',
      title: 'Source',
      type: 'short-input',
      placeholder: 'slack, jira, confluence, google_drive, gitlab…',
      condition: { field: 'operation', value: ['search', 'list_my_activity', 'search_experts'] },
      mode: 'advanced',
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: '2026-01-01T00:00:00-08:00 (inclusive)',
      condition: { field: 'operation', value: ['search', 'list_my_activity', 'search_experts'] },
      mode: 'advanced',
    },
    {
      id: 'endDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: '2026-02-01T00:00:00-08:00 (exclusive)',
      condition: { field: 'operation', value: ['search', 'list_my_activity', 'search_experts'] },
      mode: 'advanced',
    },
    {
      id: 'historyStartDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: '7 days before End Date, or an inclusive ISO datetime',
      condition: { field: 'operation', value: 'list_my_chat_history' },
    },
    {
      id: 'historyEndDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: 'Now, or an exclusive ISO datetime',
      condition: { field: 'operation', value: 'list_my_chat_history' },
    },
    {
      id: 'historyCursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'nextCursor from the previous page',
      condition: { field: 'operation', value: 'list_my_chat_history' },
      mode: 'advanced',
    },
    {
      id: 'historySortBy',
      title: 'Order',
      type: 'dropdown',
      options: [
        { label: 'Newest first', id: 'newest' },
        { label: 'Oldest first', id: 'oldest' },
      ],
      value: () => 'newest',
      condition: { field: 'operation', value: 'list_my_chat_history' },
      mode: 'advanced',
    },
    {
      id: 'includeAnswers',
      title: 'Include Answers',
      type: 'switch',
      condition: { field: 'operation', value: 'list_my_chat_history' },
    },
    {
      id: 'modifiedAfter',
      title: 'Modified After',
      type: 'short-input',
      placeholder: '2026-01-01T00:00:00Z',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'modifiedBefore',
      title: 'Modified Before',
      type: 'short-input',
      placeholder: '2026-02-01T00:00:00Z',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'searchDocumentIds',
      title: 'Only Documents',
      type: 'long-input',
      placeholder: 'documentIds from an earlier search, one per line',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'sortBy',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Relevance', id: 'relevance' },
        { label: 'Newest', id: 'newest' },
        { label: 'Oldest', id: 'oldest' },
      ],
      value: () => 'relevance',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'involving',
      title: 'Involving',
      type: 'short-input',
      placeholder: '"me" or a colleague’s email',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'nativeQueries',
      title: 'Native Queries',
      type: 'code',
      language: 'json',
      placeholder:
        '[{ "provider": "jira", "accountId": "…", "query": "project = ENG", "cursor": "…" }]',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'topK',
      title: 'Max Results',
      type: 'short-input',
      placeholder:
        'Search: 30 across sources, 20 for one source; experts: 10; activity and chat history: 50',
      condition: {
        field: 'operation',
        value: ['search', 'list_my_chat_history', 'list_my_activity', 'search_experts'],
      },
      mode: 'advanced',
    },
    {
      id: 'documentId',
      title: 'Document',
      type: 'short-input',
      placeholder: 'A documentId from Search, or a link to the item',
      condition: { field: 'operation', value: 'read_document' },
    },
    {
      id: 'documentIds',
      title: 'Documents',
      type: 'long-input',
      placeholder: 'Up to 10 documentIds or links, one per line, read together instead of Document',
      condition: { field: 'operation', value: 'read_document' },
      mode: 'advanced',
    },
    {
      id: 'startChunkIndex',
      title: 'Start Chunk Index',
      type: 'short-input',
      placeholder: 'next.startChunkIndex from a previous read',
      condition: { field: 'operation', value: 'read_document' },
      mode: 'advanced',
    },
    {
      id: 'startOffset',
      title: 'Start Offset',
      type: 'short-input',
      placeholder: 'next.startOffset from a previous read',
      condition: { field: 'operation', value: 'read_document' },
      mode: 'advanced',
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Part of a name',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'An exact email address',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'title',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Part of a job title',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'department',
      title: 'Department',
      type: 'short-input',
      placeholder: 'Part of a department',
      condition: { field: 'operation', value: ['search_people', 'search_experts'] },
      mode: 'advanced',
    },
    {
      id: 'location',
      title: 'Location',
      type: 'short-input',
      placeholder: 'Part of a location',
      condition: { field: 'operation', value: ['search_people', 'search_experts'] },
      mode: 'advanced',
    },
    {
      id: 'costCenter',
      title: 'Cost Center',
      type: 'short-input',
      placeholder: 'Part of a cost center',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'division',
      title: 'Division',
      type: 'short-input',
      placeholder: 'Part of a division',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'employeeType',
      title: 'Employee Type',
      type: 'short-input',
      placeholder: 'An employee type, such as Contractor',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'managerPersonId',
      title: 'Manager Person ID',
      type: 'short-input',
      placeholder: 'A personId, to list their direct reports',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'underPersonId',
      title: 'Under Person ID',
      type: 'short-input',
      placeholder: 'A personId, to list everyone under them',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'startedAfter',
      title: 'Started On or After',
      type: 'short-input',
      placeholder: '2026-01-01',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'startedBefore',
      title: 'Started On or Before',
      type: 'short-input',
      placeholder: '2026-03-31',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'groupBy',
      title: 'Count By',
      type: 'dropdown',
      options: [
        { label: 'None', id: '' },
        { label: 'Department', id: 'department' },
        { label: 'Division', id: 'division' },
        { label: 'Cost Center', id: 'costCenter' },
        { label: 'Employee Type', id: 'employeeType' },
        { label: 'Location', id: 'location' },
        { label: 'Time Zone', id: 'timezone' },
        { label: 'Manager', id: 'manager' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'changedSince',
      title: 'Changed Since',
      type: 'short-input',
      placeholder: 'An ISO datetime, such as 2026-12-01T00:00:00Z, to list changes since then',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'changeKinds',
      title: 'Change Kinds',
      type: 'dropdown',
      multiSelect: true,
      options: [
        { label: 'Joined', id: 'joined' },
        { label: 'Changed', id: 'changed' },
      ],
      placeholder: 'All changes',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'personId',
      title: 'Person ID',
      type: 'short-input',
      placeholder: 'A personId from an earlier result',
      condition: { field: 'operation', value: 'search_people' },
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'nextCursor from the previous page',
      condition: { field: 'operation', value: ['search_people', 'list_my_activity'] },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [...ORGANIZATION_SEARCH_TOOL_IDS],
    config: {
      tool: (params) => organizationSearchToolId(params.operation || 'search'),
      params: (params, context) => {
        const operation = mapperOperation(params, context) || 'search'
        if (!OPERATION_IDS.has(operation))
          throw new Error(`Unsupported Organization Search operation: ${operation}`)
        if (operation === 'read_document' && !params.documentId === !params.documentIds)
          throw new Error('Read Document needs either a Document or a list of Documents')
        return {
          ...params,
          ...(operation === 'list_my_chat_history'
            ? {
                startDate: blockFieldOrToolArg(context, params.historyStartDate, params.startDate),
                endDate: blockFieldOrToolArg(context, params.historyEndDate, params.endDate),
                cursor: blockFieldOrToolArg(context, params.historyCursor, params.cursor),
                sortBy: blockFieldOrToolArg(context, params.historySortBy, params.sortBy),
              }
            : {}),
          ...(operation === 'search'
            ? {
                documentIds: blockFieldOrToolArg(
                  context,
                  params.searchDocumentIds,
                  params.documentIds
                ),
              }
            : {}),
          topK: parseOptionalNumberInput(params.topK, 'Max Results'),
          nativeQueries: parseOptionalJsonInput(params.nativeQueries, 'Native Queries'),
          startChunkIndex: parseOptionalNumberInput(params.startChunkIndex, 'Start Chunk Index'),
          startOffset: parseOptionalNumberInput(params.startOffset, 'Start Offset'),
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    query: { type: 'string', description: 'Search terms, or words from a person’s profile' },
    source: { type: 'string', description: 'Only this source' },
    startDate: { type: 'string', description: 'Inclusive lower date bound (ISO datetime)' },
    endDate: { type: 'string', description: 'Exclusive upper date bound (ISO datetime)' },
    sortBy: { type: 'string', description: 'relevance, newest, or oldest' },
    involving: { type: 'string', description: '"me" or a colleague’s email' },
    nativeQueries: {
      type: 'json',
      description: 'Provider-language queries and continuation cursors',
    },
    topK: { type: 'number', description: 'Maximum results' },
    modifiedAfter: { type: 'string', description: 'Only documents modified after (ISO datetime)' },
    modifiedBefore: {
      type: 'string',
      description: 'Only documents modified before (ISO datetime)',
    },
    searchDocumentIds: { type: 'string', description: 'Search only these documentIds' },
    documentId: { type: 'string', description: 'Document to read' },
    documentIds: { type: 'string', description: 'Documents to read together' },
    startChunkIndex: { type: 'number', description: 'Chunk to continue reading from' },
    startOffset: { type: 'number', description: 'Where to continue reading' },
    name: { type: 'string', description: 'Search People: part of a name' },
    email: { type: 'string', description: 'Search People: an exact email address' },
    title: { type: 'string', description: 'Search People: part of a job title' },
    department: { type: 'string', description: 'Search People: part of a department' },
    location: { type: 'string', description: 'Search People: part of a location' },
    costCenter: { type: 'string', description: 'Search People: part of a cost center' },
    division: { type: 'string', description: 'Search People: part of a division' },
    employeeType: { type: 'string', description: 'Search People: this employee type' },
    managerPersonId: { type: 'string', description: 'Search People: list this person’s reports' },
    underPersonId: {
      type: 'string',
      description: 'Search People: list everyone under this person at any depth',
    },
    startedAfter: {
      type: 'string',
      description: 'Search People: only people who started on or after this date (YYYY-MM-DD)',
    },
    startedBefore: {
      type: 'string',
      description: 'Search People: only people who started on or before this date (YYYY-MM-DD)',
    },
    groupBy: {
      type: 'string',
      description:
        'Search People: count people by this field or by manager instead of listing them',
    },
    changedSince: {
      type: 'string',
      description: 'Search People: list directory changes since this ISO datetime',
    },
    changeKinds: { type: 'array', description: 'Search People: only these kinds of change' },
    personId: { type: 'string', description: 'Person to show with their reporting line' },
    cursor: { type: 'string', description: 'Next page of a people search or activity listing' },
    historyCursor: { type: 'string', description: 'Chat history: next page of the same window' },
    historySortBy: { type: 'string', description: 'Chat history: newest or oldest first' },
    historyStartDate: {
      type: 'string',
      description: 'Chat history: inclusive start (ISO datetime)',
    },
    historyEndDate: { type: 'string', description: 'Chat history: exclusive end (ISO datetime)' },
    includeAnswers: { type: 'boolean', description: 'Chat history: add the start of each answer' },
  },
  outputs: {
    results: { type: 'array', description: 'Search: matching documents with passages' },
    retrieval: { type: 'json', description: 'Search: whether retrieval was complete' },
    live: { type: 'json', description: 'Search: per-account status and cursors' },
    documentId: { type: 'string', description: 'Read Document: the document read' },
    title: { type: 'string', description: 'Read Document: document title' },
    citationUrl: { type: 'string', description: 'Read Document: link to the document' },
    chunks: { type: 'array', description: 'Read Document: the text read' },
    hasMore: { type: 'boolean', description: 'Read Document: whether more remains' },
    next: { type: 'json', description: 'Read Document: where to continue' },
    documents: {
      type: 'array',
      description: 'Read Document: each document of a multi-document read, or its error',
    },
    people: { type: 'array', description: 'Search People: matching people' },
    person: { type: 'json', description: 'Search People: the one matching person' },
    changes: {
      type: 'array',
      description: 'Search People: directory changes since Changed Since, newest first',
    },
    counts: {
      type: 'json',
      description: 'Search People: the number of directory changes of each kind',
    },
    groups: {
      type: 'array',
      description: 'Search People with Count By: each value and its count, largest first',
      items: {
        type: 'json',
        properties: {
          value: { type: 'string', description: 'The value, in its most common spelling' },
          count: { type: 'number', description: 'People with this value' },
          personId: { type: 'string', description: 'Count By Manager: the manager’s personId' },
        },
      },
    },
    unset: { type: 'number', description: 'Search People with Count By: people with no value' },
    other: {
      type: 'json',
      description: 'Search People with Count By: values past the first 50, and their people',
      properties: {
        values: { type: 'number', description: 'Values past the first 50' },
        people: { type: 'number', description: 'People with those values' },
      },
    },
    withoutStartDate: {
      type: 'number',
      description: 'Search People with start dates: people left out for having no start date',
    },
    nextCursor: {
      type: 'string',
      description:
        'Search People, List My Chat History or List My Activity: cursor for the next page',
    },
    questions: {
      type: 'array',
      description: 'List My Chat History: the person’s own questions, newest first by default',
    },
    total: {
      type: 'number',
      description:
        'List My Chat History: questions in the window, on the first page only; Search People with Count By: people matching',
    },
    note: { type: 'string', description: 'Search People and Search Experts: guidance' },
    window: {
      type: 'json',
      description: 'List My Chat History and List My Activity: the window read',
    },
    items: { type: 'array', description: 'List My Activity: activity entries, newest first' },
    coverage: {
      type: 'string',
      description: 'List My Activity and Search Experts: complete or partial',
    },
    sources: {
      type: 'array',
      description:
        'List My Activity and Search Experts: each source’s status and where to connect it',
    },
    experts: { type: 'array', description: 'Search Experts: ranked experts with evidence' },
    otherContributors: {
      type: 'array',
      description: 'Search Experts: strong contributors outside the directory',
    },
    unsupported: {
      type: 'json',
      description: 'List My Activity: connected sources the listing does not cover',
    },
  },
}
