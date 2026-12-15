import { OutlookIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, NO_CHANGE_OPTION, normalizeFileInput, toolCallArg } from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/**
 * Canonical basic/advanced pairs referenced by the card sentences below. Every
 * member has to be listed, because an advanced-mode user has only the manual
 * field filled and a clause naming just the picker would silently drop.
 */
const READ_FOLDER_FIELD = ['folderSelector', 'manualFolder'] as const
const MOVE_DESTINATION_FIELD = ['destinationFolder', 'manualDestinationFolder'] as const
const COPY_DESTINATION_FIELD = ['copyDestinationFolder', 'manualCopyDestinationFolder'] as const
const CALENDAR_FIELD = ['calendarSelector', 'manualCalendarId'] as const

export const OutlookBlock: BlockConfig = {
  type: 'outlook',
  name: 'Outlook',
  description: 'Send, read, search, reply, organize, and manage Outlook email and calendar',
  authMode: AuthMode.OAuth,
  longDescription:
    'Send, draft, read, search, reply, forward, move, copy, and delete email; send drafts and create reply drafts; manage mail folders and attachments; and set categories and flags on messages. Manage automatic replies, inbox rules, categories, and contacts. Can also list calendars and list, create, update, delete, and respond to calendar events. Can be used in trigger mode to trigger a workflow when a new email is received.',
  docsLink: 'https://docs.sim.ai/integrations/outlook',
  category: 'tools',
  integrationType: IntegrationType.Email,
  triggerAllowed: true,
  bgColor: '#FFFFFF',
  icon: OutlookIcon,
  canvasPresentation: {
    defaultTitle: 'Outlook',
    /*
     * "filtered by" rather than "in": the folder list is read through
     * `folderFilterBehavior`, which can invert it to EXCLUDE, so a preposition
     * asserting membership would make the card state the opposite of what runs.
     */
    triggerSentences: {
      default: ['Run on email', { text: 'filtered by', field: 'folderIds', core: true }],
    },
    sentences: {
      byOperation: {
        send_outlook: [
          { text: 'Send', field: 'subject', core: true },
          { text: 'to', field: 'to', core: true },
          { text: ', copying', field: 'cc' },
        ],
        draft_outlook: [
          { text: 'Draft', field: 'subject', core: true },
          { text: 'to', field: 'to', core: true },
          { text: ', copying', field: 'cc' },
        ],
        read_outlook: [
          {
            text: 'Read the latest',
            field: 'maxResults',
            after: 'emails',
            core: true,
          },
          { text: 'from', field: READ_FOLDER_FIELD },
        ],
        search_outlook: [
          { text: 'Search email for', field: 'searchQuery', core: true },
          { text: ', up to', field: 'maxResults', after: 'results' },
        ],
        reply_outlook: [
          { text: 'Reply to the sender of message', field: 'actionMessageId', core: true },
          { text: ', with', field: 'comment' },
        ],
        reply_all_outlook: [
          { text: 'Reply to everyone on message', field: 'actionMessageId', core: true },
          { text: ', with', field: 'comment' },
        ],
        forward_outlook: [
          { text: 'Forward message', field: 'messageId', core: true },
          { text: 'to', field: 'to' },
        ],
        move_outlook: [
          { text: 'Move message', field: 'moveMessageId', core: true },
          { text: 'to', field: MOVE_DESTINATION_FIELD },
        ],
        copy_outlook: [
          { text: 'Copy message', field: 'copyMessageId', core: true },
          { text: 'to', field: COPY_DESTINATION_FIELD },
        ],
        mark_read_outlook: [
          { text: 'Mark message', field: 'actionMessageId', after: 'as read', core: true },
        ],
        mark_unread_outlook: [
          { text: 'Mark message', field: 'actionMessageId', after: 'as unread', core: true },
        ],
        update_message_outlook: [
          { text: 'Tag message', field: 'actionMessageId', core: true },
          { text: 'with', field: 'categories' },
          { text: ', flag set to', field: 'flagStatus' },
        ],
        delete_outlook: [{ text: 'Delete message', field: 'actionMessageId', core: true }],
        list_folders_outlook: [
          'List mail folders',
          { text: ', up to', field: 'maxResults', after: 'results' },
        ],
        create_folder_outlook: [{ text: 'Create mail folder', field: 'folderName', core: true }],
        list_attachments_outlook: [
          { text: 'List attachments on message', field: 'actionMessageId', core: true },
        ],
        get_attachment_outlook: [
          { text: 'Download attachment', field: 'attachmentId', core: true },
          { text: 'from message', field: 'actionMessageId' },
        ],
        list_events_calendar: [
          'List calendar events',
          { text: 'in', field: CALENDAR_FIELD },
          { text: ', from', field: 'calWindowStart' },
          { text: 'until', field: 'calWindowEnd' },
        ],
        get_event_calendar: [{ text: 'Read calendar event', field: 'calEventId', core: true }],
        create_event_calendar: [
          { text: 'Create event', field: 'calSubject', core: true },
          { text: 'in', field: CALENDAR_FIELD },
          { text: ', starting', field: 'calStartDateTime' },
        ],
        update_event_calendar: [
          { text: 'Update calendar event', field: 'calEventId', core: true },
          { text: ', renaming it to', field: 'calSubject' },
          { text: ', starting', field: 'calStartDateTime' },
        ],
        delete_event_calendar: [{ text: 'Delete calendar event', field: 'calEventId', core: true }],
        list_calendars_outlook: ['List calendars'],
        send_draft_outlook: [{ text: 'Send draft', field: 'actionMessageId', core: true }],
        create_reply_draft_outlook: [
          { text: 'Draft a reply to message', field: 'actionMessageId', core: true },
          { text: ', with', field: 'comment' },
        ],
        get_auto_replies_outlook: ['Read automatic reply settings'],
        set_auto_replies_outlook: [
          { text: 'Set automatic replies to', field: 'autoReplyStatus', core: true },
          { text: ', from', field: 'autoReplyStart' },
          { text: 'until', field: 'autoReplyEnd' },
        ],
        list_rules_outlook: ['List inbox rules'],
        create_rule_outlook: [{ text: 'Create inbox rule', field: 'ruleName', core: true }],
        update_rule_outlook: [
          { text: 'Update inbox rule', field: 'ruleId', core: true },
          { text: ', renaming it to', field: 'ruleName' },
        ],
        delete_rule_outlook: [{ text: 'Delete inbox rule', field: 'ruleId', core: true }],
        list_categories_outlook: ['List categories'],
        create_category_outlook: [
          { text: 'Create category', field: 'categoryName', core: true },
          { text: 'colored', field: 'categoryColor' },
        ],
        list_contacts_outlook: [
          'List contacts',
          { text: ', up to', field: 'maxResults', after: 'results' },
        ],
        create_contact_outlook: [
          { text: 'Create contact', field: 'contactGivenName', core: true },
          { text: 'at', field: 'contactCompany' },
        ],
        respond_calendar: [
          { text: 'Set the invite response for event', field: 'calEventId', core: true },
          { text: 'to', field: 'calResponseType' },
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
        { label: 'Send Email', id: 'send_outlook' },
        { label: 'Draft Email', id: 'draft_outlook' },
        { label: 'Read Email', id: 'read_outlook' },
        { label: 'Search Email', id: 'search_outlook' },
        { label: 'Reply to Email', id: 'reply_outlook' },
        { label: 'Reply All', id: 'reply_all_outlook' },
        { label: 'Forward Email', id: 'forward_outlook' },
        { label: 'Move Email', id: 'move_outlook' },
        { label: 'Copy Email', id: 'copy_outlook' },
        { label: 'Mark as Read', id: 'mark_read_outlook' },
        { label: 'Mark as Unread', id: 'mark_unread_outlook' },
        { label: 'Set Categories & Flag', id: 'update_message_outlook' },
        { label: 'Delete Email', id: 'delete_outlook' },
        { label: 'Send Draft', id: 'send_draft_outlook' },
        { label: 'Create Reply Draft', id: 'create_reply_draft_outlook' },
        { label: 'List Folders', id: 'list_folders_outlook' },
        { label: 'Create Folder', id: 'create_folder_outlook' },
        { label: 'List Attachments', id: 'list_attachments_outlook' },
        { label: 'Get Attachment', id: 'get_attachment_outlook' },
        { label: 'Get Automatic Replies', id: 'get_auto_replies_outlook' },
        { label: 'Set Automatic Replies', id: 'set_auto_replies_outlook' },
        { label: 'List Inbox Rules', id: 'list_rules_outlook' },
        { label: 'Create Inbox Rule', id: 'create_rule_outlook' },
        { label: 'Update Inbox Rule', id: 'update_rule_outlook' },
        { label: 'Delete Inbox Rule', id: 'delete_rule_outlook' },
        { label: 'List Categories', id: 'list_categories_outlook' },
        { label: 'Create Category', id: 'create_category_outlook' },
        { label: 'List Contacts', id: 'list_contacts_outlook' },
        { label: 'Create Contact', id: 'create_contact_outlook' },
        { label: 'List Calendars', id: 'list_calendars_outlook' },
        { label: 'List Calendar Events', id: 'list_events_calendar' },
        { label: 'Get Calendar Event', id: 'get_event_calendar' },
        { label: 'Create Event', id: 'create_event_calendar' },
        { label: 'Update Event', id: 'update_event_calendar' },
        { label: 'Delete Event', id: 'delete_event_calendar' },
        { label: 'Respond to Invite', id: 'respond_calendar' },
      ],
      value: () => 'send_outlook',
    },
    {
      id: 'credential',
      title: 'Microsoft Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'outlook',
      requiredScopes: getDefaultToolScopesForProvider('outlook'),
      placeholder: 'Select Microsoft account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Microsoft Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'to',
      title: 'To',
      canvasNoun: 'a recipient',
      type: 'short-input',
      placeholder: 'Recipient email address',
      condition: {
        field: 'operation',
        value: ['send_outlook', 'draft_outlook', 'forward_outlook'],
      },
      required: true,
    },
    {
      id: 'messageId',
      title: 'Message ID',
      type: 'short-input',
      placeholder: 'Message ID to forward',
      condition: { field: 'operation', value: ['forward_outlook'] },
      required: true,
    },
    {
      id: 'comment',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Message to include when forwarding or replying',
      condition: {
        field: 'operation',
        value: [
          'forward_outlook',
          'reply_outlook',
          'reply_all_outlook',
          'create_reply_draft_outlook',
        ],
      },
      required: false,
    },
    {
      id: 'subject',
      title: 'Subject',
      type: 'short-input',
      placeholder: 'Email subject',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      required: true,
    },
    {
      id: 'body',
      title: 'Body',
      type: 'long-input',
      placeholder: 'Email content',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      required: true,
    },
    {
      id: 'contentType',
      title: 'Content Type',
      type: 'dropdown',
      options: [
        { label: 'Plain Text', id: 'text' },
        { label: 'HTML', id: 'html' },
      ],
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      value: () => 'text',
      required: false,
    },
    {
      id: 'attachmentFiles',
      title: 'Attachments',
      type: 'file-upload',
      canonicalParamId: 'attachments',
      placeholder: 'Upload files to attach',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      mode: 'basic',
      multiple: true,
      required: false,
    },
    {
      id: 'attachmentReference',
      title: 'Attachments',
      type: 'short-input',
      canonicalParamId: 'attachments',
      placeholder: 'Reference files from previous blocks',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'replyToMessageId',
      title: 'Reply to Message ID',
      type: 'short-input',
      placeholder: 'Message ID to reply to (for threading)',
      condition: { field: 'operation', value: ['send_outlook'] },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'cc',
      title: 'CC',
      type: 'short-input',
      placeholder: 'CC recipients (comma-separated)',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'bcc',
      title: 'BCC',
      type: 'short-input',
      placeholder: 'BCC recipients (comma-separated)',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'replyTo',
      title: 'Reply-To',
      type: 'short-input',
      placeholder: 'Addresses replies should go to (comma-separated)',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'mailImportance',
      title: 'Importance',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Low', id: 'low' },
        { label: 'Normal', id: 'normal' },
        { label: 'High', id: 'high' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['send_outlook', 'draft_outlook'] },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'replyCc',
      title: 'CC',
      type: 'short-input',
      placeholder: 'CC recipients (comma-separated)',
      condition: { field: 'operation', value: ['reply_outlook', 'forward_outlook'] },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'replyBcc',
      title: 'BCC',
      type: 'short-input',
      placeholder: 'BCC recipients (comma-separated)',
      condition: {
        field: 'operation',
        value: ['reply_outlook', 'reply_all_outlook', 'forward_outlook'],
      },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'folderSelector',
      title: 'Folder',
      type: 'folder-selector',
      canonicalParamId: 'folder',
      serviceId: 'outlook',
      selectorKey: 'outlook.folders',
      requiredScopes: getDefaultToolScopesForProvider('outlook'),
      placeholder: 'Select Outlook folder',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'read_outlook' },
    },
    {
      id: 'manualFolder',
      title: 'Folder',
      type: 'short-input',
      canonicalParamId: 'folder',
      placeholder: 'Enter Outlook folder name (e.g., INBOX, SENT, or custom folder)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'read_outlook' },
    },
    {
      id: 'maxResults',
      title: 'Number of Results',
      type: 'short-input',
      placeholder: 'Number of results to retrieve',
      condition: {
        field: 'operation',
        value: ['read_outlook', 'search_outlook', 'list_folders_outlook', 'list_contacts_outlook'],
      },
    },
    {
      id: 'mailPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'nextLink from a previous response',
      condition: {
        field: 'operation',
        value: [
          'read_outlook',
          'search_outlook',
          'list_contacts_outlook',
          'list_calendars_outlook',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'includeAttachments',
      title: 'Include Attachments',
      type: 'switch',
      condition: { field: 'operation', value: 'read_outlook' },
    },
    {
      id: 'moveMessageId',
      title: 'Message ID',
      type: 'short-input',
      placeholder: 'ID of the email to move',
      condition: { field: 'operation', value: 'move_outlook' },
      required: true,
    },
    {
      id: 'destinationFolder',
      title: 'Move To Folder',
      type: 'folder-selector',
      canonicalParamId: 'destinationId',
      serviceId: 'outlook',
      selectorKey: 'outlook.folders',
      requiredScopes: getDefaultToolScopesForProvider('outlook'),
      placeholder: 'Select destination folder',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'move_outlook' },
      required: true,
    },
    {
      id: 'manualDestinationFolder',
      title: 'Move To Folder',
      type: 'short-input',
      canonicalParamId: 'destinationId',
      placeholder: 'Enter folder ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'move_outlook' },
      required: true,
    },
    {
      id: 'actionMessageId',
      title: 'Message ID',
      type: 'short-input',
      placeholder: 'ID of the email',
      condition: {
        field: 'operation',
        value: [
          'mark_read_outlook',
          'mark_unread_outlook',
          'delete_outlook',
          'reply_outlook',
          'reply_all_outlook',
          'update_message_outlook',
          'list_attachments_outlook',
          'get_attachment_outlook',
          'send_draft_outlook',
          'create_reply_draft_outlook',
        ],
      },
      required: true,
    },
    {
      id: 'copyMessageId',
      title: 'Message ID',
      type: 'short-input',
      placeholder: 'ID of the email to copy',
      condition: { field: 'operation', value: 'copy_outlook' },
      required: true,
    },
    {
      id: 'copyDestinationFolder',
      title: 'Copy To Folder',
      type: 'folder-selector',
      canonicalParamId: 'copyDestinationId',
      serviceId: 'outlook',
      selectorKey: 'outlook.folders',
      requiredScopes: getDefaultToolScopesForProvider('outlook'),
      placeholder: 'Select destination folder',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'copy_outlook' },
      required: true,
    },
    {
      id: 'manualCopyDestinationFolder',
      title: 'Copy To Folder',
      type: 'short-input',
      canonicalParamId: 'copyDestinationId',
      placeholder: 'Enter folder ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'copy_outlook' },
      required: true,
    },
    {
      id: 'searchQuery',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Text to search across subject, body, sender, and recipients',
      condition: { field: 'operation', value: 'search_outlook' },
      required: true,
    },
    {
      id: 'includeHiddenFolders',
      title: 'Include Hidden Folders',
      type: 'switch',
      condition: { field: 'operation', value: 'list_folders_outlook' },
      mode: 'advanced',
    },
    {
      id: 'folderName',
      title: 'Folder Name',
      type: 'short-input',
      placeholder: 'Name of the new folder',
      condition: { field: 'operation', value: 'create_folder_outlook' },
      required: true,
    },
    {
      id: 'folderIsHidden',
      title: 'Hidden Folder',
      type: 'switch',
      condition: { field: 'operation', value: 'create_folder_outlook' },
      mode: 'advanced',
    },
    {
      id: 'attachmentId',
      title: 'Attachment ID',
      type: 'short-input',
      placeholder: 'ID of the attachment to retrieve',
      condition: { field: 'operation', value: 'get_attachment_outlook' },
      required: true,
    },
    {
      id: 'categories',
      title: 'Categories',
      type: 'short-input',
      placeholder: 'Comma-separated category names (replaces existing categories)',
      condition: { field: 'operation', value: 'update_message_outlook' },
      required: false,
    },
    {
      id: 'flagStatus',
      title: 'Flag Status',
      type: 'dropdown',
      options: [
        NO_CHANGE_OPTION,
        { label: 'Not Flagged', id: 'notFlagged' },
        { label: 'Flagged', id: 'flagged' },
        { label: 'Complete', id: 'complete' },
      ],
      condition: { field: 'operation', value: 'update_message_outlook' },
      required: false,
    },
    {
      id: 'importance',
      title: 'Importance',
      type: 'dropdown',
      options: [
        NO_CHANGE_OPTION,
        { label: 'Low', id: 'low' },
        { label: 'Normal', id: 'normal' },
        { label: 'High', id: 'high' },
      ],
      condition: { field: 'operation', value: 'update_message_outlook' },
      mode: 'advanced',
      required: false,
    },
    // Only list/create are calendar-scoped: event IDs are unique per mailbox, so
    // get/update/delete/respond address /me/events/{id} directly.
    {
      id: 'calendarSelector',
      title: 'Calendar',
      type: 'file-selector',
      canonicalParamId: 'calendarId',
      serviceId: 'outlook',
      selectorKey: 'outlook.calendars',
      requiredScopes: getDefaultToolScopesForProvider('outlook'),
      placeholder: 'Select calendar (defaults to your default calendar)',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: ['list_events_calendar', 'create_event_calendar'],
      },
    },
    {
      id: 'manualCalendarId',
      title: 'Calendar',
      type: 'short-input',
      canonicalParamId: 'calendarId',
      placeholder: 'Enter calendar ID (leave blank for the default calendar)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['list_events_calendar', 'create_event_calendar'],
      },
    },
    {
      id: 'calEventId',
      title: 'Event ID',
      type: 'short-input',
      placeholder: 'ID of the calendar event',
      condition: {
        field: 'operation',
        value: [
          'get_event_calendar',
          'update_event_calendar',
          'delete_event_calendar',
          'respond_calendar',
        ],
      },
      required: true,
    },
    // Required: calendarView needs both bounds.
    {
      id: 'calWindowStart',
      title: 'Start of Window',
      type: 'short-input',
      placeholder: '2025-06-03T00:00:00-08:00',
      condition: { field: 'operation', value: 'list_events_calendar' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset for the START of a calendar time window, based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "this week" -> Monday of the current week at 00:00:00 with local timezone offset
- "today" -> today's date at 00:00:00 with local timezone offset
- "the next 30 days" -> the current date and time with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the window start (e.g., "this week", "today")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'calWindowEnd',
      title: 'End of Window',
      type: 'short-input',
      placeholder: '2025-06-10T00:00:00-08:00',
      condition: { field: 'operation', value: 'list_events_calendar' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset for the END of a calendar time window, based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "this week" -> the Monday after the current week at 00:00:00 with local timezone offset
- "today" -> tomorrow's date at 00:00:00 with local timezone offset
- "the next 30 days" -> the current date plus 30 days with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the window end (e.g., "end of this week", "in 30 days")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'calMaxResults',
      title: 'Number of Results',
      type: 'short-input',
      placeholder: 'Number of events to retrieve (default: 10, max: 100)',
      condition: { field: 'operation', value: 'list_events_calendar' },
    },
    {
      id: 'calOrderBy',
      title: 'Order By',
      type: 'short-input',
      placeholder: 'start/dateTime',
      condition: { field: 'operation', value: 'list_events_calendar' },
      mode: 'advanced',
    },
    {
      id: 'calPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'nextLink from a previous response (window fields are then ignored)',
      condition: { field: 'operation', value: 'list_events_calendar' },
      mode: 'advanced',
    },
    {
      id: 'calSubject',
      title: 'Subject',
      type: 'short-input',
      placeholder: 'Event title',
      condition: { field: 'operation', value: 'create_event_calendar' },
      required: true,
    },
    {
      id: 'calStartDateTime',
      title: 'Start Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T10:00:00-08:00',
      condition: { field: 'operation', value: 'create_event_calendar' },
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
        placeholder: 'Describe the start time (e.g., "tomorrow at 2pm")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'calEndDateTime',
      title: 'End Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T11:00:00-08:00',
      condition: { field: 'operation', value: 'create_event_calendar' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "tomorrow at 3pm" -> Calculate tomorrow's date at 15:00:00 with local timezone offset
- "an hour after the start" -> Calculate the start time + 1 hour with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end time (e.g., "an hour later")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'calSubject',
      title: 'New Subject',
      type: 'short-input',
      placeholder: 'Updated event title',
      condition: { field: 'operation', value: 'update_event_calendar' },
      required: false,
    },
    {
      id: 'calStartDateTime',
      title: 'New Start Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T10:00:00-08:00',
      condition: { field: 'operation', value: 'update_event_calendar' },
      required: false,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "tomorrow at 2pm" -> Calculate tomorrow's date at 14:00:00 with local timezone offset
- "push it back an hour" -> Calculate the existing start + 1 hour with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the new start time...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'calEndDateTime',
      title: 'New End Date & Time',
      type: 'short-input',
      placeholder: '2025-06-03T11:00:00-08:00',
      condition: { field: 'operation', value: 'update_event_calendar' },
      required: false,
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp with timezone offset based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS+HH:MM or YYYY-MM-DDTHH:MM:SS-HH:MM
Examples:
- "tomorrow at 3pm" -> Calculate tomorrow's date at 15:00:00 with local timezone offset
- "extend it by 30 minutes" -> Calculate the existing end + 30 minutes with local timezone offset

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the new end time...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'calBody',
      title: 'Body',
      type: 'long-input',
      placeholder: 'Event description',
      condition: {
        field: 'operation',
        value: ['create_event_calendar', 'update_event_calendar'],
      },
      required: false,
    },
    {
      id: 'calContentType',
      title: 'Body Content Type',
      type: 'dropdown',
      options: [
        { label: 'Plain Text', id: 'text' },
        { label: 'HTML', id: 'html' },
      ],
      condition: {
        field: 'operation',
        value: ['create_event_calendar', 'update_event_calendar'],
      },
      value: () => 'text',
      mode: 'advanced',
      required: false,
    },
    {
      id: 'calLocation',
      title: 'Location',
      type: 'short-input',
      placeholder: 'Event location',
      condition: {
        field: 'operation',
        value: ['create_event_calendar', 'update_event_calendar'],
      },
      required: false,
    },
    {
      id: 'calAttendees',
      title: 'Attendees',
      type: 'short-input',
      placeholder: 'Attendee emails (comma-separated)',
      condition: {
        field: 'operation',
        value: ['create_event_calendar', 'update_event_calendar'],
      },
      required: false,
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of attendee email addresses based on the user's description.
Use only valid email addresses, separated by ", " with no trailing comma.
Example: john@example.com, jane@example.com

Return ONLY the comma-separated email list - no explanations, no extra text.`,
        placeholder: 'Describe who should attend...',
      },
    },
    {
      id: 'calTimeZone',
      title: 'Time Zone',
      type: 'short-input',
      placeholder: 'America/Los_Angeles',
      condition: {
        field: 'operation',
        value: ['create_event_calendar', 'update_event_calendar'],
      },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'calIsAllDay',
      title: 'All Day',
      type: 'switch',
      condition: {
        field: 'operation',
        value: ['create_event_calendar', 'update_event_calendar'],
      },
      mode: 'advanced',
    },
    {
      id: 'calIsOnlineMeeting',
      title: 'Add Online Meeting',
      type: 'switch',
      condition: {
        field: 'operation',
        value: ['create_event_calendar', 'update_event_calendar'],
      },
      mode: 'advanced',
    },
    {
      id: 'calResponseType',
      title: 'Response',
      type: 'dropdown',
      options: [
        { label: 'Accept', id: 'accept' },
        { label: 'Tentative', id: 'tentativelyAccept' },
        { label: 'Decline', id: 'decline' },
      ],
      condition: { field: 'operation', value: 'respond_calendar' },
      value: () => 'accept',
      required: true,
    },
    {
      id: 'calComment',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Optional message to the organizer',
      condition: { field: 'operation', value: 'respond_calendar' },
      required: false,
    },
    // A switch would render OFF while Graph's default is to notify, so this is a dropdown
    // whose visible default matches the behavior.
    {
      id: 'calSendResponse',
      title: 'Send Response to Organizer',
      type: 'dropdown',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      condition: { field: 'operation', value: 'respond_calendar' },
      value: () => 'true',
      mode: 'advanced',
      required: false,
    },
    {
      id: 'replyAllDraft',
      title: 'Reply All',
      type: 'switch',
      condition: { field: 'operation', value: 'create_reply_draft_outlook' },
    },
    {
      id: 'autoReplyStatus',
      title: 'Automatic Replies',
      type: 'dropdown',
      options: [
        { label: 'Off', id: 'disabled' },
        { label: 'On', id: 'alwaysEnabled' },
        { label: 'Scheduled', id: 'scheduled' },
      ],
      value: () => 'alwaysEnabled',
      condition: { field: 'operation', value: 'set_auto_replies_outlook' },
      required: true,
    },
    {
      id: 'autoReplyInternalMessage',
      title: 'Reply to People Inside My Organization',
      type: 'long-input',
      placeholder: 'I am out of the office until ...',
      condition: { field: 'operation', value: 'set_auto_replies_outlook' },
    },
    {
      id: 'autoReplyExternalMessage',
      title: 'Reply to People Outside My Organization',
      type: 'long-input',
      placeholder: 'Leave blank to keep the current external reply',
      condition: { field: 'operation', value: 'set_auto_replies_outlook' },
    },
    {
      id: 'autoReplyAudience',
      title: 'External Senders',
      type: 'dropdown',
      options: [
        { label: 'Unchanged', id: '' },
        { label: 'Nobody', id: 'none' },
        { label: 'My contacts only', id: 'contactsOnly' },
        { label: 'Everyone', id: 'all' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'set_auto_replies_outlook' },
      mode: 'advanced',
    },
    {
      id: 'autoReplyStart',
      title: 'Start',
      type: 'short-input',
      placeholder: '2026-12-24T09:00:00',
      condition: {
        field: 'operation',
        value: 'set_auto_replies_outlook',
        and: { field: 'autoReplyStatus', value: 'scheduled' },
      },
      required: true,
    },
    {
      id: 'autoReplyEnd',
      title: 'End',
      type: 'short-input',
      placeholder: '2027-01-02T09:00:00',
      condition: {
        field: 'operation',
        value: 'set_auto_replies_outlook',
        and: { field: 'autoReplyStatus', value: 'scheduled' },
      },
      required: true,
    },
    {
      id: 'autoReplyTimeZone',
      title: 'Time Zone',
      type: 'short-input',
      placeholder: 'UTC (e.g., Pacific Standard Time)',
      condition: {
        field: 'operation',
        value: 'set_auto_replies_outlook',
        and: { field: 'autoReplyStatus', value: 'scheduled' },
      },
      mode: 'advanced',
    },
    {
      id: 'ruleId',
      title: 'Rule ID',
      type: 'short-input',
      placeholder: 'ID of the inbox rule (from List Inbox Rules)',
      condition: { field: 'operation', value: ['update_rule_outlook', 'delete_rule_outlook'] },
      required: true,
    },
    {
      id: 'ruleName',
      title: 'Rule Name',
      type: 'short-input',
      placeholder: 'Name of the rule',
      condition: { field: 'operation', value: ['create_rule_outlook', 'update_rule_outlook'] },
      required: { field: 'operation', value: 'create_rule_outlook' },
    },
    {
      id: 'ruleSequence',
      title: 'Order',
      type: 'short-input',
      placeholder: 'Order among your rules (1 runs first)',
      condition: { field: 'operation', value: ['create_rule_outlook', 'update_rule_outlook'] },
      required: { field: 'operation', value: 'create_rule_outlook' },
    },
    {
      id: 'ruleConditions',
      title: 'Conditions',
      type: 'code',
      language: 'json',
      placeholder: '{"senderContains": ["billing@"], "subjectContains": ["invoice"]}',
      condition: { field: 'operation', value: ['create_rule_outlook', 'update_rule_outlook'] },
    },
    {
      id: 'ruleActions',
      title: 'Actions',
      type: 'code',
      language: 'json',
      placeholder: '{"moveToFolder": "<folder ID>", "markAsRead": true}',
      condition: { field: 'operation', value: ['create_rule_outlook', 'update_rule_outlook'] },
      required: { field: 'operation', value: 'create_rule_outlook' },
    },
    {
      id: 'ruleExceptions',
      title: 'Exceptions',
      type: 'code',
      language: 'json',
      placeholder: '{"importance": "high"}',
      condition: { field: 'operation', value: ['create_rule_outlook', 'update_rule_outlook'] },
      mode: 'advanced',
    },
    {
      id: 'ruleEnabled',
      title: 'Enabled',
      type: 'dropdown',
      options: [
        { label: 'Unchanged', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['create_rule_outlook', 'update_rule_outlook'] },
      mode: 'advanced',
    },
    {
      id: 'categoryName',
      title: 'Category Name',
      type: 'short-input',
      placeholder: 'Name of the category',
      condition: { field: 'operation', value: 'create_category_outlook' },
      required: true,
    },
    {
      id: 'categoryColor',
      title: 'Color',
      type: 'short-input',
      placeholder: 'preset0 to preset24, or none',
      condition: { field: 'operation', value: 'create_category_outlook' },
    },
    {
      id: 'contactGivenName',
      title: 'First Name',
      type: 'short-input',
      placeholder: 'First name',
      condition: { field: 'operation', value: 'create_contact_outlook' },
    },
    {
      id: 'contactSurname',
      title: 'Last Name',
      type: 'short-input',
      placeholder: 'Last name',
      condition: { field: 'operation', value: 'create_contact_outlook' },
    },
    {
      id: 'contactEmails',
      title: 'Email Addresses',
      type: 'short-input',
      placeholder: 'Comma-separated email addresses',
      condition: { field: 'operation', value: 'create_contact_outlook' },
    },
    {
      id: 'contactBusinessPhones',
      title: 'Business Phones',
      type: 'short-input',
      placeholder: 'Comma-separated phone numbers',
      condition: { field: 'operation', value: 'create_contact_outlook' },
      mode: 'advanced',
    },
    {
      id: 'contactMobilePhone',
      title: 'Mobile Phone',
      type: 'short-input',
      placeholder: 'Mobile phone number',
      condition: { field: 'operation', value: 'create_contact_outlook' },
      mode: 'advanced',
    },
    {
      id: 'contactCompany',
      title: 'Company',
      type: 'short-input',
      placeholder: 'Company name',
      condition: { field: 'operation', value: 'create_contact_outlook' },
    },
    {
      id: 'contactJobTitle',
      title: 'Job Title',
      type: 'short-input',
      placeholder: 'Job title',
      condition: { field: 'operation', value: 'create_contact_outlook' },
      mode: 'advanced',
    },
    ...getTrigger('outlook_poller').subBlocks,
  ],
  tools: {
    access: [
      'outlook_send',
      'outlook_draft',
      'outlook_read',
      'outlook_search',
      'outlook_reply',
      'outlook_reply_all',
      'outlook_forward',
      'outlook_move',
      'outlook_copy',
      'outlook_mark_read',
      'outlook_mark_unread',
      'outlook_update_message',
      'outlook_delete',
      'outlook_list_folders',
      'outlook_create_folder',
      'outlook_list_attachments',
      'outlook_get_attachment',
      'outlook_calendar_list_events',
      'outlook_calendar_get_event',
      'outlook_calendar_create_event',
      'outlook_calendar_update_event',
      'outlook_calendar_delete_event',
      'outlook_calendar_respond',
      'outlook_list_calendars',
      'outlook_send_draft',
      'outlook_create_reply_draft',
      'outlook_get_auto_replies',
      'outlook_set_auto_replies',
      'outlook_list_rules',
      'outlook_create_rule',
      'outlook_update_rule',
      'outlook_delete_rule',
      'outlook_list_categories',
      'outlook_create_category',
      'outlook_list_contacts',
      'outlook_create_contact',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'send_outlook':
            return 'outlook_send'
          case 'read_outlook':
            return 'outlook_read'
          case 'draft_outlook':
            return 'outlook_draft'
          case 'forward_outlook':
            return 'outlook_forward'
          case 'move_outlook':
            return 'outlook_move'
          case 'mark_read_outlook':
            return 'outlook_mark_read'
          case 'mark_unread_outlook':
            return 'outlook_mark_unread'
          case 'delete_outlook':
            return 'outlook_delete'
          case 'copy_outlook':
            return 'outlook_copy'
          case 'search_outlook':
            return 'outlook_search'
          case 'reply_outlook':
            return 'outlook_reply'
          case 'reply_all_outlook':
            return 'outlook_reply_all'
          case 'update_message_outlook':
            return 'outlook_update_message'
          case 'list_folders_outlook':
            return 'outlook_list_folders'
          case 'create_folder_outlook':
            return 'outlook_create_folder'
          case 'list_attachments_outlook':
            return 'outlook_list_attachments'
          case 'get_attachment_outlook':
            return 'outlook_get_attachment'
          case 'list_events_calendar':
            return 'outlook_calendar_list_events'
          case 'get_event_calendar':
            return 'outlook_calendar_get_event'
          case 'create_event_calendar':
            return 'outlook_calendar_create_event'
          case 'update_event_calendar':
            return 'outlook_calendar_update_event'
          case 'delete_event_calendar':
            return 'outlook_calendar_delete_event'
          case 'respond_calendar':
            return 'outlook_calendar_respond'
          case 'list_calendars_outlook':
            return 'outlook_list_calendars'
          case 'send_draft_outlook':
            return 'outlook_send_draft'
          case 'create_reply_draft_outlook':
            return 'outlook_create_reply_draft'
          case 'get_auto_replies_outlook':
            return 'outlook_get_auto_replies'
          case 'set_auto_replies_outlook':
            return 'outlook_set_auto_replies'
          case 'list_rules_outlook':
            return 'outlook_list_rules'
          case 'create_rule_outlook':
            return 'outlook_create_rule'
          case 'update_rule_outlook':
            return 'outlook_update_rule'
          case 'delete_rule_outlook':
            return 'outlook_delete_rule'
          case 'list_categories_outlook':
            return 'outlook_list_categories'
          case 'create_category_outlook':
            return 'outlook_create_category'
          case 'list_contacts_outlook':
            return 'outlook_list_contacts'
          case 'create_contact_outlook':
            return 'outlook_create_contact'
          default:
            throw new Error(`Invalid Outlook operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const {
          oauthCredential,
          folder,
          destinationId,
          copyDestinationId,
          attachments,
          moveMessageId,
          actionMessageId,
          copyMessageId,
          searchQuery,
          folderName,
          folderIsHidden,
          includeHiddenFolders,
          categories,
          maxResults,
          calendarId,
          calEventId,
          calWindowStart,
          calWindowEnd,
          calMaxResults,
          calOrderBy,
          calPageToken,
          calSubject,
          calStartDateTime,
          calEndDateTime,
          calBody,
          calContentType,
          calLocation,
          calAttendees,
          calTimeZone,
          calIsAllDay,
          calIsOnlineMeeting,
          calResponseType,
          calComment,
          calSendResponse,
          mailImportance,
          replyCc,
          replyBcc,
          mailPageToken,
          replyAllDraft,
          autoReplyStatus,
          autoReplyInternalMessage,
          autoReplyExternalMessage,
          autoReplyAudience,
          autoReplyStart,
          autoReplyEnd,
          autoReplyTimeZone,
          ruleId,
          ruleName,
          ruleSequence,
          ruleConditions,
          ruleActions,
          ruleExceptions,
          ruleEnabled,
          categoryName,
          categoryColor,
          contactGivenName,
          contactSurname,
          contactEmails,
          contactBusinessPhones,
          contactMobilePhone,
          contactCompany,
          contactJobTitle,
          ...rest
        } = params

        const operation = mapperOperation(params, context)

        // Agent calls may deliver booleans as the strings "true"/"false"
        const toBool = (value: unknown): boolean => value === true || value === 'true'

        const isSet = (value: unknown): boolean =>
          value !== undefined && value !== null && value !== ''

        /** The dedicated block field when set, else the model's arg under the tool's own name. */
        const fieldOrToolArg = (field: unknown, toolArg: unknown): unknown =>
          isSet(field) ? field : toolCallArg(context, toolArg)

        const effectiveFolder = folder ? String(folder).trim() : ''

        const normalizedAttachments = normalizeFileInput(attachments)
        if (normalizedAttachments) {
          rest.attachments = normalizedAttachments
        }

        if (maxResults != null && maxResults !== '') {
          rest.maxResults = Number(maxResults)
        }

        if (operation === 'read_outlook') {
          rest.folder = effectiveFolder || 'INBOX'
        }

        if (['send_outlook', 'draft_outlook'].includes(operation)) {
          rest.importance = mailImportance || toolCallArg(context, rest.importance) || null
        }

        // Assign explicitly so a cc/bcc/importance stored for another operation never reaches these tools
        if (['reply_outlook', 'reply_all_outlook', 'forward_outlook'].includes(operation)) {
          rest.cc =
            operation === 'reply_all_outlook'
              ? null
              : replyCc || toolCallArg(context, rest.cc) || null
          rest.bcc = replyBcc || toolCallArg(context, rest.bcc) || null
          rest.importance = undefined
        }

        if (operation === 'search_outlook' && searchQuery) {
          rest.query = String(searchQuery).trim()
        }

        if (operation === 'list_folders_outlook') {
          rest.includeHiddenFolders = toBool(includeHiddenFolders)
        }

        if (operation === 'create_folder_outlook') {
          if (folderName) {
            rest.displayName = String(folderName).trim()
          }
          rest.isHidden = toBool(fieldOrToolArg(folderIsHidden, rest.isHidden))
        }

        if (operation === 'move_outlook') {
          if (moveMessageId) {
            rest.messageId = moveMessageId
          }
          const effectiveDestinationId = destinationId ? String(destinationId).trim() : ''
          if (effectiveDestinationId) {
            rest.destinationId = effectiveDestinationId
          }
        }

        if (
          [
            'mark_read_outlook',
            'mark_unread_outlook',
            'delete_outlook',
            'reply_outlook',
            'reply_all_outlook',
            'update_message_outlook',
            'list_attachments_outlook',
            'get_attachment_outlook',
            'send_draft_outlook',
            'create_reply_draft_outlook',
          ].includes(operation)
        ) {
          if (actionMessageId) {
            rest.messageId = actionMessageId
          }
        }

        if (operation === 'update_message_outlook' && categories != null && categories !== '') {
          rest.categories = categories
        }

        if (operation === 'copy_outlook') {
          if (copyMessageId) {
            rest.messageId = copyMessageId
          }
          // copyDestinationId is the canonical param - map it to destinationId for the tool
          const effectiveCopyDestinationId = copyDestinationId
            ? String(copyDestinationId).trim()
            : ''
          if (effectiveCopyDestinationId) {
            rest.destinationId = effectiveCopyDestinationId
          }
        }

        // Blank means the default calendar, so only forward it when the user actually picked one.
        if (['list_events_calendar', 'create_event_calendar'].includes(operation)) {
          const effectiveCalendarId = calendarId ? String(calendarId).trim() : ''
          if (effectiveCalendarId) {
            rest.calendarId = effectiveCalendarId
          }
        }

        if (operation === 'list_events_calendar') {
          if (calWindowStart) rest.startDateTime = String(calWindowStart).trim()
          if (calWindowEnd) rest.endDateTime = String(calWindowEnd).trim()
          if (isSet(calMaxResults)) rest.maxResults = Number(calMaxResults)
          if (calOrderBy) rest.orderBy = String(calOrderBy).trim()
          if (calPageToken) rest.pageToken = String(calPageToken).trim()
        }

        if (
          [
            'get_event_calendar',
            'update_event_calendar',
            'delete_event_calendar',
            'respond_calendar',
          ].includes(operation)
        ) {
          if (calEventId) rest.eventId = String(calEventId).trim()
        }

        if (operation === 'create_event_calendar') {
          if (calSubject) rest.subject = calSubject
          if (calStartDateTime) rest.startDateTime = String(calStartDateTime).trim()
          if (calEndDateTime) rest.endDateTime = String(calEndDateTime).trim()
          if (isSet(calBody)) rest.body = calBody
          if (calContentType) rest.contentType = calContentType
          if (isSet(calLocation)) rest.location = calLocation
          if (isSet(calAttendees)) rest.attendees = calAttendees
          if (calTimeZone) rest.timeZone = String(calTimeZone).trim()
          rest.isAllDay = toBool(fieldOrToolArg(calIsAllDay, rest.isAllDay))
          rest.isOnlineMeeting = toBool(fieldOrToolArg(calIsOnlineMeeting, rest.isOnlineMeeting))
        }

        if (operation === 'update_event_calendar') {
          if (isSet(calSubject)) rest.subject = calSubject
          if (calStartDateTime) rest.startDateTime = String(calStartDateTime).trim()
          if (calEndDateTime) rest.endDateTime = String(calEndDateTime).trim()
          if (isSet(calBody)) rest.body = calBody
          if (calContentType) rest.contentType = calContentType
          if (isSet(calLocation)) rest.location = calLocation
          if (isSet(calAttendees)) rest.attendees = calAttendees
          if (calTimeZone) rest.timeZone = String(calTimeZone).trim()
          if (isSet(calIsAllDay)) rest.isAllDay = toBool(calIsAllDay)
          if (isSet(calIsOnlineMeeting)) rest.isOnlineMeeting = toBool(calIsOnlineMeeting)
        }

        if (
          [
            'read_outlook',
            'search_outlook',
            'list_contacts_outlook',
            'list_calendars_outlook',
          ].includes(operation)
        ) {
          const pageToken = fieldOrToolArg(mailPageToken, rest.pageToken)
          rest.pageToken = isSet(pageToken) ? String(pageToken).trim() : undefined
        }

        if (operation === 'create_reply_draft_outlook') {
          rest.replyAll = toBool(fieldOrToolArg(replyAllDraft, rest.replyAll))
        }

        if (operation === 'set_auto_replies_outlook') {
          rest.status = fieldOrToolArg(autoReplyStatus, rest.status)
          rest.internalReplyMessage = fieldOrToolArg(
            autoReplyInternalMessage,
            rest.internalReplyMessage
          )
          rest.externalReplyMessage = fieldOrToolArg(
            autoReplyExternalMessage,
            rest.externalReplyMessage
          )
          rest.externalAudience = fieldOrToolArg(autoReplyAudience, rest.externalAudience)
          rest.scheduledStartDateTime = fieldOrToolArg(autoReplyStart, rest.scheduledStartDateTime)
          rest.scheduledEndDateTime = fieldOrToolArg(autoReplyEnd, rest.scheduledEndDateTime)
          rest.timeZone = fieldOrToolArg(autoReplyTimeZone, rest.timeZone)
        }

        if (['update_rule_outlook', 'delete_rule_outlook'].includes(operation)) {
          rest.ruleId = fieldOrToolArg(ruleId, rest.ruleId)
        }

        if (['create_rule_outlook', 'update_rule_outlook'].includes(operation)) {
          rest.displayName = fieldOrToolArg(ruleName, rest.displayName)
          rest.sequence = fieldOrToolArg(ruleSequence, rest.sequence)
          rest.conditions = fieldOrToolArg(ruleConditions, rest.conditions)
          rest.actions = fieldOrToolArg(ruleActions, rest.actions)
          rest.exceptions = fieldOrToolArg(ruleExceptions, rest.exceptions)
          rest.isEnabled = fieldOrToolArg(ruleEnabled, rest.isEnabled)
        }

        if (operation === 'create_category_outlook') {
          rest.displayName = fieldOrToolArg(categoryName, rest.displayName)
          rest.color = fieldOrToolArg(categoryColor, rest.color)
        }

        if (operation === 'create_contact_outlook') {
          rest.givenName = fieldOrToolArg(contactGivenName, rest.givenName)
          rest.surname = fieldOrToolArg(contactSurname, rest.surname)
          rest.emailAddresses = fieldOrToolArg(contactEmails, rest.emailAddresses)
          rest.businessPhones = fieldOrToolArg(contactBusinessPhones, rest.businessPhones)
          rest.mobilePhone = fieldOrToolArg(contactMobilePhone, rest.mobilePhone)
          rest.companyName = fieldOrToolArg(contactCompany, rest.companyName)
          rest.jobTitle = fieldOrToolArg(contactJobTitle, rest.jobTitle)
        }

        if (operation === 'respond_calendar') {
          if (calResponseType) rest.responseType = calResponseType
          if (isSet(calComment)) rest.comment = calComment
          // Notifying the organizer is the default; an unset dropdown must not read as "no".
          const sendResponse = fieldOrToolArg(calSendResponse, rest.sendResponse)
          rest.sendResponse = isSet(sendResponse) ? toBool(sendResponse) : true
        }

        return {
          ...rest,
          oauthCredential,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Outlook access token' },
    to: { type: 'string', description: 'Recipient email address' },
    subject: { type: 'string', description: 'Email subject' },
    body: { type: 'string', description: 'Email content' },
    contentType: { type: 'string', description: 'Content type (Text or HTML)' },
    attachments: { type: 'array', description: 'Files to attach (canonical param)' },
    messageId: { type: 'string', description: 'Message ID to forward' },
    comment: { type: 'string', description: 'Optional comment for forwarding' },
    folder: { type: 'string', description: 'Email folder (canonical param)' },
    maxResults: { type: 'number', description: 'Maximum emails' },
    includeAttachments: { type: 'boolean', description: 'Include email attachments' },
    moveMessageId: { type: 'string', description: 'Message ID to move' },
    destinationId: { type: 'string', description: 'Destination folder ID (canonical param)' },
    actionMessageId: { type: 'string', description: 'Message ID for actions' },
    copyMessageId: { type: 'string', description: 'Message ID to copy' },
    copyDestinationId: {
      type: 'string',
      description: 'Destination folder ID for copy (canonical param)',
    },
    searchQuery: { type: 'string', description: 'Free-text search query' },
    folderName: { type: 'string', description: 'Name of the new folder' },
    folderIsHidden: { type: 'boolean', description: 'Whether the new folder is hidden' },
    includeHiddenFolders: { type: 'boolean', description: 'Include hidden folders when listing' },
    attachmentId: { type: 'string', description: 'ID of the attachment to retrieve' },
    categories: { type: 'string', description: 'Comma-separated category names' },
    flagStatus: { type: 'string', description: 'Follow-up flag status' },
    importance: { type: 'string', description: 'Message importance level' },
    replyTo: { type: 'string', description: 'Reply-To addresses for sent or drafted email' },
    mailImportance: {
      type: 'string',
      description: 'Importance of a sent or drafted email (low, normal, high)',
    },
    replyCc: { type: 'string', description: 'CC recipients for a reply or forward' },
    replyBcc: { type: 'string', description: 'BCC recipients for a reply, reply-all, or forward' },
    calendarId: {
      type: 'string',
      description: 'Calendar to read from or write to (canonical param); blank = default calendar',
    },
    calEventId: { type: 'string', description: 'Calendar event ID' },
    calWindowStart: { type: 'string', description: 'Start of the calendar time window (ISO 8601)' },
    calWindowEnd: { type: 'string', description: 'End of the calendar time window (ISO 8601)' },
    calMaxResults: { type: 'number', description: 'Maximum number of calendar events to return' },
    calOrderBy: { type: 'string', description: 'Order of calendar events' },
    calPageToken: { type: 'string', description: 'nextLink URL for paging calendar events' },
    calSubject: { type: 'string', description: 'Calendar event subject/title' },
    calStartDateTime: { type: 'string', description: 'Calendar event start (ISO 8601)' },
    calEndDateTime: { type: 'string', description: 'Calendar event end (ISO 8601)' },
    calBody: { type: 'string', description: 'Calendar event body content' },
    calContentType: {
      type: 'string',
      description: 'Calendar event body content type (text or html)',
    },
    calLocation: { type: 'string', description: 'Calendar event location' },
    calAttendees: { type: 'string', description: 'Attendee emails (comma-separated)' },
    calTimeZone: { type: 'string', description: 'IANA/Windows time zone name' },
    calIsAllDay: { type: 'boolean', description: 'Whether the event lasts the entire day' },
    calIsOnlineMeeting: {
      type: 'boolean',
      description: 'Attach an online meeting (Teams; work/school accounts only)',
    },
    calResponseType: {
      type: 'string',
      description: 'Invite response (accept, tentativelyAccept, or decline)',
    },
    calComment: { type: 'string', description: 'Comment to send with an invite response' },
    calSendResponse: {
      type: 'string',
      description: 'Whether to notify the organizer ("true" or "false"; defaults to "true")',
    },
    mailPageToken: {
      type: 'string',
      description: 'nextLink URL for paging Read, Search, List Contacts, or List Calendars results',
    },
    replyAllDraft: { type: 'boolean', description: 'Create a reply-all draft instead of a reply' },
    autoReplyStatus: {
      type: 'string',
      description: 'Automatic replies: disabled, alwaysEnabled, or scheduled',
    },
    autoReplyInternalMessage: {
      type: 'string',
      description: 'Automatic reply sent inside the organization',
    },
    autoReplyExternalMessage: {
      type: 'string',
      description: 'Automatic reply sent outside the organization',
    },
    autoReplyAudience: {
      type: 'string',
      description: 'External senders who get the reply: none, contactsOnly, or all',
    },
    autoReplyStart: { type: 'string', description: 'Start of the scheduled automatic replies' },
    autoReplyEnd: { type: 'string', description: 'End of the scheduled automatic replies' },
    autoReplyTimeZone: { type: 'string', description: 'Time zone of the scheduled window' },
    ruleId: { type: 'string', description: 'Inbox rule ID' },
    ruleName: { type: 'string', description: 'Inbox rule name' },
    ruleSequence: { type: 'number', description: 'Order the inbox rule runs in' },
    ruleConditions: { type: 'json', description: 'Inbox rule conditions (messageRulePredicates)' },
    ruleActions: { type: 'json', description: 'Inbox rule actions (messageRuleActions)' },
    ruleExceptions: { type: 'json', description: 'Inbox rule exceptions (messageRulePredicates)' },
    ruleEnabled: {
      type: 'string',
      description: 'Whether the inbox rule is enabled ("true" or "false")',
    },
    categoryName: { type: 'string', description: 'Name of the category to create' },
    categoryColor: {
      type: 'string',
      description: 'Category color preset (preset0–preset24 or none)',
    },
    contactGivenName: { type: 'string', description: 'Contact first name' },
    contactSurname: { type: 'string', description: 'Contact last name' },
    contactEmails: { type: 'string', description: 'Contact email addresses (comma-separated)' },
    contactBusinessPhones: {
      type: 'string',
      description: 'Contact business phone numbers (comma-separated)',
    },
    contactMobilePhone: { type: 'string', description: 'Contact mobile phone number' },
    contactCompany: { type: 'string', description: 'Contact company name' },
    contactJobTitle: { type: 'string', description: 'Contact job title' },
  },
  outputs: {
    message: { type: 'string', description: 'Response message' },
    results: {
      type: 'json',
      description:
        'Operation results. Read and Search return messages: {id, subject, bodyPreview, body, sender, from, toRecipients, ccRecipients, bccRecipients, replyTo, receivedDateTime, sentDateTime, hasAttachments, isRead, importance, internetMessageId, conversationId, parentFolderId, categories, flag, isDraft, webLink}. Calendar operations return the event(s): {id, subject, start, end, isAllDay, location, organizer, attendees, onlineMeeting, webLink, bodyPreview}. List Calendars returns {id, name, color, isDefaultCalendar, canEdit, owner}. Automatic reply operations return {status, externalAudience, internalReplyMessage, externalReplyMessage, scheduledStartDateTime, scheduledEndDateTime}. Inbox rule operations return {id, displayName, sequence, isEnabled, hasError, isReadOnly, conditions, actions, exceptions}. Category operations return {id, displayName, color}. Contact operations return {id, displayName, givenName, surname, emailAddresses, businessPhones, mobilePhone, companyName, jobTitle}',
    },
    status: { type: 'string', description: 'Email send status (sent)' },
    timestamp: { type: 'string', description: 'Operation timestamp' },
    messageId: { type: 'string', description: 'Draft message ID' },
    subject: { type: 'string', description: 'Draft email subject' },
    emailCount: { type: 'number', description: 'Number of emails retrieved' },
    emails: { type: 'json', description: 'Array of email objects' },
    emailId: { type: 'string', description: 'Individual email ID' },
    emailSubject: { type: 'string', description: 'Individual email subject' },
    bodyPreview: { type: 'string', description: 'Email body preview' },
    bodyContent: { type: 'string', description: 'Full email body content' },
    sender: { type: 'json', description: 'Email sender information' },
    from: { type: 'json', description: 'Email from information' },
    recipients: { type: 'json', description: 'Email recipients' },
    receivedDateTime: { type: 'string', description: 'Email received timestamp' },
    sentDateTime: { type: 'string', description: 'Email sent timestamp' },
    hasAttachments: { type: 'boolean', description: 'Whether email has attachments' },
    attachments: {
      type: 'file[]',
      description: 'Email attachments (if includeAttachments is enabled)',
    },
    isRead: { type: 'boolean', description: 'Whether email is read' },
    importance: { type: 'string', description: 'Email importance level' },
    folders: { type: 'json', description: 'Array of mail folder objects' },
    categories: { type: 'json', description: 'Categories assigned to the message' },
    flagStatus: { type: 'string', description: 'Follow-up flag status of the message' },
    nextLink: {
      type: 'string',
      description:
        'URL for the next page of Read, Search, List Contacts, List Calendars, or calendar event results; pass it as the Page Token',
    },
    email: { type: 'json', description: 'Email data from trigger' },
    rawEmail: { type: 'json', description: 'Complete raw email data from Microsoft Graph API' },
  },
  triggers: {
    enabled: true,
    available: ['outlook_poller'],
  },
}

export const OutlookBlockMeta = {
  tags: ['microsoft-365', 'messaging', 'automation'],
  url: 'https://www.microsoft.com/microsoft-365/outlook',
  templates: [
    {
      icon: OutlookIcon,
      title: 'Outlook auto-responder',
      prompt:
        'Build a workflow that monitors my Outlook inbox, drafts a contextual reply for every email that needs a response using my recent threads as tone reference, and saves each reply as an Outlook draft for me to review and send.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['individual', 'communication', 'automation'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook customer escalation to Zendesk',
      prompt:
        'Create a workflow that reads new Outlook emails from customers, classifies whether each one is a support issue, and when it is, creates a Zendesk ticket with the email body, attachments, and contact details, then replies from Outlook with the ticket number.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'communication', 'automation'],
      alsoIntegrations: ['zendesk'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook executive triage',
      prompt:
        'Build a scheduled workflow that scans Outlook every hour, ranks new emails by urgency, summarizes the top items, and posts a prioritized digest to a Slack channel so executives can act without opening the inbox.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['founder', 'communication', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook invoice extractor',
      prompt:
        'Build a workflow that monitors Outlook for invoice attachments, extracts vendor, amount, due date, and line items from each PDF, and logs the results to a tracking table while moving the original email to an Invoices folder.',
      modules: ['files', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'automation'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook follow-up reminder',
      prompt:
        'Create a workflow that scans Outlook for sent emails awaiting a reply older than three business days, drafts a polite follow-up email per thread, and saves each one as a draft in Outlook ready to send.',
      modules: ['agent', 'scheduled', 'workflows'],
      category: 'productivity',
      tags: ['sales', 'communication', 'automation'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook to JSM ticket router',
      prompt:
        'Build a workflow that reads support requests arriving in a shared Outlook mailbox, classifies the request type, and creates a Jira Service Management request in the correct service desk with the right request type, then replies from Outlook with the JSM portal link.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'automation', 'enterprise'],
      alsoIntegrations: ['jira_service_management'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook newsletter clipper',
      prompt:
        'Create a workflow that reads newsletters arriving in Outlook, summarizes each one into key takeaways, and appends the digest to a daily Notion page so the inbox stays clean and the insights stay searchable.',
      modules: ['agent', 'scheduled', 'workflows'],
      category: 'productivity',
      tags: ['individual', 'research', 'content'],
      alsoIntegrations: ['notion'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook contract clause flagger',
      prompt:
        'Build a workflow that scans Outlook for inbound contracts and amendments, extracts key clauses (payment terms, liability, termination, renewal), flags deviations from my standard terms, and replies internally with a summary and red-flag list.',
      modules: ['files', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'analysis', 'automation'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook meeting scheduler',
      prompt:
        'Build a workflow that reads emails requesting a meeting, checks my Outlook calendar for the requested window, creates an Outlook calendar event with the sender as an attendee and a Teams link, and replies from Outlook confirming the time.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['individual', 'communication', 'automation'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook daily agenda digest',
      prompt:
        'Create a scheduled workflow that lists my Outlook calendar events for the day each morning, summarizes each meeting with its attendees and join link, and posts the agenda to a Slack DM before my first meeting.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['individual', 'reporting', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: OutlookIcon,
      title: 'Outlook invite auto-responder',
      prompt:
        'Build a workflow that reviews new Outlook meeting invitations, checks my calendar for conflicts in that time window, and accepts, tentatively accepts, or declines each invite with a short note to the organizer explaining the decision.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['individual', 'communication', 'automation'],
    },
  ],
  skills: [
    {
      name: 'send-email',
      description: 'Compose and send an Outlook email to one or more recipients.',
      content:
        '# Send Email\n\nSend a message from the connected Outlook account.\n\n## Steps\n1. Gather the recipients, subject, and the body content.\n2. Write a clear subject and a concise, well-structured body.\n3. Run Send Email with the recipients, subject, and body. Use Draft Email instead when the message should be reviewed before sending.\n\n## Output\nConfirm the email was sent, listing recipients and subject. If drafted, note that it awaits review.',
    },
    {
      name: 'triage-inbox',
      description: 'Read recent Outlook emails and summarize which ones need a reply or action.',
      content:
        '# Triage Inbox\n\nTurn a noisy Outlook inbox into a short action list.\n\n## Steps\n1. Run Read Email to pull recent unread messages.\n2. Classify each as needs reply, needs action, FYI, or ignore.\n3. For handled messages, run Mark as Read; leave items that still need a reply unread.\n\n## Output\nA prioritized list of emails that need attention, each with sender, subject, and the suggested next action.',
    },
    {
      name: 'forward-with-context',
      description: 'Forward an Outlook email to the right person with an added note.',
      content:
        '# Forward with Context\n\nRoute an email to the correct owner with a short explanation.\n\n## Steps\n1. Read the target email to capture its content with Read Email.\n2. Identify the correct recipient for the topic.\n3. Run Forward Email to that recipient, adding a brief note on why it is being forwarded and what is needed.\n\n## Output\nConfirm the email was forwarded, to whom, and the note that was added.',
    },
    {
      name: 'file-email-to-folder',
      description: 'Move an Outlook email to the appropriate folder to keep the inbox clean.',
      content:
        '# File Email to Folder\n\nOrganize the inbox by moving a message into the right folder.\n\n## Steps\n1. Identify the email and the destination folder.\n2. Run Move Email to relocate the message.\n3. Optionally run Mark as Read so it does not linger as unread.\n\n## Output\nConfirm the email moved, naming the source and destination folders.',
    },
    {
      name: 'schedule-meeting',
      description: 'Create an Outlook calendar event and invite the right attendees.',
      content:
        '# Schedule Meeting\n\nPut a meeting on the calendar with the right people and context.\n\n## Steps\n1. Gather the title, start and end times, attendees, and any agenda notes.\n2. Run List Calendar Events over the proposed window to confirm the slot is free; pick another time if it is not.\n3. Run Create Event with the subject, start, end, and attendee emails. Turn on Add Online Meeting when the attendees are remote (Teams; work or school accounts only).\n\n## Output\nConfirm the event was created, naming the title, time, attendees, and the join link if one was added.',
    },
    {
      name: 'summarize-agenda',
      description: 'List Outlook calendar events for a time window and summarize the day.',
      content:
        '# Summarize Agenda\n\nTurn a calendar window into a short, readable agenda.\n\n## Steps\n1. Determine the window (today, this week) as ISO 8601 start and end timestamps.\n2. Run List Calendar Events for that window. Follow the returned nextLink if more pages are needed.\n3. For each event, note the time, subject, organizer, attendees, and join link.\n\n## Output\nA chronological agenda for the window, one line per meeting, calling out back-to-back blocks and any event with no agenda in its body.',
    },
    {
      name: 'respond-to-invite',
      description: 'Accept, tentatively accept, or decline an Outlook meeting invitation.',
      content:
        '# Respond to Invite\n\nDecide on a meeting invitation and reply to the organizer.\n\n## Steps\n1. Run Get Calendar Event on the invite to read its time, organizer, and attendees.\n2. Run List Calendar Events over the same window to check for conflicts.\n3. Run Respond to Invite with accept, tentativelyAccept, or decline, adding a short comment when declining or proposing another time.\n\n## Output\nState the response that was sent, the reason, and any conflicting meeting that drove the decision.',
    },
    {
      name: 'reschedule-event',
      description: 'Move an existing Outlook calendar event to a new time.',
      content:
        '# Reschedule Event\n\nShift a meeting and keep the attendees informed.\n\n## Steps\n1. Run Get Calendar Event to read the current time, attendees, and body.\n2. Run List Calendar Events over the proposed new window to confirm it is free.\n3. Run Update Event with the new start and end. Send both bounds together so the window stays valid.\n4. Optionally send the attendees a note explaining the change.\n\n## Output\nConfirm the event moved, stating the old time, the new time, and who was notified.',
    },
  ],
} as const satisfies BlockMeta
