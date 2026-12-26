import { toBooleanFromInput } from '@sim/utils/coerce'
import { RoamIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  isToolCall,
  mapperOperation,
  noChangeOptionsUnless,
  parseOptionalNumberInput,
} from '@/blocks/utils'

const DATE_SEARCH_OPERATIONS = ['roam_search_meetings', 'roam_search_chat']
const TIME_RANGE_OPERATIONS = ['roam_list_meetings', 'roam_get_chat_history']
const PAGED_OPERATIONS = ['roam_list_meetings', 'roam_search_chat', 'roam_get_chat_history']
const MEETING_ID_OPERATIONS = ['roam_get_meeting', 'roam_get_transcript']
const CHAT_DESTINATION_OPERATIONS = ['roam_get_chat_history', 'roam_send_message']
const MEETING_LINK_OPERATIONS = ['roam_create_meeting_link', 'roam_update_meeting_link']

const DATE_WAND = {
  enabled: true,
  prompt:
    'Generate a date in YYYY-MM-DD format. Return ONLY the date - no explanations, no extra text.',
  generationType: 'timestamp',
} as const

const TIMESTAMP_WAND = {
  enabled: true,
  prompt:
    'Generate an RFC 3339 timestamp, e.g. 2026-01-15T09:00:00Z. Return ONLY the timestamp - no explanations, no extra text.',
  generationType: 'timestamp',
} as const

export const RoamBlock: BlockConfig = {
  type: 'roam',
  name: 'Roam',
  description: 'Search Roam meetings and chat, read transcripts, and post messages',
  longDescription:
    'Integrate Roam, the virtual office for teams, into your workflow. Search and list meetings, read their AI summaries, action items, and transcripts, search chat and read chat history, post messages to chats, groups, and DMs, create calendar events with a Roam meeting link, and create or update meeting links. Connects with a Roam personal access token.',
  docsLink: 'https://docs.sim.ai/integrations/roam',
  category: 'tools',
  integrationType: IntegrationType.Communication,
  bgColor: '#1E1D24',
  icon: RoamIcon,
  authMode: AuthMode.OAuth,
  canvasPresentation: {
    defaultTitle: 'Roam',
    sentences: {
      byOperation: {
        roam_search_meetings: [{ text: 'Search meetings for', field: 'query', core: true }],
        roam_list_meetings: ['List meetings', { text: ', started after', field: 'after' }],
        roam_get_meeting: [{ text: 'Read', field: 'meetingId', core: true }],
        roam_get_transcript: [{ text: 'Read transcript of', field: 'meetingId', core: true }],
        roam_search_chat: ['Search chat messages', { text: 'for', field: 'query' }],
        roam_get_chat_history: [
          { text: 'Read messages in', field: ['chatId', 'groupId', 'userIds'], core: true },
        ],
        roam_send_message: [
          { text: 'Send', field: 'text', core: true },
          { text: 'to', field: ['chatId', 'groupId', 'userIds'], core: true },
        ],
        roam_create_calendar_event: [
          { text: 'Schedule', field: 'title', core: true },
          { text: 'at', field: 'start' },
        ],
        roam_create_meeting_link: ['Create a meeting link', { text: 'named', field: 'name' }],
        roam_update_meeting_link: [
          { text: 'Update', field: 'meetingLinkId', core: true },
          { text: 'as', field: 'name' },
        ],
      },
    },
  },

  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Search Meetings', id: 'roam_search_meetings' },
        { label: 'List Meetings', id: 'roam_list_meetings' },
        { label: 'Get Meeting', id: 'roam_get_meeting' },
        { label: 'Get Meeting Transcript', id: 'roam_get_transcript' },
        { label: 'Search Chat', id: 'roam_search_chat' },
        { label: 'Get Chat History', id: 'roam_get_chat_history' },
        { label: 'Send Message', id: 'roam_send_message' },
        { label: 'Create Calendar Event', id: 'roam_create_calendar_event' },
        { label: 'Create Meeting Link', id: 'roam_create_meeting_link' },
        { label: 'Update Meeting Link', id: 'roam_update_meeting_link' },
      ],
      value: () => 'roam_search_meetings',
    },
    {
      id: 'credential',
      title: 'Roam Account',
      type: 'oauth-input',
      serviceId: 'roam',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Roam credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Roam Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      condition: { field: 'operation', value: DATE_SEARCH_OPERATIONS },
      required: { field: 'operation', value: 'roam_search_meetings' },
      placeholder: 'e.g., pricing decision for the Q3 launch',
      canvasNoun: 'a query',
    },
    {
      id: 'meetingId',
      title: 'Meeting ID',
      type: 'short-input',
      condition: { field: 'operation', value: MEETING_ID_OPERATIONS },
      required: { field: 'operation', value: MEETING_ID_OPERATIONS },
      placeholder: 'e.g., a1b2c3d4-e5f6-7890-abcd-ef1234567890',
      canvasNoun: 'a meeting',
    },
    {
      id: 'chatId',
      title: 'Chat ID',
      type: 'short-input',
      condition: { field: 'operation', value: CHAT_DESTINATION_OPERATIONS },
      placeholder: 'Chat UUID (or use Group ID or User IDs)',
      description: 'Give exactly one of Chat ID, Group ID, or User IDs.',
      canvasNoun: 'a chat',
    },
    {
      id: 'groupId',
      title: 'Group ID',
      type: 'short-input',
      condition: { field: 'operation', value: CHAT_DESTINATION_OPERATIONS },
      placeholder: 'Group UUID (or use Chat ID or User IDs)',
      canvasNoun: 'a group',
    },
    {
      id: 'userIds',
      title: 'User IDs',
      type: 'short-input',
      condition: { field: 'operation', value: CHAT_DESTINATION_OPERATIONS },
      placeholder: 'Comma-separated user UUIDs for a DM',
      canvasNoun: 'a DM',
    },
    {
      id: 'text',
      title: 'Message',
      type: 'long-input',
      condition: { field: 'operation', value: 'roam_send_message' },
      required: { field: 'operation', value: 'roam_send_message' },
      placeholder: 'Markdown message; mention people with <@USER_ID>',
    },
    {
      id: 'title',
      title: 'Event Title',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_create_calendar_event' },
      required: { field: 'operation', value: 'roam_create_calendar_event' },
      placeholder: 'e.g., Q3 planning',
      canvasNoun: 'an event',
    },
    {
      id: 'meetingLinkId',
      title: 'Meeting Link ID',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_update_meeting_link' },
      required: { field: 'operation', value: 'roam_update_meeting_link' },
      placeholder: 'e.g., a1b2c3d4-e5f6-7890-abcd-ef1234567890',
      canvasNoun: 'a meeting link',
    },
    {
      id: 'name',
      title: 'Meeting Name',
      type: 'short-input',
      condition: { field: 'operation', value: MEETING_LINK_OPERATIONS },
      required: { field: 'operation', value: MEETING_LINK_OPERATIONS },
      placeholder: 'e.g., Customer onboarding call',
    },
    {
      id: 'start',
      title: 'Start Time',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: ['roam_create_calendar_event', ...MEETING_LINK_OPERATIONS],
      },
      required: { field: 'operation', value: 'roam_create_calendar_event' },
      placeholder: '2026-01-15T09:00:00Z',
      wandConfig: TIMESTAMP_WAND,
    },
    {
      id: 'end',
      title: 'End Time',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: ['roam_create_calendar_event', ...MEETING_LINK_OPERATIONS],
      },
      required: { field: 'operation', value: 'roam_create_calendar_event' },
      placeholder: '2026-01-15T09:30:00Z',
      wandConfig: TIMESTAMP_WAND,
    },
    {
      id: 'attendees',
      title: 'Attendees',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_create_calendar_event' },
      placeholder: 'Comma-separated emails, e.g., sam@example.com',
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      condition: { field: 'operation', value: 'roam_create_calendar_event' },
      placeholder: 'Agenda or notes for the event',
      mode: 'advanced',
    },
    {
      id: 'timeZone',
      title: 'Time Zone',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_create_calendar_event' },
      placeholder: 'e.g., America/New_York (defaults to UTC)',
      mode: 'advanced',
    },
    {
      id: 'allDay',
      title: 'All-Day Event',
      type: 'switch',
      condition: { field: 'operation', value: 'roam_create_calendar_event' },
      defaultValue: false,
      mode: 'advanced',
    },
    {
      id: 'rrule',
      title: 'Recurrence Rule',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_create_calendar_event' },
      placeholder: 'e.g., FREQ=WEEKLY;COUNT=10 (needs a time zone)',
      mode: 'advanced',
    },
    {
      id: 'host',
      title: 'Host Email',
      type: 'short-input',
      condition: {
        field: 'operation',
        value: ['roam_create_calendar_event', ...MEETING_LINK_OPERATIONS],
      },
      placeholder: 'Defaults to the token owner',
      mode: 'advanced',
    },
    {
      id: 'requireUnconfirmedEmail',
      title: 'Require Guests to Verify Email',
      type: 'dropdown',
      condition: { field: 'operation', value: MEETING_LINK_OPERATIONS },
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['roam_create_meeting_link'],
        [
          { label: 'No', id: 'false' },
          { label: 'Yes', id: 'true' },
        ]
      ),
      mode: 'advanced',
    },
    {
      id: 'threadTimestamp',
      title: 'Thread Timestamp',
      type: 'short-input',
      condition: { field: 'operation', value: CHAT_DESTINATION_OPERATIONS },
      placeholder: 'Parent message timestamp in microseconds',
      mode: 'advanced',
    },
    {
      id: 'sendAt',
      title: 'Send At',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_send_message' },
      placeholder: 'On a 15-minute UTC boundary, e.g., 2026-01-15T09:15:00Z',
      mode: 'advanced',
      wandConfig: TIMESTAMP_WAND,
    },
    {
      id: 'groupNames',
      title: 'In Groups',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_search_chat' },
      placeholder: 'Comma-separated group names',
      mode: 'advanced',
    },
    {
      id: 'fromEmails',
      title: 'From',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_search_chat' },
      placeholder: 'Comma-separated sender emails',
      mode: 'advanced',
    },
    {
      id: 'withEmails',
      title: 'With',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_search_chat' },
      placeholder: 'Comma-separated emails of chat members',
      mode: 'advanced',
    },
    {
      id: 'chatTypes',
      title: 'Chat Types',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_search_chat' },
      placeholder: 'channel, teamRoam, address (defaults to all)',
      mode: 'advanced',
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'dropdown',
      condition: { field: 'operation', value: 'roam_search_chat' },
      options: [
        { label: 'Most relevant', id: 'relevant' },
        { label: 'Most recent', id: 'recent' },
      ],
      value: () => 'relevant',
      mode: 'advanced',
    },
    {
      id: 'afterDate',
      title: 'After Date',
      type: 'short-input',
      condition: { field: 'operation', value: DATE_SEARCH_OPERATIONS },
      placeholder: '2026-01-01',
      mode: 'advanced',
      wandConfig: DATE_WAND,
    },
    {
      id: 'beforeDate',
      title: 'Before Date',
      type: 'short-input',
      condition: { field: 'operation', value: DATE_SEARCH_OPERATIONS },
      placeholder: '2026-01-31',
      mode: 'advanced',
      wandConfig: DATE_WAND,
    },
    {
      id: 'timezone',
      title: 'Time Zone',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_search_meetings' },
      placeholder: 'e.g., America/New_York',
      mode: 'advanced',
    },
    {
      id: 'after',
      title: 'After',
      type: 'short-input',
      condition: { field: 'operation', value: TIME_RANGE_OPERATIONS },
      placeholder: '2026-01-01T00:00:00Z',
      mode: 'advanced',
      wandConfig: TIMESTAMP_WAND,
    },
    {
      id: 'before',
      title: 'Before',
      type: 'short-input',
      condition: { field: 'operation', value: TIME_RANGE_OPERATIONS },
      placeholder: '2026-01-31T00:00:00Z',
      mode: 'advanced',
      wandConfig: TIMESTAMP_WAND,
    },
    {
      id: 'ascending',
      title: 'Oldest First',
      type: 'switch',
      condition: { field: 'operation', value: 'roam_get_chat_history' },
      defaultValue: false,
      mode: 'advanced',
    },
    {
      id: 'expand',
      title: 'Include',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_list_meetings' },
      placeholder: 'summary, actionItems, chapters',
      mode: 'advanced',
    },
    {
      id: 'maxParticipants',
      title: 'Max Participants',
      type: 'short-input',
      condition: { field: 'operation', value: 'roam_get_meeting' },
      placeholder: 'Defaults to 10',
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      placeholder: 'Results per page (defaults to 10)',
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      placeholder: 'Next cursor from a previous run',
      mode: 'advanced',
    },
  ],

  tools: {
    access: [
      'roam_search_meetings',
      'roam_list_meetings',
      'roam_get_meeting',
      'roam_get_transcript',
      'roam_search_chat',
      'roam_get_chat_history',
      'roam_send_message',
      'roam_create_calendar_event',
      'roam_create_meeting_link',
      'roam_update_meeting_link',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const searchesByDate = DATE_SEARCH_OPERATIONS.includes(operation)
        const ascending = toBooleanFromInput(params.ascending)
        return {
          after: searchesByDate
            ? blockFieldOrToolArg(context, params.afterDate, params.after)
            : params.after,
          before: searchesByDate
            ? blockFieldOrToolArg(context, params.beforeDate, params.before)
            : params.before,
          limit: parseOptionalNumberInput(params.limit, 'Limit', { integer: true, min: 1 }),
          maxParticipants: parseOptionalNumberInput(params.maxParticipants, 'Max Participants', {
            integer: true,
            min: 1,
          }),
          threadTimestamp: parseOptionalNumberInput(params.threadTimestamp, 'Thread Timestamp', {
            integer: true,
          }),
          // An agent's false means newest first. The canvas switch is off by default, which means
          // Roam's own default order.
          ascending: isToolCall(context) || ascending === true ? ascending : undefined,
          allDay: toBooleanFromInput(params.allDay),
        }
      },
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Roam personal access token credential' },
    query: { type: 'string', description: 'Search query' },
    meetingId: { type: 'string', description: 'Meeting ID' },
    chatId: { type: 'string', description: 'Chat ID' },
    groupId: { type: 'string', description: 'Group ID' },
    userIds: { type: 'string', description: 'Comma-separated user IDs of a DM' },
    text: { type: 'string', description: 'Message text (markdown)' },
    title: { type: 'string', description: 'Calendar event title' },
    meetingLinkId: { type: 'string', description: 'Meeting link ID' },
    name: { type: 'string', description: 'Meeting name' },
    start: { type: 'string', description: 'Start time (RFC 3339)' },
    end: { type: 'string', description: 'End time (RFC 3339)' },
    attendees: { type: 'string', description: 'Comma-separated attendee emails' },
    description: { type: 'string', description: 'Calendar event description' },
    timeZone: { type: 'string', description: 'IANA time zone for the event' },
    allDay: { type: 'boolean', description: 'Whether the event is all day' },
    rrule: { type: 'string', description: 'Recurrence rule' },
    host: { type: 'string', description: 'Host email' },
    requireUnconfirmedEmail: {
      type: 'boolean',
      description: 'Whether guests must verify their email',
    },
    threadTimestamp: { type: 'number', description: 'Thread parent timestamp (microseconds)' },
    sendAt: { type: 'string', description: 'When to send a scheduled message (RFC 3339)' },
    groupNames: { type: 'string', description: 'Comma-separated group names to search in' },
    fromEmails: { type: 'string', description: 'Comma-separated sender emails' },
    withEmails: { type: 'string', description: 'Comma-separated chat member emails' },
    chatTypes: { type: 'string', description: 'Comma-separated chat types' },
    sort: { type: 'string', description: 'Search sort order' },
    afterDate: { type: 'string', description: 'Search start date (YYYY-MM-DD)' },
    beforeDate: { type: 'string', description: 'Search end date (YYYY-MM-DD)' },
    timezone: { type: 'string', description: 'Time zone for search dates' },
    after: { type: 'string', description: 'Start of the time range' },
    before: { type: 'string', description: 'End of the time range' },
    ascending: { type: 'boolean', description: 'Read oldest messages first' },
    expand: { type: 'string', description: 'Meeting fields to include' },
    maxParticipants: { type: 'number', description: 'Maximum participants to include' },
    limit: { type: 'number', description: 'Results per page' },
    cursor: { type: 'string', description: 'Pagination cursor' },
  },

  outputs: {
    results: {
      type: 'array',
      description:
        'Meeting search results (meetingId, meetingName, meetingDate, participants, highlightedSummary, highlightedTranscript)',
    },
    inferredQuery: { type: 'string', description: 'The search query as Roam refined it' },
    inferredFilter: {
      type: 'json',
      description: 'Filters Roam inferred from the query (after, before, attendees)',
    },
    meetings: {
      type: 'array',
      description:
        'Meetings (id, title, subtitle, start, participantCount, hasVideo, videoStatus, host, summary, actionItems, chapters)',
    },
    meeting: {
      type: 'json',
      description:
        'Meeting (id, title, subtitle, start, end, participantCount, hasVideo, videoStatus, host, participants, participantsOmitted, summary, actionItems, chapters)',
    },
    meetingId: { type: 'string', description: 'ID of the transcribed meeting' },
    cues: {
      type: 'array',
      description: 'Transcript cues (speakerId, text, start, end in milliseconds)',
    },
    transcript: { type: 'string', description: 'Transcript text, one cue per line' },
    messages: {
      type: 'array',
      description:
        'Chat messages (userId, userType, chatId, timestamp, threadTimestamp, text, contentType, replyCount, mentions, items, voice, poll, sender)',
    },
    nextCursor: { type: 'string', description: 'Cursor for the next page' },
    chatId: { type: 'string', description: 'Chat ID' },
    threadTimestamp: { type: 'number', description: 'Thread timestamp' },
    timestamp: { type: 'number', description: 'Timestamp of the posted message' },
    scheduledMessageId: { type: 'string', description: 'ID of the scheduled message' },
    sendAt: { type: 'string', description: 'When the scheduled message will be sent' },
    event: {
      type: 'json',
      description:
        'Calendar event (id, title, description, start, end, allDay, attendees, meetingLink)',
    },
    meetingLinkId: { type: 'string', description: 'Meeting link ID' },
    url: { type: 'string', description: 'Meeting link URL' },
    updated: { type: 'boolean', description: 'Whether the meeting link was updated' },
  },
}

export const RoamBlockMeta = {
  tags: ['meeting', 'messaging', 'calendar', 'scheduling', 'automation'],
  url: 'https://ro.am',
  templates: [
    {
      icon: RoamIcon,
      title: 'Roam weekly meeting digest',
      prompt:
        "Build a scheduled workflow that runs every Friday afternoon, lists this week's Roam meetings with their summaries and action items, has an agent write a digest of key decisions and open action items, and posts it to our team's Roam group.",
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['meetings', 'reporting'],
      featured: true,
    },
    {
      icon: RoamIcon,
      title: 'Roam action item tracker',
      prompt:
        "Create a scheduled workflow that lists yesterday's Roam meetings with action items, adds every incomplete item to a Sim table with its meeting, owner, and description, and DMs me the items assigned to me.",
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'productivity',
      tags: ['meetings', 'tasks'],
    },
    {
      icon: RoamIcon,
      title: 'Roam transcript archive',
      prompt:
        'Build a scheduled workflow that lists new Roam meetings since the last run, fetches each transcript and summary, and adds them to a knowledge base so agents can answer questions about past meetings.',
      modules: ['scheduled', 'knowledge-base', 'workflows'],
      category: 'operations',
      tags: ['meetings', 'knowledge'],
    },
    {
      icon: RoamIcon,
      title: 'Roam decision log',
      prompt:
        'Create a workflow that searches Roam meetings for decisions made in the last two weeks, reads the matching meetings, and has an agent write each decision with what was decided, when, and by whom into a Sim table.',
      modules: ['agent', 'tables', 'workflows'],
      category: 'operations',
      tags: ['meetings', 'documentation'],
    },
    {
      icon: RoamIcon,
      title: 'Roam project status report',
      prompt:
        'Build a workflow that takes a project name, searches Roam meetings and chat messages that mention it, and has an agent write a status report with progress, blockers, and next steps, then posts it to the project group in Roam.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['reporting', 'projects'],
    },
    {
      icon: RoamIcon,
      title: 'Roam alerts from GitHub',
      prompt:
        'Create a workflow triggered when a GitHub pull request is merged to main that posts a short markdown note with the title, author, and link to our engineering group in Roam.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['notifications', 'devops'],
      alsoIntegrations: ['github'],
    },
    {
      icon: RoamIcon,
      title: 'Roam chat recap',
      prompt:
        'Build a scheduled workflow that runs every morning, searches Roam chat for messages from the last day that mention me, has an agent pick out the ones that still need a reply, and DMs me the list.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['messaging', 'triage'],
    },
    {
      icon: RoamIcon,
      title: 'Roam meeting scheduler',
      prompt:
        'Create a workflow that takes a meeting request with a topic, attendees, and preferred time, has an agent pick the title and duration, creates a calendar event with a Roam meeting link, and replies with the link.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['scheduling', 'calendar'],
    },
  ],
  skills: [
    {
      name: 'write-roam-weekly-digest',
      description:
        "Summarize a week of Roam meetings into key decisions and open action items, like Roam's weekly digest.",
      content:
        "# Write a Roam Weekly Digest\n\nTurn a week of meetings into one summary the team can read in a minute.\n\n## Steps\n1. List Meetings with After set to the start of the week and Include set to summary, actionItems.\n2. Page through with the cursor; expanded pages hold at most 10 meetings.\n3. Group the summaries by theme and pull out the decisions each one records.\n4. Collect action items that are not complete, with their assignee.\n5. Optionally Send Message to post the digest to the team's group.\n\n## Output\nKey decisions, open action items by owner, and the meetings they came from.\n\nReference: https://developer.ro.am/docs/integrations/mcp#prompts",
    },
    {
      name: 'track-roam-action-items',
      description:
        'Find open action items from recent Roam meetings, grouped by owner, flagging carry-over work.',
      content:
        "# Track Roam Action Items\n\nSee who owes what from recent meetings, like Roam's action item radar.\n\n## Steps\n1. List Meetings over the period with Include set to actionItems.\n2. Keep items where complete is false.\n3. Group them by suggestedAssigneeName; use assignedToMe and suggestedForMe to find your own.\n4. Flag items that appear in several meetings as carry-over.\n5. Use Get Meeting for context on any item that is unclear.\n\n## Output\nOpen action items by owner, with the meeting and date each came from.\n\nReference: https://developer.ro.am/docs/integrations/mcp#prompts",
    },
    {
      name: 'log-roam-meeting-decisions',
      description:
        'Build a decision log from recent Roam meetings: what was decided, when, and by whom.',
      content:
        '# Log Roam Meeting Decisions\n\nKeep a record of decisions without rereading every meeting.\n\n## Steps\n1. Search Meetings for decisions on a topic, or List Meetings with summaries for the period.\n2. Use Get Meeting on each match to read its summary and participants.\n3. When the summary is unclear, read the Get Meeting Transcript cues around the decision.\n4. Record each decision with its meeting title, date, and the people who made it.\n\n## Output\nA dated list of decisions, each linked to its meeting ID.\n\nReference: https://developer.ro.am/docs/integrations/mcp#prompts',
    },
    {
      name: 'post-roam-notification',
      description:
        'Post an alert from another system into a Roam group, DM, or thread as a markdown message.',
      content:
        "# Post a Roam Notification\n\nSend alerts from CI, monitoring, or ticketing tools into Roam.\n\n## Steps\n1. Pick exactly one destination: a Group ID for a team channel, a Chat ID for an existing chat, or User IDs for a DM.\n2. Write the message in markdown with the key facts first and a link to details.\n3. Mention owners with <@USER_ID> when someone must act.\n4. To keep related alerts together, reply in a thread with the first message's timestamp.\n5. Schedule with Send At only on a 15-minute UTC boundary within 30 days.\n\n## Output\nThe chat ID and message timestamp, or the scheduled message ID.\n\nReference: https://developer.ro.am/docs/api/chat-post",
    },
    {
      name: 'recap-roam-chat',
      description:
        'Recap recent Roam chat activity and pick out messages that still need a response.',
      content:
        "# Recap Roam Chat\n\nCatch up on conversations without reading every chat, like Roam's chat recap.\n\n## Steps\n1. Search Chat with After Date set to the start of the period and Sort set to Most recent.\n2. Narrow with In Groups, From, or With when the recap is about specific people or groups.\n3. Use Get Chat History with the thread timestamp to read a thread in full.\n4. Flag questions and mentions that have no reply yet.\n\n## Output\nA short recap per chat and a list of messages waiting on a response.\n\nReference: https://developer.ro.am/docs/integrations/mcp#prompts",
    },
  ],
} as const satisfies BlockMeta
