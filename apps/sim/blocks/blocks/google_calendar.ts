import { GoogleCalendarIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  createVersionedToolSelector,
  mapperOperation,
  parseOptionalBooleanInput,
  SERVICE_ACCOUNT_SUBBLOCKS,
  toolCallArg,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

const CALENDAR_FIELD = ['calendarId', 'manualCalendarId'] as const
const DESTINATION_CALENDAR_FIELD = ['destinationCalendar', 'manualDestinationCalendarId'] as const

/** Shows a working-location detail field only on a Create Event set to that working-location type. */
const workingLocationCondition = (types: string[]) => (values?: Record<string, unknown>) =>
  values?.eventType === 'workingLocation'
    ? { field: 'workingLocationType', value: types, and: { field: 'operation', value: 'create' } }
    : { field: 'eventType', value: 'workingLocation', and: { field: 'operation', value: 'create' } }

export const GoogleCalendarBlock: BlockConfig = {
  type: 'google_calendar',
  name: 'Google Calendar (Legacy)',
  description: 'Manage Google Calendar events',
  authMode: AuthMode.OAuth,
  longDescription:
    'Manage events, calendars, attendees, availability, and sharing. Event triggers can start workflows.',
  docsLink: 'https://docs.sim.ai/integrations/google_calendar',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: GoogleCalendarIcon,
  canvasPresentation: {
    defaultTitle: 'Google Calendar',
    /*
     * The poller watches one calendar, so the calendar is the scope worth
     * reading. `eventTypeFilter` sits in front of the calendar because its
     * labels are past participles — "Runs on an event created in Work" — and it
     * defaults to every type, where the clause simply drops.
     */
    triggerSentences: {
      default: [
        'Run on an event',
        { field: 'eventTypeFilter' },
        { text: 'in', field: CALENDAR_FIELD, core: true },
        { text: ', matching', field: 'searchTerm' },
      ],
    },
    sentences: {
      byOperation: {
        create: [
          { text: 'Create event', field: 'summary', core: true },
          { text: 'on', field: CALENDAR_FIELD },
          { text: ', starting', field: 'startDateTime' },
        ],
        list: [
          'List events',
          { text: 'on', field: CALENDAR_FIELD },
          { text: ', matching', field: 'q' },
          { text: ', from', field: 'timeMin' },
        ],
        get: [
          { text: 'Read event', field: 'eventId', core: true },
          { text: 'from', field: CALENDAR_FIELD },
        ],
        update: [
          { text: 'Update event', field: 'eventId', core: true },
          { text: 'on', field: CALENDAR_FIELD },
          { text: ', setting title to', field: 'summary' },
        ],
        delete: [
          { text: 'Delete event', field: 'eventId', core: true },
          { text: 'from', field: CALENDAR_FIELD },
        ],
        move: [
          { text: 'Move event', field: 'eventId', core: true },
          { text: 'from', field: CALENDAR_FIELD },
          {
            text: 'to',
            field: DESTINATION_CALENDAR_FIELD,
            core: true,
          },
        ],
        instances: [
          { text: 'List instances of recurring event', field: 'eventId', core: true },
          { text: 'on', field: CALENDAR_FIELD },
        ],
        list_calendars: [
          'List calendars',
          { text: ', with at least', field: 'minAccessRole', after: 'access' },
          { text: ', up to', field: 'maxResults' },
        ],
        quick_add: [
          { text: 'Create an event from', field: 'text', core: true },
          { text: 'on', field: CALENDAR_FIELD },
        ],
        invite: [
          { text: 'Invite', field: 'attendees', core: true },
          { text: 'to event', field: 'eventId', core: true },
        ],
        respond: [
          { text: 'Respond', field: 'responseStatus', core: true },
          { text: 'to event', field: 'eventId', core: true },
        ],
        freebusy: [
          { text: 'Check free/busy for', field: 'calendarIds', core: true },
          { text: ', starting', field: 'timeMin' },
          { text: ', through', field: 'timeMax' },
        ],
        create_calendar: [
          { text: 'Create calendar', field: 'summary', core: true },
          { text: 'in time zone', field: 'timeZone' },
        ],
        update_calendar: [
          { text: 'Update calendar', field: CALENDAR_FIELD, core: true },
          { text: ', setting name to', field: 'summary' },
          { text: ', time zone to', field: 'timeZone' },
        ],
        delete_calendar: [{ text: 'Delete calendar', field: CALENDAR_FIELD, core: true }],
        share_calendar: [
          { text: 'Share', field: CALENDAR_FIELD, core: true },
          { text: 'with', field: ['scopeValue', 'scopeType'] },
        ],
        update_acl: [
          { text: 'Set sharing rule', field: 'ruleId', core: true },
          { text: 'to', field: 'role' },
        ],
        list_acl: ['List sharing rules', { text: 'on', field: CALENDAR_FIELD }],
        unshare_calendar: [
          { text: 'Remove sharing rule', field: 'ruleId', core: true },
          { text: 'from', field: CALENDAR_FIELD },
        ],
      },
    },
  },
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'google_calendar_v2' },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Create Event', id: 'create' },
        { label: 'List Events', id: 'list' },
        { label: 'Get Event', id: 'get' },
        { label: 'Update Event', id: 'update' },
        { label: 'Delete Event', id: 'delete' },
        { label: 'Move Event', id: 'move' },
        { label: 'Get Recurring Instances', id: 'instances' },
        { label: 'List Calendars', id: 'list_calendars' },
        { label: 'Quick Add (Natural Language)', id: 'quick_add' },
        { label: 'Invite Attendees', id: 'invite' },
        { label: 'Respond to Invitation (RSVP)', id: 'respond' },
        { label: 'Check Free/Busy', id: 'freebusy' },
        { label: 'Create Calendar', id: 'create_calendar' },
        { label: 'Update Calendar', id: 'update_calendar' },
        { label: 'Delete Calendar', id: 'delete_calendar' },
        { label: 'Share Calendar', id: 'share_calendar' },
        { label: 'Update Sharing', id: 'update_acl' },
        { label: 'List Sharing', id: 'list_acl' },
        { label: 'Remove Sharing', id: 'unshare_calendar' },
      ],
      value: () => 'create',
    },
    {
      id: 'credential',
      title: 'Google Calendar Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'google-calendar',
      requiredScopes: getScopesForService('google-calendar'),
      placeholder: 'Select Google Calendar account',
    },
    {
      id: 'manualCredential',
      title: 'Google Calendar Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    ...SERVICE_ACCOUNT_SUBBLOCKS,
    {
      id: 'calendarId',
      title: 'Calendar',
      type: 'file-selector',
      canonicalParamId: 'calendarId',
      serviceId: 'google-calendar',
      selectorKey: 'google.calendar',
      requiredScopes: getScopesForService('google-calendar'),
      placeholder: 'Select calendar',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'list_calendars',
          'create_calendar',
          'freebusy',
          'get_colors',
          'list_settings',
          'add_calendar_to_list',
        ],
        not: true,
      },
    },
    {
      id: 'manualCalendarId',
      title: 'Calendar ID',
      type: 'short-input',
      canonicalParamId: 'calendarId',
      placeholder: 'Enter calendar ID (e.g., primary or calendar@gmail.com)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'list_calendars',
          'create_calendar',
          'freebusy',
          'get_colors',
          'list_settings',
          'add_calendar_to_list',
        ],
        not: true,
      },
    },

    {
      id: 'summary',
      title: 'Event Title',
      type: 'short-input',
      placeholder: 'Meeting with team',
      condition: { field: 'operation', value: 'create' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a clear, descriptive calendar event title based on the user's request.
The title should be concise but informative about the event's purpose.

Return ONLY the event title - no explanations, no extra text.`,
        placeholder: 'Describe the event...',
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Event description',
      condition: { field: 'operation', value: ['create', 'import_event'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a helpful calendar event description based on the user's request.
Include relevant details like:
- Purpose of the event
- Agenda items
- Preparation notes
- Links or resources

Return ONLY the description - no explanations, no extra text.`,
        placeholder: 'Describe the event details...',
      },
    },
    {
      id: 'location',
      title: 'Location',
      type: 'short-input',
      placeholder: 'Conference Room A',
      condition: { field: 'operation', value: ['create', 'import_event'] },
    },
    {
      id: 'startDateTime',
      title: 'Start Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T10:00:00-08:00',
      condition: { field: 'operation', value: ['create', 'import_event'] },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "tomorrow at 2pm" -> Calculate tomorrow's date at 14:00:00 with local timezone offset
- "next Monday at 9am" -> Calculate next Monday at 09:00:00 with local timezone offset
- "in 2 hours" -> Calculate current time + 2 hours with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start time (e.g., "tomorrow at 2pm", "next Monday at 9am")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'endDateTime',
      title: 'End Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T11:00:00-08:00',
      condition: { field: 'operation', value: ['create', 'import_event'] },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "tomorrow at 3pm" -> Calculate tomorrow's date at 15:00:00 with local timezone offset
- "1 hour after start" -> Calculate start time + 1 hour with local timezone offset
- "next Monday at 5pm" -> Calculate next Monday at 17:00:00 with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end time (e.g., "tomorrow at 3pm", "1 hour after start")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'attendees',
      title: 'Attendees (comma-separated emails)',
      type: 'short-input',
      placeholder: 'john@example.com, jane@example.com',
      condition: { field: 'operation', value: ['create', 'import_event'] },
    },

    {
      id: 'recurrence',
      title: 'Recurrence Rule',
      type: 'long-input',
      placeholder: 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR',
      condition: { field: 'operation', value: ['create', 'update', 'import_event'] },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an RFC 5545 recurrence rule (RRULE) for a Google Calendar event based on the user's description.
Examples:
- "every weekday" -> RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR
- "every Monday" -> RRULE:FREQ=WEEKLY;BYDAY=MO
- "monthly on the 1st" -> RRULE:FREQ=MONTHLY;BYMONTHDAY=1
- "daily for 10 occurrences" -> RRULE:FREQ=DAILY;COUNT=10

Return ONLY the RRULE string - no explanations, no extra text.`,
        placeholder: 'Describe the recurrence (e.g., "every weekday", "monthly on the 1st")...',
      },
    },
    {
      id: 'addGoogleMeet',
      title: 'Add Google Meet',
      type: 'dropdown',
      condition: { field: 'operation', value: ['create', 'update'] },
      mode: 'advanced',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      value: () => 'false',
    },
    {
      id: 'timeZone',
      title: 'Time Zone',
      type: 'short-input',
      placeholder: 'America/Los_Angeles',
      condition: { field: 'operation', value: ['create', 'update', 'import_event'] },
      mode: 'advanced',
    },
    {
      id: 'optionalAttendees',
      title: 'Optional Attendees (comma-separated emails)',
      type: 'short-input',
      placeholder: 'alex@example.com, sam@example.com',
      condition: { field: 'operation', value: 'create' },
      mode: 'advanced',
    },
    {
      id: 'visibility',
      title: 'Visibility',
      type: 'dropdown',
      condition: { field: 'operation', value: ['create', 'update', 'import_event'] },
      mode: 'advanced',
      options: [
        { label: 'Calendar default (unchanged on update)', id: '' },
        { label: 'Default', id: 'default' },
        { label: 'Public', id: 'public' },
        { label: 'Private', id: 'private' },
        { label: 'Confidential', id: 'confidential' },
      ],
      value: () => '',
    },
    {
      id: 'transparency',
      title: 'Show As',
      type: 'dropdown',
      condition: { field: 'operation', value: ['create', 'update', 'import_event'] },
      mode: 'advanced',
      options: [
        { label: 'Calendar default (unchanged on update)', id: '' },
        { label: 'Busy', id: 'opaque' },
        { label: 'Free', id: 'transparent' },
      ],
      value: () => '',
    },
    {
      id: 'colorId',
      title: 'Color ID',
      type: 'short-input',
      placeholder: '1-11',
      condition: { field: 'operation', value: ['create', 'update', 'import_event'] },
      mode: 'advanced',
    },
    {
      id: 'reminders',
      title: 'Reminders',
      type: 'long-input',
      placeholder: '[{"method":"popup","minutes":10},{"method":"email","minutes":60}]',
      condition: { field: 'operation', value: ['create', 'update', 'import_event'] },
      mode: 'advanced',
    },
    {
      id: 'attachments',
      title: 'Attachments',
      type: 'long-input',
      placeholder: '[{"fileUrl":"https://drive.google.com/file/d/.../view","title":"Agenda"}]',
      condition: { field: 'operation', value: ['create', 'update', 'import_event'] },
      mode: 'advanced',
    },
    {
      id: 'eventType',
      title: 'Event Type',
      type: 'dropdown',
      condition: { field: 'operation', value: 'create' },
      mode: 'advanced',
      options: [
        { label: 'Regular event', id: '' },
        { label: 'Out of office', id: 'outOfOffice' },
        { label: 'Focus time', id: 'focusTime' },
        { label: 'Working location', id: 'workingLocation' },
      ],
      value: () => '',
    },
    {
      id: 'autoDeclineMode',
      title: 'Auto-Decline Invitations',
      type: 'dropdown',
      condition: {
        field: 'operation',
        value: 'create',
        and: { field: 'eventType', value: ['outOfOffice', 'focusTime'] },
      },
      mode: 'advanced',
      options: [
        { label: 'Google default', id: '' },
        { label: "Don't decline", id: 'declineNone' },
        { label: 'Decline all conflicting invitations', id: 'declineAllConflictingInvitations' },
        { label: 'Decline only new invitations', id: 'declineOnlyNewConflictingInvitations' },
      ],
      value: () => '',
    },
    {
      id: 'declineMessage',
      title: 'Decline Message',
      type: 'short-input',
      placeholder: "I'm out of office and will reply when I'm back",
      condition: {
        field: 'operation',
        value: 'create',
        and: { field: 'eventType', value: ['outOfOffice', 'focusTime'] },
      },
      mode: 'advanced',
    },
    {
      id: 'chatStatus',
      title: 'Chat Status',
      type: 'dropdown',
      condition: {
        field: 'operation',
        value: 'create',
        and: { field: 'eventType', value: 'focusTime' },
      },
      mode: 'advanced',
      options: [
        { label: 'Google default', id: '' },
        { label: 'Available', id: 'available' },
        { label: 'Do not disturb', id: 'doNotDisturb' },
      ],
      value: () => '',
    },
    {
      id: 'workingLocationType',
      title: 'Working Location',
      type: 'dropdown',
      condition: {
        field: 'operation',
        value: 'create',
        and: { field: 'eventType', value: 'workingLocation' },
      },
      mode: 'advanced',
      options: [
        { label: 'Home', id: 'homeOffice' },
        { label: 'Office', id: 'officeLocation' },
        { label: 'Other location', id: 'customLocation' },
      ],
      value: () => 'homeOffice',
    },
    {
      id: 'workingLocationLabel',
      title: 'Location Label',
      type: 'short-input',
      placeholder: 'HQ, 2nd floor',
      condition: workingLocationCondition(['officeLocation', 'customLocation']),
      mode: 'advanced',
    },
    {
      id: 'officeBuildingId',
      title: 'Building ID',
      type: 'short-input',
      condition: workingLocationCondition(['officeLocation']),
      mode: 'advanced',
    },
    {
      id: 'officeFloorId',
      title: 'Floor ID',
      type: 'short-input',
      condition: workingLocationCondition(['officeLocation']),
      mode: 'advanced',
    },
    {
      id: 'officeFloorSectionId',
      title: 'Floor Section ID',
      type: 'short-input',
      condition: workingLocationCondition(['officeLocation']),
      mode: 'advanced',
    },
    {
      id: 'officeDeskId',
      title: 'Desk ID',
      type: 'short-input',
      condition: workingLocationCondition(['officeLocation']),
      mode: 'advanced',
    },

    {
      id: 'timeMin',
      title: 'Start Time Filter',
      type: 'short-input',
      placeholder: '2025-06-03T00:00:00Z',
      condition: { field: 'operation', value: 'list' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp in UTC based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "today" -> Calculate today's date at 00:00:00Z
- "yesterday" -> Calculate yesterday's date at 00:00:00Z
- "last week" -> Calculate 7 days ago at 00:00:00Z
- "beginning of this month" -> Calculate the first day of current month at 00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start of time range (e.g., "today", "last week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'timeMax',
      title: 'End Time Filter',
      type: 'short-input',
      placeholder: '2025-06-04T00:00:00Z',
      condition: { field: 'operation', value: 'list' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp in UTC based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "tomorrow" -> Calculate tomorrow's date at 00:00:00Z
- "end of today" -> Calculate today's date at 23:59:59Z
- "next week" -> Calculate 7 days from now at 00:00:00Z
- "end of this month" -> Calculate the last day of current month at 23:59:59Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end of time range (e.g., "tomorrow", "end of this week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'q',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'standup',
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'orderBy',
      title: 'Order By',
      type: 'dropdown',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
      options: [
        { label: 'Start time', id: 'startTime' },
        { label: 'Last updated', id: 'updated' },
      ],
      value: () => 'startTime',
    },
    {
      id: 'updatedMin',
      title: 'Modified Since',
      type: 'short-input',
      placeholder: '2025-06-03T00:00:00Z',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'listTimeZone',
      title: 'Response Time Zone',
      type: 'short-input',
      placeholder: 'America/Los_Angeles (default: calendar time zone)',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'eventTypes',
      title: 'Event Types',
      type: 'dropdown',
      multiSelect: true,
      emptyIsValid: true,
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
      options: [
        { label: 'Regular events', id: 'default' },
        { label: 'Out of office', id: 'outOfOffice' },
        { label: 'Focus time', id: 'focusTime' },
        { label: 'Working location', id: 'workingLocation' },
        { label: 'From Gmail', id: 'fromGmail' },
        { label: 'Birthdays', id: 'birthday' },
      ],
    },
    {
      id: 'syncToken',
      title: 'Sync Token',
      type: 'short-input',
      placeholder: 'nextSyncToken from a previous full list',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'pageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous response (nextPageToken)',
      condition: {
        field: 'operation',
        value: ['list', 'instances', 'list_calendars', 'list_acl'],
      },
      mode: 'advanced',
    },
    {
      id: 'settingsSyncToken',
      title: 'Sync Token',
      type: 'short-input',
      placeholder: 'nextSyncToken from a previous full settings list',
      condition: { field: 'operation', value: 'list_settings' },
      mode: 'advanced',
    },
    {
      id: 'settingsPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous response (nextPageToken)',
      condition: { field: 'operation', value: 'list_settings' },
      mode: 'advanced',
    },

    {
      id: 'eventId',
      title: 'Event ID',
      type: 'short-input',
      placeholder: 'Event ID',
      condition: {
        field: 'operation',
        value: ['get', 'update', 'delete', 'move', 'instances', 'invite', 'respond'],
      },
      required: true,
    },

    {
      id: 'summary',
      title: 'New Event Title',
      type: 'short-input',
      placeholder: 'Updated meeting title',
      condition: { field: 'operation', value: 'update' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a clear, descriptive calendar event title based on the user's request.
The title should be concise but informative about the event's purpose.

Return ONLY the event title - no explanations, no extra text.`,
        placeholder: 'Describe the new event title...',
      },
    },
    {
      id: 'description',
      title: 'New Description',
      type: 'long-input',
      placeholder: 'Updated event description',
      condition: { field: 'operation', value: 'update' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a helpful calendar event description based on the user's request.
Include relevant details like:
- Purpose of the event
- Agenda items
- Preparation notes
- Links or resources

Return ONLY the description - no explanations, no extra text.`,
        placeholder: 'Describe the new event details...',
      },
    },
    {
      id: 'location',
      title: 'New Location',
      type: 'short-input',
      placeholder: 'Updated location',
      condition: { field: 'operation', value: 'update' },
    },
    {
      id: 'startDateTime',
      title: 'New Start Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T10:00:00-08:00',
      condition: { field: 'operation', value: 'update' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "tomorrow at 2pm" -> Calculate tomorrow's date at 14:00:00 with local timezone offset
- "next Monday at 9am" -> Calculate next Monday at 09:00:00 with local timezone offset
- "in 2 hours" -> Calculate current time + 2 hours with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the new start time (e.g., "tomorrow at 2pm")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'endDateTime',
      title: 'New End Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T11:00:00-08:00',
      condition: { field: 'operation', value: 'update' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "tomorrow at 3pm" -> Calculate tomorrow's date at 15:00:00 with local timezone offset
- "1 hour after start" -> Calculate start time + 1 hour with local timezone offset
- "next Monday at 5pm" -> Calculate next Monday at 17:00:00 with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the new end time (e.g., "tomorrow at 3pm")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'attendees',
      title: 'New Attendees (comma-separated emails)',
      type: 'short-input',
      placeholder: 'john@example.com, jane@example.com',
      condition: { field: 'operation', value: 'update' },
    },

    {
      id: 'destinationCalendar',
      title: 'Destination Calendar',
      type: 'file-selector',
      canonicalParamId: 'destinationCalendarId',
      serviceId: 'google-calendar',
      selectorKey: 'google.calendar',
      requiredScopes: getScopesForService('google-calendar'),
      placeholder: 'Select destination calendar',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'move' },
      required: true,
      mode: 'basic',
    },
    {
      id: 'manualDestinationCalendarId',
      title: 'Destination Calendar ID',
      type: 'short-input',
      canonicalParamId: 'destinationCalendarId',
      placeholder: 'destination@group.calendar.google.com',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'move' },
      required: true,
      mode: 'advanced',
    },

    {
      id: 'timeMin',
      title: 'Start Time Filter',
      type: 'short-input',
      placeholder: '2025-06-03T00:00:00Z',
      condition: { field: 'operation', value: 'instances' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp in UTC based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "today" -> Calculate today's date at 00:00:00Z
- "yesterday" -> Calculate yesterday's date at 00:00:00Z
- "last week" -> Calculate 7 days ago at 00:00:00Z
- "beginning of this month" -> Calculate the first day of current month at 00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start of time range (e.g., "today", "last week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'timeMax',
      title: 'End Time Filter',
      type: 'short-input',
      placeholder: '2025-06-04T00:00:00Z',
      condition: { field: 'operation', value: 'instances' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp in UTC based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "tomorrow" -> Calculate tomorrow's date at 00:00:00Z
- "end of today" -> Calculate today's date at 23:59:59Z
- "next week" -> Calculate 7 days from now at 00:00:00Z
- "end of this month" -> Calculate the last day of current month at 23:59:59Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end of time range (e.g., "tomorrow", "end of this week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'maxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: '250',
      condition: {
        field: 'operation',
        value: ['list', 'instances', 'list_calendars', 'list_acl', 'list_settings'],
      },
    },

    {
      id: 'minAccessRole',
      title: 'Minimum Access Role',
      type: 'dropdown',
      condition: { field: 'operation', value: 'list_calendars' },
      options: [
        { label: 'Any Role', id: '' },
        { label: 'Free/Busy Reader', id: 'freeBusyReader' },
        { label: 'Reader', id: 'reader' },
        { label: 'Writer', id: 'writer' },
        { label: 'Owner', id: 'owner' },
      ],
    },

    {
      id: 'attendees',
      title: 'Attendees (comma-separated emails)',
      type: 'short-input',
      placeholder: 'john@example.com, jane@example.com',
      condition: { field: 'operation', value: 'invite' },
      required: true,
    },
    {
      id: 'replaceExisting',
      title: 'Replace Existing Attendees',
      type: 'dropdown',
      condition: { field: 'operation', value: 'invite' },
      options: [
        { label: 'Add to existing attendees', id: 'false' },
        { label: 'Replace all attendees', id: 'true' },
      ],
    },

    {
      id: 'responseStatus',
      title: 'Response',
      type: 'dropdown',
      condition: { field: 'operation', value: 'respond' },
      required: true,
      options: [
        { label: 'Yes (accept)', id: 'accepted' },
        { label: 'No (decline)', id: 'declined' },
        { label: 'Maybe (tentative)', id: 'tentative' },
      ],
      value: () => 'accepted',
    },
    {
      id: 'comment',
      title: 'Response Note',
      type: 'short-input',
      placeholder: 'Running 5 minutes late',
      condition: { field: 'operation', value: 'respond' },
      mode: 'advanced',
    },

    {
      id: 'text',
      title: 'Natural Language Event',
      type: 'long-input',
      placeholder: 'Meeting with John tomorrow at 3pm for 1 hour',
      condition: { field: 'operation', value: 'quick_add' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a natural language event description that Google Calendar can parse.
Include:
- Event title/purpose
- Date and time
- Duration (optional)
- Location (optional)

Examples:
- "Meeting with John tomorrow at 3pm for 1 hour"
- "Lunch at Cafe Milano on Friday at noon"
- "Team standup every Monday at 9am"

Return ONLY the natural language event text - no explanations.`,
        placeholder: 'Describe the event in natural language...',
      },
    },
    {
      id: 'attendees',
      title: 'Attendees (comma-separated emails)',
      type: 'short-input',
      placeholder: 'john@example.com, jane@example.com',
      condition: { field: 'operation', value: 'quick_add' },
    },

    {
      id: 'calendarIds',
      title: 'Calendars (comma-separated IDs)',
      type: 'short-input',
      placeholder: 'primary, teammate@example.com',
      condition: { field: 'operation', value: 'freebusy' },
      required: true,
    },
    {
      id: 'timeMin',
      title: 'Start Time',
      type: 'short-input',
      placeholder: '2025-06-03T00:00:00Z',
      condition: { field: 'operation', value: 'freebusy' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp in UTC based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "today" -> Calculate today's date at 00:00:00Z
- "next Monday" -> Calculate next Monday at 00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start of the range (e.g., "today", "next Monday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'timeMax',
      title: 'End Time',
      type: 'short-input',
      placeholder: '2025-06-04T00:00:00Z',
      condition: { field: 'operation', value: 'freebusy' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp in UTC based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "end of today" -> Calculate today's date at 23:59:59Z
- "next Friday" -> Calculate next Friday at 00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end of the range (e.g., "end of today", "next Friday")...',
        generationType: 'timestamp',
      },
    },

    {
      id: 'summary',
      title: 'Calendar Name',
      type: 'short-input',
      placeholder: 'Team Calendar',
      condition: { field: 'operation', value: 'create_calendar' },
      required: true,
    },
    {
      id: 'description',
      title: 'Calendar Description',
      type: 'long-input',
      placeholder: 'Shared team events and milestones',
      condition: { field: 'operation', value: 'create_calendar' },
    },
    {
      id: 'location',
      title: 'Calendar Location',
      type: 'short-input',
      placeholder: 'San Francisco, CA',
      condition: { field: 'operation', value: 'create_calendar' },
    },
    {
      id: 'timeZone',
      title: 'Time Zone',
      type: 'short-input',
      placeholder: 'America/Los_Angeles',
      condition: { field: 'operation', value: ['create_calendar', 'freebusy', 'update_calendar'] },
    },

    {
      id: 'summary',
      title: 'New Calendar Name',
      type: 'short-input',
      placeholder: 'Team Calendar',
      condition: { field: 'operation', value: 'update_calendar' },
    },
    {
      id: 'description',
      title: 'New Calendar Description',
      type: 'long-input',
      placeholder: 'Shared team events and milestones',
      condition: { field: 'operation', value: 'update_calendar' },
    },
    {
      id: 'location',
      title: 'New Calendar Location',
      type: 'short-input',
      placeholder: 'San Francisco, CA',
      condition: { field: 'operation', value: 'update_calendar' },
    },

    {
      id: 'role',
      title: 'Access Role',
      type: 'dropdown',
      condition: { field: 'operation', value: ['share_calendar', 'update_acl'] },
      required: true,
      options: [
        { label: 'See free/busy only', id: 'freeBusyReader' },
        { label: 'See all event details (Reader)', id: 'reader' },
        { label: 'Make changes (Writer)', id: 'writer' },
        { label: 'Make changes & manage sharing (Owner)', id: 'owner' },
      ],
      value: () => 'reader',
    },
    {
      id: 'scopeType',
      title: 'Grantee Type',
      type: 'dropdown',
      condition: { field: 'operation', value: 'share_calendar' },
      required: true,
      options: [
        { label: 'User', id: 'user' },
        { label: 'Group', id: 'group' },
        { label: 'Domain', id: 'domain' },
        { label: 'Public (anyone)', id: 'default' },
      ],
      value: () => 'user',
    },
    {
      id: 'scopeValue',
      title: 'Grantee (email or domain)',
      type: 'short-input',
      placeholder: 'person@example.com',
      condition: {
        field: 'operation',
        value: 'share_calendar',
        and: { field: 'scopeType', value: 'default', not: true },
      },
      required: true,
    },
    {
      id: 'sendNotifications',
      title: 'Send Notification Email',
      type: 'dropdown',
      condition: { field: 'operation', value: ['share_calendar', 'update_acl'] },
      mode: 'advanced',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => 'true',
    },

    {
      id: 'ruleId',
      title: 'ACL Rule ID',
      type: 'short-input',
      placeholder: 'user:person@example.com',
      condition: { field: 'operation', value: ['unshare_calendar', 'update_acl'] },
      required: true,
    },

    {
      id: 'sendUpdates',
      title: 'Send Email Notifications',
      type: 'dropdown',
      condition: {
        field: 'operation',
        value: ['create', 'update', 'delete', 'move', 'quick_add', 'invite', 'respond'],
      },
      options: [
        { label: 'All attendees', id: 'all' },
        { label: 'External attendees only', id: 'externalOnly' },
        { label: 'None (no emails sent)', id: 'none' },
      ],
    },
    ...getTrigger('google_calendar_poller').subBlocks,
  ],
  tools: {
    access: [
      'google_calendar_create',
      'google_calendar_list',
      'google_calendar_get',
      'google_calendar_update',
      'google_calendar_delete',
      'google_calendar_move',
      'google_calendar_instances',
      'google_calendar_list_calendars',
      'google_calendar_quick_add',
      'google_calendar_invite',
      'google_calendar_respond',
      'google_calendar_freebusy',
      'google_calendar_create_calendar',
      'google_calendar_update_calendar',
      'google_calendar_delete_calendar',
      'google_calendar_share_calendar',
      'google_calendar_update_acl',
      'google_calendar_list_acl',
      'google_calendar_unshare_calendar',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'create':
            return 'google_calendar_create'
          case 'list':
            return 'google_calendar_list'
          case 'get':
            return 'google_calendar_get'
          case 'update':
            return 'google_calendar_update'
          case 'delete':
            return 'google_calendar_delete'
          case 'move':
            return 'google_calendar_move'
          case 'instances':
            return 'google_calendar_instances'
          case 'list_calendars':
            return 'google_calendar_list_calendars'
          case 'quick_add':
            return 'google_calendar_quick_add'
          case 'invite':
            return 'google_calendar_invite'
          case 'respond':
            return 'google_calendar_respond'
          case 'freebusy':
            return 'google_calendar_freebusy'
          case 'create_calendar':
            return 'google_calendar_create_calendar'
          case 'update_calendar':
            return 'google_calendar_update_calendar'
          case 'delete_calendar':
            return 'google_calendar_delete_calendar'
          case 'share_calendar':
            return 'google_calendar_share_calendar'
          case 'update_acl':
            return 'google_calendar_update_acl'
          case 'list_acl':
            return 'google_calendar_list_acl'
          case 'unshare_calendar':
            return 'google_calendar_unshare_calendar'
          default:
            throw new Error(`Invalid Google Calendar operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const {
          oauthCredential,
          attendees,
          replaceExisting,
          calendarId,
          destinationCalendarId,
          subscribeCalendarId,
          calendarColorId,
          importStatus,
          importSummary,
          settingsSyncToken,
          settingsPageToken,
          ...rest
        } = params
        const operation = mapperOperation(params, context)

        const effectiveCalendarId = calendarId ? String(calendarId).trim() : ''

        const effectiveDestinationCalendarId = destinationCalendarId
          ? String(destinationCalendarId).trim()
          : ''

        const processedParams: Record<string, any> = {
          ...rest,
          calendarId: effectiveCalendarId || 'primary',
        }

        if (operation === 'move' && effectiveDestinationCalendarId) {
          processedParams.destinationCalendarId = effectiveDestinationCalendarId
        }

        if (attendees && typeof attendees === 'string' && attendees.trim().length > 0) {
          const attendeeList = attendees
            .split(',')
            .map((email) => email.trim())
            .filter((email) => email.length > 0)

          if (attendeeList.length > 0) {
            processedParams.attendees = attendeeList
          }
        }
        if (operation === 'import_event' && Array.isArray(attendees) && attendees.length > 0) {
          processedParams.attendees = attendees
        }

        if (operation === 'invite' && replaceExisting !== undefined) {
          processedParams.replaceExisting = replaceExisting === true || replaceExisting === 'true'
        }

        if (processedParams.addGoogleMeet !== undefined) {
          processedParams.addGoogleMeet =
            processedParams.addGoogleMeet === 'true' || processedParams.addGoogleMeet === true
        }

        if (
          ['share_calendar', 'update_acl'].includes(operation) &&
          processedParams.sendNotifications !== undefined
        ) {
          processedParams.sendNotifications =
            processedParams.sendNotifications === 'true' ||
            processedParams.sendNotifications === true
        }

        if (
          ['create', 'update', 'delete', 'move', 'quick_add', 'invite', 'respond'].includes(
            operation
          ) &&
          !processedParams.sendUpdates
        ) {
          processedParams.sendUpdates = 'all'
        }

        if (processedParams.maxResults && typeof processedParams.maxResults === 'string') {
          processedParams.maxResults = Number.parseInt(processedParams.maxResults, 10)
        }

        for (const key of [
          'visibility',
          'transparency',
          'colorId',
          'reminders',
          'updatedMin',
          'attachments',
          'eventType',
          'autoDeclineMode',
          'chatStatus',
          'syncToken',
          'summaryOverride',
          'backgroundColor',
          'foregroundColor',
          'minAccessRole',
        ]) {
          if (processedParams[key] === '') {
            processedParams[key] = undefined
          }
        }

        if (operation === 'list_settings') {
          processedParams.syncToken = blockFieldOrToolArg(
            context,
            settingsSyncToken,
            processedParams.syncToken
          )
          processedParams.pageToken = blockFieldOrToolArg(
            context,
            settingsPageToken,
            processedParams.pageToken
          )
        }

        if (operation === 'add_calendar_to_list') {
          processedParams.calendarId = subscribeCalendarId
            ? String(subscribeCalendarId).trim()
            : toolCallArg(context, effectiveCalendarId)
          processedParams.colorId = calendarColorId
            ? String(calendarColorId).trim()
            : toolCallArg(context, processedParams.colorId)
          processedParams.hidden = parseOptionalBooleanInput(processedParams.hidden)
          processedParams.selected = parseOptionalBooleanInput(processedParams.selected)
        }

        if (operation === 'import_event') {
          processedParams.status = importStatus || toolCallArg(context, processedParams.status)
          processedParams.summary = blockFieldOrToolArg(
            context,
            importSummary,
            processedParams.summary
          )
        }

        const listTimeZone = processedParams.listTimeZone
        processedParams.listTimeZone = undefined
        if (operation === 'list') {
          processedParams.timeZone =
            typeof listTimeZone === 'string' && listTimeZone.trim()
              ? listTimeZone.trim()
              : toolCallArg(context, processedParams.timeZone)
        }

        return {
          oauthCredential,
          ...processedParams,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Google Calendar access token' },
    calendarId: { type: 'string', description: 'Calendar identifier (canonical param)' },

    summary: { type: 'string', description: 'Event title' },
    description: { type: 'string', description: 'Event description' },
    location: { type: 'string', description: 'Event location' },
    startDateTime: { type: 'string', description: 'Event start time' },
    endDateTime: { type: 'string', description: 'Event end time' },
    attendees: { type: 'string', description: 'Attendee email list' },
    recurrence: { type: 'string', description: 'Recurrence rule (RRULE)' },
    addGoogleMeet: { type: 'boolean', description: 'Attach a Google Meet link' },
    timeZone: { type: 'string', description: 'Time zone (IANA name)' },
    optionalAttendees: { type: 'string', description: 'Optional attendee email list' },
    visibility: {
      type: 'string',
      description: 'Event visibility (default, public, private, confidential)',
    },
    transparency: { type: 'string', description: 'Show as busy (opaque) or free (transparent)' },
    colorId: { type: 'string', description: 'Event color ID' },
    reminders: { type: 'json', description: 'Reminder overrides [{ method, minutes }]' },
    updatedMin: { type: 'string', description: 'Only events modified since this time' },
    listTimeZone: { type: 'string', description: 'Time zone used for List Events response times' },

    timeMin: { type: 'string', description: 'Start time filter' },
    timeMax: { type: 'string', description: 'End time filter' },
    q: { type: 'string', description: 'Free-text search query' },
    orderBy: { type: 'string', description: 'Event ordering (startTime or updated)' },
    maxResults: { type: 'string', description: 'Maximum number of results' },
    pageToken: { type: 'string', description: 'Pagination token from a previous response' },

    calendarIds: { type: 'string', description: 'Comma-separated calendar IDs' },

    role: { type: 'string', description: 'Access role to grant' },
    scopeType: { type: 'string', description: 'Grantee type (user, group, domain, default)' },
    scopeValue: { type: 'string', description: 'Grantee email or domain' },
    sendNotifications: { type: 'boolean', description: 'Send sharing notification email' },
    ruleId: { type: 'string', description: 'ACL rule ID to remove' },

    eventId: { type: 'string', description: 'Event identifier' },

    destinationCalendarId: {
      type: 'string',
      description: 'Destination calendar ID (canonical param)',
    },

    minAccessRole: { type: 'string', description: 'Minimum access role filter' },

    text: { type: 'string', description: 'Natural language event' },

    replaceExisting: { type: 'string', description: 'Replace existing attendees' },

    responseStatus: {
      type: 'string',
      description: 'RSVP response (accepted, declined, or tentative)',
    },
    comment: { type: 'string', description: 'Note included with the RSVP response' },

    sendUpdates: { type: 'string', description: 'Send email notifications' },

    attachments: {
      type: 'json',
      description: 'File attachments [{ fileUrl, title, mimeType }] or a list of file URLs',
    },
    eventType: {
      type: 'string',
      description: 'Event type to create (outOfOffice, focusTime, workingLocation)',
    },
    autoDeclineMode: { type: 'string', description: 'Auto-decline mode for status events' },
    declineMessage: { type: 'string', description: 'Message sent with auto-declines' },
    chatStatus: { type: 'string', description: 'Focus-time chat status' },
    workingLocationType: {
      type: 'string',
      description: 'Working location type (homeOffice, officeLocation, customLocation)',
    },
    workingLocationLabel: { type: 'string', description: 'Working location label' },
    officeBuildingId: { type: 'string', description: 'Office building ID' },
    officeFloorId: { type: 'string', description: 'Office floor ID' },
    officeFloorSectionId: { type: 'string', description: 'Office floor section ID' },
    officeDeskId: { type: 'string', description: 'Office desk ID' },
    eventTypes: { type: 'json', description: 'Event types to list' },
    syncToken: { type: 'string', description: 'Sync token from a previous list' },
    settingsSyncToken: { type: 'string', description: 'Sync token from a previous settings list' },
    settingsPageToken: {
      type: 'string',
      description: 'Pagination token from a previous settings list',
    },
    iCalUID: { type: 'string', description: 'iCalendar UID of the event to import' },
    importStatus: { type: 'string', description: 'Imported event status' },
    importSummary: { type: 'string', description: 'Imported event title' },
    subscribeCalendarId: { type: 'string', description: 'Calendar ID to add to the list' },
    calendarColorId: { type: 'string', description: 'Calendar color ID' },
    backgroundColor: { type: 'string', description: 'Calendar background color (hex)' },
    foregroundColor: { type: 'string', description: 'Calendar foreground color (hex)' },
    hidden: { type: 'string', description: 'Hide the calendar from the list' },
    selected: { type: 'string', description: "Show the calendar's events" },
    summaryOverride: { type: 'string', description: 'Display name for the calendar' },
  },
  outputs: {
    content: { type: 'string', description: 'Operation response content' },
    metadata: { type: 'json', description: 'Event or calendar metadata' },
  },
  triggers: {
    enabled: true,
    available: ['google_calendar_poller'],
  },
}

export const GoogleCalendarV2Block: BlockConfig = {
  ...GoogleCalendarBlock,
  sunset: undefined,
  type: 'google_calendar_v2',
  name: 'Google Calendar',
  hideFromToolbar: false,
  integrationType: IntegrationType.Productivity,
  canvasPresentation: {
    ...GoogleCalendarBlock.canvasPresentation,
    defaultTitle: 'Google Calendar',
    sentences: {
      byOperation: {
        ...GoogleCalendarBlock.canvasPresentation?.sentences?.byOperation,
        get_colors: ['Get calendar and event colors'],
        list_settings: ['List calendar settings'],
        add_calendar_to_list: [
          { text: 'Add calendar', field: 'subscribeCalendarId', core: true },
          'to the calendar list',
        ],
        import_event: [
          { text: 'Import event', field: 'iCalUID', core: true },
          { text: 'into', field: CALENDAR_FIELD },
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
        { label: 'Create Event', id: 'create' },
        { label: 'List Events', id: 'list' },
        { label: 'Get Event', id: 'get' },
        { label: 'Update Event', id: 'update' },
        { label: 'Delete Event', id: 'delete' },
        { label: 'Move Event', id: 'move' },
        { label: 'Get Recurring Instances', id: 'instances' },
        { label: 'List Calendars', id: 'list_calendars' },
        { label: 'Quick Add (Natural Language)', id: 'quick_add' },
        { label: 'Invite Attendees', id: 'invite' },
        { label: 'Respond to Invitation (RSVP)', id: 'respond' },
        { label: 'Check Free/Busy', id: 'freebusy' },
        { label: 'Create Calendar', id: 'create_calendar' },
        { label: 'Update Calendar', id: 'update_calendar' },
        { label: 'Delete Calendar', id: 'delete_calendar' },
        { label: 'Share Calendar', id: 'share_calendar' },
        { label: 'Update Sharing', id: 'update_acl' },
        { label: 'List Sharing', id: 'list_acl' },
        { label: 'Remove Sharing', id: 'unshare_calendar' },
        { label: 'Get Colors', id: 'get_colors' },
        { label: 'List Settings', id: 'list_settings' },
        { label: 'Add Calendar to List', id: 'add_calendar_to_list' },
        { label: 'Import Event', id: 'import_event' },
      ],
      value: () => 'create',
    },
    ...GoogleCalendarBlock.subBlocks.filter((subBlock) => subBlock.id !== 'operation'),
    {
      id: 'iCalUID',
      title: 'iCalendar UID',
      type: 'short-input',
      placeholder: '040000008200E00074C5B7101A82E008...@example.com',
      condition: { field: 'operation', value: 'import_event' },
      required: true,
    },
    {
      id: 'importSummary',
      title: 'Event Title',
      type: 'short-input',
      placeholder: 'Meeting with team',
      condition: { field: 'operation', value: 'import_event' },
    },
    {
      id: 'importStatus',
      title: 'Status',
      type: 'dropdown',
      condition: { field: 'operation', value: 'import_event' },
      mode: 'advanced',
      options: [
        { label: 'Confirmed', id: 'confirmed' },
        { label: 'Tentative', id: 'tentative' },
        { label: 'Cancelled', id: 'cancelled' },
      ],
      value: () => 'confirmed',
    },
    {
      id: 'subscribeCalendarId',
      title: 'Calendar ID to Add',
      type: 'short-input',
      placeholder: 'colleague@example.com or ...@group.calendar.google.com',
      condition: { field: 'operation', value: 'add_calendar_to_list' },
      required: true,
    },
    {
      id: 'summaryOverride',
      title: 'Display Name',
      type: 'short-input',
      placeholder: 'Team calendar',
      condition: { field: 'operation', value: 'add_calendar_to_list' },
    },
    {
      id: 'calendarColorId',
      title: 'Color ID',
      type: 'short-input',
      placeholder: '1-24 (from Get Colors)',
      condition: { field: 'operation', value: 'add_calendar_to_list' },
      mode: 'advanced',
    },
    {
      id: 'backgroundColor',
      title: 'Background Color',
      type: 'short-input',
      placeholder: '#0088aa',
      condition: { field: 'operation', value: 'add_calendar_to_list' },
      mode: 'advanced',
    },
    {
      id: 'foregroundColor',
      title: 'Text Color',
      type: 'short-input',
      placeholder: '#ffffff',
      condition: { field: 'operation', value: 'add_calendar_to_list' },
      mode: 'advanced',
    },
    {
      id: 'hidden',
      title: 'Hidden',
      type: 'dropdown',
      condition: { field: 'operation', value: 'add_calendar_to_list' },
      mode: 'advanced',
      options: [
        { label: 'Google default', id: '' },
        { label: 'Hidden', id: 'true' },
        { label: 'Visible', id: 'false' },
      ],
      value: () => '',
    },
    {
      id: 'selected',
      title: 'Show Events',
      type: 'dropdown',
      condition: { field: 'operation', value: 'add_calendar_to_list' },
      mode: 'advanced',
      options: [
        { label: 'Google default', id: '' },
        { label: 'Show', id: 'true' },
        { label: "Don't show", id: 'false' },
      ],
      value: () => '',
    },
  ],
  tools: {
    ...GoogleCalendarBlock.tools,
    access: [
      'google_calendar_create_v2',
      'google_calendar_list_v2',
      'google_calendar_get_v2',
      'google_calendar_update_v2',
      'google_calendar_delete_v2',
      'google_calendar_move_v2',
      'google_calendar_instances_v2',
      'google_calendar_list_calendars_v2',
      'google_calendar_quick_add_v2',
      'google_calendar_invite_v2',
      'google_calendar_respond_v2',
      'google_calendar_freebusy_v2',
      'google_calendar_create_calendar_v2',
      'google_calendar_update_calendar_v2',
      'google_calendar_delete_calendar_v2',
      'google_calendar_share_calendar_v2',
      'google_calendar_update_acl_v2',
      'google_calendar_list_acl_v2',
      'google_calendar_unshare_calendar_v2',
      'google_calendar_get_colors_v2',
      'google_calendar_list_settings_v2',
      'google_calendar_add_calendar_to_list_v2',
      'google_calendar_import_event_v2',
    ],
    config: {
      ...GoogleCalendarBlock.tools?.config,
      tool: createVersionedToolSelector({
        baseToolSelector: (params) => `google_calendar_${params.operation || 'create'}`,
        suffix: '_v2',
        fallbackToolId: 'google_calendar_create_v2',
      }),
      params: GoogleCalendarBlock.tools?.config?.params,
    },
  },
  outputs: {
    id: { type: 'string', description: 'Event or calendar ID' },
    htmlLink: { type: 'string', description: 'Event link' },
    hangoutLink: { type: 'string', description: 'Google Meet link' },
    conferenceData: {
      type: 'json',
      description:
        'Conference details: conferenceId, conferenceSolution { name }, entryPoints [{ entryPointType (video, phone, sip, more), uri, label, pin, meetingCode, passcode }]',
    },
    recurringEventId: {
      type: 'string',
      description: 'Recurring series ID (for an instance of a recurring event)',
    },
    originalStartTime: {
      type: 'json',
      description: 'Original start time of a recurring event instance',
    },
    reminders: {
      type: 'json',
      description: 'Reminders: useDefault and overrides [{ method, minutes }]',
    },
    visibility: {
      type: 'string',
      description: 'Visibility: default, public, private, or confidential',
    },
    transparency: { type: 'string', description: 'Show as: opaque (busy) or transparent (free)' },
    colorId: { type: 'string', description: 'Event color ID' },
    eventType: {
      type: 'string',
      description:
        'Event type: default, outOfOffice, focusTime, workingLocation, fromGmail, birthday',
    },
    iCalUID: { type: 'string', description: 'iCalendar UID' },
    created: { type: 'string', description: 'Event creation time' },
    updated: { type: 'string', description: 'Event last modified time' },
    attachments: {
      type: 'json',
      description: 'File attachments [{ fileUrl, title, mimeType, iconLink, fileId }]',
    },
    status: { type: 'string', description: 'Event status' },
    summary: { type: 'string', description: 'Event or calendar title' },
    description: { type: 'string', description: 'Event or calendar description' },
    location: { type: 'string', description: 'Event or calendar location' },
    recurrence: { type: 'json', description: 'Recurrence rules (RRULE)' },
    start: { type: 'json', description: 'Event start' },
    end: { type: 'json', description: 'Event end' },
    attendees: {
      type: 'json',
      description:
        'Event attendees [{ email, displayName, responseStatus (needsAction, declined, tentative, accepted), optional, organizer, self, resource, comment, additionalGuests }]',
    },
    creator: { type: 'json', description: 'Event creator { email, displayName, self }' },
    organizer: { type: 'json', description: 'Event organizer { email, displayName, self }' },
    responseStatus: { type: 'string', description: 'Your RSVP response (respond operation)' },
    comment: { type: 'string', description: 'Your RSVP note (respond operation)' },
    events: {
      type: 'json',
      description:
        'List of events (list operation); each has the same fields as a single event (id, summary, start, end, attendees, organizer, hangoutLink, conferenceData, recurrence, reminders, visibility, status, htmlLink, and more)',
    },
    nextSyncToken: {
      type: 'string',
      description: 'Sync token for incremental sync (list operation, last page)',
    },
    eventId: { type: 'string', description: 'Deleted event ID' },
    deleted: { type: 'boolean', description: 'Whether deletion/removal was successful' },
    instances: { type: 'json', description: 'List of recurring event instances' },
    calendars: { type: 'json', description: 'List of calendars' },
    timeMin: { type: 'string', description: 'Start of the queried free/busy range' },
    timeMax: { type: 'string', description: 'End of the queried free/busy range' },
    role: { type: 'string', description: 'Granted access role (share operation)' },
    scope: { type: 'json', description: 'Grantee scope (share operation)' },
    rules: { type: 'json', description: 'List of ACL sharing rules (list sharing operation)' },
    ruleId: { type: 'string', description: 'Removed ACL rule ID (remove sharing operation)' },
    calendarId: { type: 'string', description: 'Deleted calendar ID (delete calendar operation)' },
    nextPageToken: { type: 'string', description: 'Next page token' },
    timeZone: { type: 'string', description: 'Calendar time zone' },
    calendarColors: {
      type: 'json',
      description: 'Calendar colors [{ id, background, foreground }] (get colors operation)',
    },
    eventColors: {
      type: 'json',
      description: 'Event colors [{ id, background, foreground }] (get colors operation)',
    },
    settings: {
      type: 'json',
      description: 'User settings [{ id, value }] (list settings operation)',
    },
    summaryOverride: { type: 'string', description: 'Display name set for an added calendar' },
    accessRole: { type: 'string', description: "The user's access role on an added calendar" },
    backgroundColor: { type: 'string', description: 'Added calendar background color' },
    foregroundColor: { type: 'string', description: 'Added calendar foreground color' },
    hidden: { type: 'boolean', description: 'Whether the added calendar is hidden' },
    selected: { type: 'boolean', description: "Whether the added calendar's events are shown" },
    primary: { type: 'boolean', description: 'Whether the calendar is the primary calendar' },
    dataOwner: { type: 'string', description: 'Data owner of a secondary calendar' },
  },
}

export const GoogleCalendarBlockMeta = {
  tags: ['calendar', 'scheduling', 'google-workspace'],
  url: 'https://workspace.google.com/products/calendar',
  templates: [
    {
      icon: GoogleCalendarIcon,
      title: 'Calendar meeting prep agent',
      prompt:
        'Create an agent that checks my Google Calendar each morning, researches every attendee and topic on the web, and prepares a brief for each meeting so I walk in fully prepared. Schedule it to run every weekday morning.',
      image: '/templates/meeting-prep-dark.png',
      modules: ['agent', 'scheduled', 'workflows'],
      category: 'popular',
      tags: ['founder', 'sales', 'research', 'automation'],
      featured: true,
    },
    {
      icon: GoogleCalendarIcon,
      title: 'Calendar SMS appointment reminders',
      prompt:
        'Create a scheduled workflow that checks Google Calendar each morning for appointments in the next 24 hours, and sends an SMS reminder to each attendee via Twilio with the meeting time, location, and any prep notes.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['individual', 'communication', 'automation'],
      alsoIntegrations: ['twilio_sms'],
    },
    {
      icon: GoogleCalendarIcon,
      title: 'Booking-to-calendar scheduler',
      prompt:
        'Build a workflow that on a new Calendly booking creates the matching Google Calendar event, invites the attendees, attaches the meeting agenda, and writes the event link back so both systems stay in sync.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'scheduling', 'automation'],
      alsoIntegrations: ['calendly'],
    },
    {
      icon: GoogleCalendarIcon,
      title: 'Calendar daily agenda digest',
      prompt:
        'Create a scheduled weekday workflow that lists my Google Calendar events for the day, summarizes them with attendee context and prep notes, and posts a clean morning agenda to Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['individual', 'reporting', 'communication'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: GoogleCalendarIcon,
      title: 'Calendar interview scheduler',
      prompt:
        "Build a workflow that when a candidate reaches the interview stage finds open slots across the panel's Google Calendars, creates the interview event with the video link, invites everyone, and emails the candidate the confirmation.",
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'scheduling', 'automation'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: GoogleCalendarIcon,
      title: 'Calendar meeting-load weekly report',
      prompt:
        'Create a scheduled weekly workflow that lists Google Calendar events for the team, computes total meeting hours and recurring-meeting load per person, writes the breakdown to a table, and flags anyone over the focus-time threshold.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['team', 'reporting', 'analysis'],
    },
    {
      icon: GoogleCalendarIcon,
      title: 'Calendar event note-taker prep',
      prompt:
        'Build a workflow that scans upcoming Google Calendar events for external meetings, researches each company and attendee, drafts talking points, and updates the event description so the notes travel with the invite.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'research', 'automation'],
    },
  ],
  skills: [
    {
      name: 'schedule-meeting',
      description:
        'Create a Google Calendar event with the right time, attendees, and details, sending invites.',
      content:
        '# Schedule a Meeting\n\nCreate a calendar event and invite attendees.\n\n## Steps\n1. Determine the calendar (default to `primary`), title, start and end times, location, and description from the request.\n2. Convert times to ISO 8601 with the correct timezone offset (e.g., `2025-06-03T10:00:00-08:00`).\n3. If the request is conversational (e.g., "lunch with John tomorrow at noon"), use Quick Add instead of building each field by hand.\n4. Run Create Event (or Quick Add) with the attendee emails as a comma-separated list.\n5. Set Send Email Notifications to `all` so attendees are invited.\n\n## Output\nConfirm the created event: title, start/end in a readable format, attendees, and the event link (htmlLink). If a conflict is likely, note it.',
    },
    {
      name: 'summarize-daily-agenda',
      description:
        "List today's Google Calendar events and produce a clean, ordered agenda summary.",
      content:
        '# Summarize the Daily Agenda\n\nProduce a readable agenda for a day or window.\n\n## Steps\n1. Resolve the target window into UTC ISO timestamps for Start Time Filter (timeMin) and End Time Filter (timeMax). For "today", use 00:00:00Z to 23:59:59Z.\n2. Run List Events on the chosen calendar with those filters and a reasonable Max Results.\n3. Sort events chronologically and read summary, start/end, location, and attendees for each.\n4. Flag back-to-back meetings and any event with no agenda or description.\n\n## Output\nA chronological agenda. Each line: time range, title, location (if any), and attendee count. Add a short header with total meetings and total meeting hours.',
    },
    {
      name: 'find-and-reschedule-event',
      description: 'Locate an existing event and update its time, attendees, or details.',
      content:
        '# Find and Reschedule an Event\n\nUpdate an existing calendar event.\n\n## Steps\n1. If you do not have the event ID, run List Events over a suitable window and match by title/attendees to find the event ID.\n2. Run Get Event to read the current details and confirm it is the right one.\n3. Run Update Event with only the changed fields (new start/end in ISO 8601 with offset, new attendees, new location, or title).\n4. Set Send Email Notifications to `all` so attendees see the change.\n\n## Output\nConfirm what changed (old vs new time/attendees) and return the event link. If multiple events matched, list them and ask which to update before changing anything destructive.',
    },
    {
      name: 'invite-attendees-to-event',
      description: 'Add attendees to an existing Google Calendar event and notify them.',
      content:
        '# Invite Attendees to an Event\n\nAdd people to an event without recreating it.\n\n## Steps\n1. Obtain the event ID (use List Events to find it if needed).\n2. Collect the attendee emails to add as a comma-separated list.\n3. Run Invite Attendees with Replace Existing set to `Add to existing attendees` (unless asked to replace the whole list).\n4. Set Send Email Notifications to `all`.\n\n## Output\nConfirm the added attendees and the resulting full attendee list, with the event link.',
    },
    {
      name: 'rsvp-to-event',
      description: 'Accept, decline, or tentatively accept a Google Calendar invitation.',
      content:
        '# RSVP to an Event\n\nChange your own response to an invitation without touching the guest list.\n\n## Steps\n1. Find the event with List Events over the right time window. List Events returns each occurrence of a recurring meeting with its own ID, so responding with that ID changes only that occurrence.\n2. Run Respond to Invitation (RSVP) with Response set to `Yes (accept)`, `No (decline)`, or `Maybe (tentative)`, and an optional note.\n3. Do not use Update Event or Invite Attendees to RSVP; they edit the guest list, not your response.\n\n## Output\nConfirm the event title, the occurrence start time, and the confirmed response returned by the tool.',
    },
  ],
} as const satisfies BlockMeta

export const GoogleCalendarV2BlockMeta = {
  tags: ['calendar', 'scheduling', 'google-workspace'],
  url: 'https://workspace.google.com/products/calendar',
} as const satisfies BlockMeta
