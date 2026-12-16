import { ZendeskIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  failToolCallOnError,
  mapperOperation,
  parseOptionalBooleanInput,
  toolCallArg,
  withSavedCredential,
} from '@/blocks/utils'
import { parseZendeskFields } from '@/tools/zendesk/types'
import { getTrigger } from '@/triggers'

export const ZendeskBlock: BlockConfig = {
  type: 'zendesk',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'zendesk_v2' },
  name: 'Zendesk',
  description: 'Manage support tickets, users, and organizations in Zendesk',
  triggerAllowed: true,
  longDescription:
    'Read, create, update, or delete tickets, users, and organizations, including supported bulk operations. Read ticket comments and history, add internal notes or public replies, and add or remove tags. Merge tickets, list views, macros, groups, and ticket fields, search records or Help Center articles, or count search results. Ticket events can start workflows.',
  docsLink: 'https://docs.sim.ai/integrations/zendesk',
  authMode: AuthMode.ApiKey,
  category: 'tools',
  integrationType: IntegrationType.Support,
  bgColor: '#03363D',
  icon: ZendeskIcon,
  canvasPresentation: {
    defaultTitle: 'Zendesk',
    triggerSentences: {
      byTrigger: {
        zendesk_webhook: ['Run on any ticket event'],
      },
    },
    sentences: {
      byOperation: {
        get_tickets: [
          'List tickets',
          { text: ', with status', field: 'status' },
          { text: ', at priority', field: 'priority' },
          { text: ', assigned to', field: 'assigneeId' },
        ],
        get_ticket: [{ text: 'Fetch ticket', field: 'ticketId', core: true }],
        create_ticket: [
          { text: 'Create ticket', field: 'subject', core: true },
          { text: ', at priority', field: 'priority' },
          { text: ', assigned to', field: 'assigneeId' },
        ],
        create_tickets_bulk: ['Create tickets in bulk'],
        update_ticket: [
          { text: 'Update ticket', field: 'ticketId', core: true },
          { text: ', setting status to', field: 'status' },
          { text: ', assigning to', field: 'assigneeId' },
        ],
        update_tickets_bulk: ['Update tickets in bulk'],
        delete_ticket: [{ text: 'Delete ticket', field: 'ticketId', core: true }],
        merge_tickets: [
          { text: 'Merge tickets', field: 'sourceTicketIds', core: true },
          { text: 'into', field: 'targetTicketId', core: true },
        ],
        get_users: ['List users', { text: ', up to', field: 'perPage', after: 'per page' }],
        get_user: [{ text: 'Fetch user', field: 'userId', core: true }],
        get_current_user: ['Fetch the authenticated user'],
        search_users: [{ text: 'Search users matching', field: 'query', core: true }],
        create_user: [
          { text: 'Create user', field: 'name', core: true },
          { text: 'with email', field: 'userEmail' },
          { text: ', in organization', field: 'organizationId' },
        ],
        create_users_bulk: ['Create users in bulk'],
        update_user: [
          { text: 'Update user', field: 'userId', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', with email', field: 'userEmail' },
        ],
        update_users_bulk: ['Update users in bulk'],
        delete_user: [{ text: 'Delete user', field: 'userId', core: true }],
        get_organizations: [
          'List organizations',
          { text: ', up to', field: 'perPage', after: 'per page' },
        ],
        get_organization: [{ text: 'Fetch organization', field: 'organizationId', core: true }],
        autocomplete_organizations: [
          {
            text: 'Find organizations starting with',
            field: 'organizationName',
            core: true,
          },
        ],
        create_organization: [
          {
            text: 'Create organization',
            field: 'organizationName',
            core: true,
          },
        ],
        create_organizations_bulk: ['Create organizations in bulk'],
        update_organization: [
          { text: 'Update organization', field: 'organizationId', core: true },
          { text: ', renaming to', field: 'organizationName' },
        ],
        delete_organization: [{ text: 'Delete organization', field: 'organizationId', core: true }],
        search: [
          { text: 'Search', field: 'filterType', core: true },
          { text: 'records matching', field: 'query', core: true },
        ],
        search_count: [{ text: 'Count records matching', field: 'query', core: true }],
        get_ticket_comments: [{ text: 'List comments on ticket', field: 'ticketId', core: true }],
        add_ticket_comment: [
          { text: 'Comment on ticket', field: 'ticketId', core: true },
          { text: ', visibility', field: 'commentVisibility' },
        ],
        add_ticket_tags: [
          { text: 'Add tags', field: 'ticketTags', core: true },
          { text: 'to ticket', field: 'ticketId', core: true },
        ],
        remove_ticket_tags: [
          { text: 'Remove tags', field: 'ticketTags', core: true },
          { text: 'from ticket', field: 'ticketId', core: true },
        ],
        get_ticket_audits: [{ text: 'List updates to ticket', field: 'ticketId', core: true }],
        get_ticket_metrics: [{ text: 'Fetch metrics for ticket', field: 'ticketId', core: true }],
        get_views: ['List views'],
        get_view_tickets: [{ text: 'List tickets in view', field: 'viewId', core: true }],
        get_macros: ['List macros'],
        preview_macro: [
          { text: 'Preview macro', field: 'macroId', core: true },
          { text: 'on ticket', field: 'ticketId', core: true },
        ],
        get_groups: ['List groups'],
        get_group_users: [{ text: 'List users in group', field: 'memberGroupId', core: true }],
        get_ticket_fields: ['List ticket fields'],
        get_user_tickets: [
          { text: 'List tickets for user', field: 'userId', core: true },
          { text: ', relation', field: 'ticketRelation' },
        ],
        create_or_update_user: [
          { text: 'Create or update user', field: 'name', core: true },
          { text: 'with email', field: 'upsertEmail' },
        ],
        get_organization_users: [
          { text: 'List users in organization', field: 'organizationId', core: true },
        ],
        get_job_status: [{ text: 'Check job', field: 'jobStatusId', core: true }],
        search_articles: ['Search Help Center articles', { text: 'for', field: 'articleQuery' }],
        get_article: [{ text: 'Fetch Help Center article', field: 'articleId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Get Tickets', id: 'get_tickets' },
        { label: 'Get Ticket', id: 'get_ticket' },
        { label: 'Create Ticket', id: 'create_ticket' },
        { label: 'Create Tickets Bulk', id: 'create_tickets_bulk' },
        { label: 'Update Ticket', id: 'update_ticket' },
        { label: 'Update Tickets Bulk', id: 'update_tickets_bulk' },
        { label: 'Delete Ticket', id: 'delete_ticket' },
        { label: 'Merge Tickets', id: 'merge_tickets' },
        { label: 'Get Users', id: 'get_users' },
        { label: 'Get User', id: 'get_user' },
        { label: 'Get Current User', id: 'get_current_user' },
        { label: 'Search Users', id: 'search_users' },
        { label: 'Create User', id: 'create_user' },
        { label: 'Create Users Bulk', id: 'create_users_bulk' },
        { label: 'Update User', id: 'update_user' },
        { label: 'Update Users Bulk', id: 'update_users_bulk' },
        { label: 'Delete User', id: 'delete_user' },
        { label: 'Get Organizations', id: 'get_organizations' },
        { label: 'Get Organization', id: 'get_organization' },
        { label: 'Autocomplete Organizations', id: 'autocomplete_organizations' },
        { label: 'Create Organization', id: 'create_organization' },
        { label: 'Create Organizations Bulk', id: 'create_organizations_bulk' },
        { label: 'Update Organization', id: 'update_organization' },
        { label: 'Delete Organization', id: 'delete_organization' },
        { label: 'Search', id: 'search' },
        { label: 'Search Count', id: 'search_count' },
        { label: 'Get Ticket Comments', id: 'get_ticket_comments' },
        { label: 'Add Ticket Comment', id: 'add_ticket_comment' },
        { label: 'Add Ticket Tags', id: 'add_ticket_tags' },
        { label: 'Remove Ticket Tags', id: 'remove_ticket_tags' },
        { label: 'Get Ticket Audits', id: 'get_ticket_audits' },
        { label: 'Get Ticket Metrics', id: 'get_ticket_metrics' },
        { label: 'Get Views', id: 'get_views' },
        { label: 'Get View Tickets', id: 'get_view_tickets' },
        { label: 'Get Macros', id: 'get_macros' },
        { label: 'Preview Macro', id: 'preview_macro' },
        { label: 'Get Groups', id: 'get_groups' },
        { label: 'Get Group Users', id: 'get_group_users' },
        { label: 'Get Ticket Fields', id: 'get_ticket_fields' },
        { label: 'Get User Tickets', id: 'get_user_tickets' },
        { label: 'Create or Update User', id: 'create_or_update_user' },
        { label: 'Get Organization Users', id: 'get_organization_users' },
        { label: 'Get Job Status', id: 'get_job_status' },
        { label: 'Search Help Center Articles', id: 'search_articles' },
        { label: 'Get Help Center Article', id: 'get_article' },
      ],
      value: () => 'get_tickets',
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'Your Zendesk email address',
      required: true,
      description: 'The email address associated with your Zendesk account',
    },
    {
      id: 'apiToken',
      title: 'API Token',
      type: 'short-input',
      password: true,
      placeholder: 'Enter your Zendesk API token',
      required: true,
    },
    {
      id: 'subdomain',
      title: 'Subdomain',
      type: 'short-input',
      placeholder: 'Your Zendesk subdomain (e.g., "mycompany")',
      required: true,
      description: 'The subdomain from your Zendesk URL (mycompany.zendesk.com)',
    },
    // Ticket fields
    {
      id: 'ticketId',
      title: 'Ticket ID',
      type: 'short-input',
      placeholder: 'Ticket ID',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'get_ticket',
          'update_ticket',
          'delete_ticket',
          'get_ticket_comments',
          'add_ticket_comment',
          'add_ticket_tags',
          'remove_ticket_tags',
          'get_ticket_audits',
          'get_ticket_metrics',
          'preview_macro',
        ],
      },
    },
    {
      id: 'subject',
      title: 'Subject',
      type: 'short-input',
      placeholder: 'Ticket subject',
      condition: {
        field: 'operation',
        value: ['create_ticket', 'update_ticket'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a clear, concise support ticket subject line based on the user's description.
Keep it brief but informative (under 100 characters).
Examples:
- "customer can't log in" -> Unable to access account - Login authentication issue
- "billing question about renewal" -> Billing inquiry: Subscription renewal question
- "feature request for dark mode" -> Feature Request: Dark mode support

Return ONLY the subject line - no explanations.`,
        placeholder: 'Describe the ticket issue briefly...',
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Ticket description',
      required: {
        field: 'operation',
        value: ['create_ticket'],
      },
      condition: {
        field: 'operation',
        value: ['create_ticket'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Write a detailed support ticket description based on the user's input.
Include relevant details that would help support agents understand the issue.
Structure the description clearly with:
- Issue summary
- Steps to reproduce (if applicable)
- Expected vs actual behavior
- Any relevant context

Examples:
- "user forgot password and email not working" -> Detailed description of password reset issue with email delivery problems
- "subscription not renewing automatically" -> Clear explanation of billing/subscription issue

Return ONLY the description text - no explanations.`,
        placeholder: 'Describe the issue in detail...',
      },
    },
    {
      id: 'comment',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Comment to add to the ticket',
      condition: {
        field: 'operation',
        value: ['update_ticket'],
      },
    },
    {
      id: 'commentPublic',
      title: 'Comment Visibility',
      type: 'dropdown',
      options: [
        { label: 'Ticket default', id: '' },
        { label: 'Public reply', id: 'true' },
        { label: 'Internal note', id: 'false' },
      ],
      value: () => '',
      condition: {
        field: 'operation',
        value: ['update_ticket'],
      },
      mode: 'advanced',
    },
    {
      id: 'status',
      title: 'Status',
      type: 'short-input',
      placeholder: 'Status (new, open, pending, hold, solved, closed)',
      condition: {
        field: 'operation',
        value: ['get_tickets', 'create_ticket', 'update_ticket', 'update_tickets_bulk'],
      },
      mode: 'advanced',
    },
    {
      id: 'priority',
      title: 'Priority',
      type: 'short-input',
      placeholder: 'Priority (low, normal, high, urgent)',
      condition: {
        field: 'operation',
        value: ['get_tickets', 'create_ticket', 'update_ticket', 'update_tickets_bulk'],
      },
      mode: 'advanced',
    },
    {
      id: 'type',
      title: 'Type',
      type: 'short-input',
      placeholder: 'Type (problem, incident, question, task)',
      condition: {
        field: 'operation',
        value: ['get_tickets', 'create_ticket', 'update_ticket'],
      },
      mode: 'advanced',
    },
    {
      id: 'tags',
      title: 'Tags',
      type: 'short-input',
      placeholder: 'Comma-separated tags',
      condition: {
        field: 'operation',
        value: [
          'create_ticket',
          'update_ticket',
          'update_tickets_bulk',
          'create_user',
          'update_user',
          'create_organization',
          'update_organization',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'assigneeId',
      title: 'Assignee ID',
      type: 'short-input',
      placeholder: 'User ID to assign ticket to',
      condition: {
        field: 'operation',
        value: ['get_tickets', 'create_ticket', 'update_ticket', 'update_tickets_bulk'],
      },
      mode: 'advanced',
    },
    {
      id: 'requesterId',
      title: 'Requester ID',
      type: 'short-input',
      placeholder: 'User ID of the requester',
      condition: {
        field: 'operation',
        value: ['create_ticket'],
      },
      mode: 'advanced',
    },
    {
      id: 'groupId',
      title: 'Group ID',
      type: 'short-input',
      placeholder: 'Group ID',
      condition: {
        field: 'operation',
        value: ['create_ticket', 'update_ticket', 'update_tickets_bulk'],
      },
      mode: 'advanced',
    },
    {
      id: 'customFields',
      title: 'Custom Fields',
      type: 'long-input',
      placeholder: '{"123456": "enterprise"}',
      condition: {
        field: 'operation',
        value: ['create_ticket', 'update_ticket'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for Zendesk custom ticket fields based on the user's description.
Each key is a numeric custom field ID and each value is the value to set.
Format: {"field_id": "field_value"}

Examples:
- "set product to Enterprise and region to EMEA" ->
  {"123456": "enterprise", "789012": "emea"}
- "mark as VIP customer with priority support" ->
  {"111111": true, "222222": "priority"}

Return ONLY the JSON object - no explanations.`,
        placeholder: 'Describe the custom field values to set...',
        generationType: 'json-object',
      },
      mode: 'advanced',
    },
    {
      id: 'tickets',
      title: 'Tickets',
      type: 'long-input',
      placeholder: 'JSON array of ticket objects',
      required: true,
      condition: {
        field: 'operation',
        value: ['create_tickets_bulk'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of Zendesk ticket objects based on the user's description.
Each ticket object should include: subject, description (comment.body), and optionally priority, status, tags.

Example structure:
[
  {
    "subject": "Issue title",
    "comment": {"body": "Issue description"},
    "priority": "normal",
    "tags": ["tag1", "tag2"]
  }
]

Return ONLY the JSON array - no explanations.`,
        placeholder: 'Describe the tickets to create...',
        generationType: 'json-object',
      },
    },
    {
      id: 'ticketIds',
      title: 'Ticket IDs',
      type: 'short-input',
      placeholder: 'Comma-separated ticket IDs (max 100, e.g., 111, 222)',
      required: true,
      condition: {
        field: 'operation',
        value: ['update_tickets_bulk'],
      },
    },
    {
      id: 'targetTicketId',
      title: 'Target Ticket ID',
      type: 'short-input',
      placeholder: 'Ticket ID to merge into',
      required: true,
      condition: {
        field: 'operation',
        value: ['merge_tickets'],
      },
    },
    {
      id: 'sourceTicketIds',
      title: 'Source Ticket IDs',
      type: 'short-input',
      placeholder: 'Comma-separated ticket IDs to merge',
      required: true,
      condition: {
        field: 'operation',
        value: ['merge_tickets'],
      },
    },
    {
      id: 'targetComment',
      title: 'Merge Comment',
      type: 'long-input',
      placeholder: 'Reason for the merge, added to the target ticket',
      condition: {
        field: 'operation',
        value: ['merge_tickets'],
      },
    },
    // User fields
    {
      id: 'userId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'User ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['get_user', 'update_user', 'delete_user', 'get_user_tickets'],
      },
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'User name',
      required: {
        field: 'operation',
        value: ['create_user', 'create_or_update_user'],
      },
      condition: {
        field: 'operation',
        value: ['create_user', 'update_user', 'create_or_update_user'],
      },
    },
    {
      id: 'userEmail',
      title: 'Email',
      type: 'short-input',
      placeholder: 'User email',
      condition: {
        field: 'operation',
        value: ['create_user', 'update_user'],
      },
      mode: 'advanced',
    },
    {
      id: 'role',
      title: 'Role',
      type: 'short-input',
      placeholder: 'end-user, agent, or admin',
      condition: {
        field: 'operation',
        value: ['get_users', 'create_user', 'update_user'],
      },
      mode: 'advanced',
    },
    {
      id: 'phone',
      title: 'Phone',
      type: 'short-input',
      placeholder: '+15551234567',
      condition: {
        field: 'operation',
        value: ['create_user', 'update_user', 'create_or_update_user'],
      },
      mode: 'advanced',
    },
    {
      id: 'users',
      title: 'Users',
      type: 'long-input',
      placeholder: 'JSON array of user objects',
      required: true,
      condition: {
        field: 'operation',
        value: ['create_users_bulk', 'update_users_bulk'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of Zendesk user objects based on the user's description.
Each user object should include: name, email, and optionally role, phone, organization_id, tags.

Example structure:
[
  {
    "name": "John Doe",
    "email": "john@example.com",
    "role": "end-user",
    "phone": "+1234567890"
  }
]

Return ONLY the JSON array - no explanations.`,
        placeholder: 'Describe the users to create or update...',
        generationType: 'json-object',
      },
    },
    // Organization fields
    {
      id: 'organizationId',
      title: 'Organization ID',
      type: 'short-input',
      placeholder: 'Organization ID',
      required: {
        field: 'operation',
        value: ['get_organization', 'delete_organization', 'get_organization_users'],
      },
      condition: {
        field: 'operation',
        value: [
          'get_tickets',
          'create_ticket',
          'get_organization',
          'delete_organization',
          'update_organization',
          'create_user',
          'update_user',
          'create_or_update_user',
          'get_organization_users',
        ],
      },
    },
    {
      id: 'organizationName',
      title: 'Organization Name',
      type: 'short-input',
      placeholder: 'Organization name',
      required: {
        field: 'operation',
        value: ['autocomplete_organizations', 'create_organization'],
      },
      condition: {
        field: 'operation',
        value: ['autocomplete_organizations', 'create_organization', 'update_organization'],
      },
    },
    {
      id: 'domainNames',
      title: 'Domain Names',
      type: 'short-input',
      placeholder: 'Comma-separated domains (e.g., acme.com, acme.io)',
      condition: {
        field: 'operation',
        value: ['create_organization', 'update_organization'],
      },
      mode: 'advanced',
    },
    {
      id: 'details',
      title: 'Details',
      type: 'long-input',
      placeholder: 'Details about the organization',
      condition: {
        field: 'operation',
        value: ['create_organization', 'update_organization'],
      },
      mode: 'advanced',
    },
    {
      id: 'notes',
      title: 'Notes',
      type: 'long-input',
      placeholder: 'Notes about the organization',
      condition: {
        field: 'operation',
        value: ['create_organization', 'update_organization'],
      },
      mode: 'advanced',
    },
    {
      id: 'organizations',
      title: 'Organizations',
      type: 'long-input',
      placeholder: 'JSON array of organization objects',
      required: true,
      condition: {
        field: 'operation',
        value: ['create_organizations_bulk'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of Zendesk organization objects based on the user's description.
Each organization object should include: name, and optionally domain_names, tags, notes.

Example structure:
[
  {
    "name": "Acme Corp",
    "domain_names": ["acme.com", "acme.io"],
    "tags": ["enterprise", "priority"],
    "notes": "Key customer since 2020"
  }
]

Return ONLY the JSON array - no explanations.`,
        placeholder: 'Describe the organizations to create...',
        generationType: 'json-object',
      },
    },
    // Search fields
    {
      id: 'query',
      title: 'Query',
      type: 'short-input',
      placeholder: 'Search query',
      required: {
        field: 'operation',
        value: ['search', 'search_count'],
      },
      condition: {
        field: 'operation',
        value: ['search_users', 'search', 'search_count'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a Zendesk search query based on the user's description.
Use Zendesk search syntax for precise results:
- type:ticket, type:user, type:organization - filter by type (Search ignores type: and uses Resource Type)
- status:open, status:pending, status:solved - ticket status
- priority:urgent, priority:high - ticket priority
- assignee:name - assigned to specific agent
- created>2024-01-01 - date filters
- tags:billing - filter by tags
- "exact phrase" - exact match

Examples:
- "urgent tickets from last week" -> type:ticket priority:urgent created>1week
- "open tickets about billing" -> type:ticket status:open tags:billing
- "customers named John" -> type:user name:John*

Return ONLY the search query - no explanations.`,
        placeholder: 'Describe what you want to search for...',
      },
    },
    {
      id: 'filterType',
      title: 'Resource Type',
      type: 'dropdown',
      options: [
        { label: 'Ticket', id: 'ticket' },
        { label: 'User', id: 'user' },
        { label: 'Organization', id: 'organization' },
        { label: 'Group', id: 'group' },
      ],
      required: true,
      condition: {
        field: 'operation',
        value: ['search'],
      },
    },
    {
      id: 'externalId',
      title: 'External ID',
      type: 'short-input',
      placeholder: 'External ID from your system',
      condition: {
        field: 'operation',
        value: ['search_users'],
      },
      mode: 'advanced',
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'dropdown',
      options: [
        { label: 'Updated At (Asc)', id: 'updated_at' },
        { label: 'Updated At (Desc)', id: '-updated_at' },
        { label: 'ID (Asc)', id: 'id' },
        { label: 'ID (Desc)', id: '-id' },
        { label: 'Status (Asc)', id: 'status' },
        { label: 'Status (Desc)', id: '-status' },
      ],
      fillWhenShown: 'updated_at',
      condition: {
        field: 'operation',
        value: ['get_tickets'],
      },
      mode: 'advanced',
    },
    {
      id: 'commentBody',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Comment to add to the ticket',
      required: true,
      condition: { field: 'operation', value: ['add_ticket_comment'] },
    },
    {
      id: 'commentVisibility',
      title: 'Visibility',
      type: 'dropdown',
      options: [
        { label: 'Internal note', id: 'internal' },
        { label: 'Public reply', id: 'public' },
      ],
      value: () => 'internal',
      description: 'A public reply is visible to the requester and can email them',
      condition: { field: 'operation', value: ['add_ticket_comment'] },
    },
    {
      id: 'commentSort',
      title: 'Sort',
      type: 'dropdown',
      options: [
        { label: 'Default (oldest first)', id: '' },
        { label: 'Oldest first', id: 'created_at' },
        { label: 'Newest first', id: '-created_at' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['get_ticket_comments'] },
      mode: 'advanced',
    },
    {
      id: 'ticketTags',
      title: 'Tags',
      type: 'short-input',
      placeholder: 'Comma-separated tags (e.g., billing, urgent)',
      required: true,
      condition: { field: 'operation', value: ['add_ticket_tags', 'remove_ticket_tags'] },
    },
    {
      id: 'targetCommentPublic',
      title: 'Merge Comment Visibility',
      type: 'dropdown',
      options: [
        { label: 'Default (public reply)', id: '' },
        { label: 'Public reply', id: 'true' },
        { label: 'Internal note', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['merge_tickets'] },
      mode: 'advanced',
    },
    {
      id: 'jobStatusId',
      title: 'Job ID',
      type: 'short-input',
      placeholder: 'Job ID from a bulk or merge operation',
      required: true,
      condition: { field: 'operation', value: ['get_job_status'] },
    },
    {
      id: 'viewId',
      title: 'View ID',
      type: 'short-input',
      placeholder: 'View ID, or incoming, my, my_groups',
      required: true,
      condition: { field: 'operation', value: ['get_view_tickets'] },
    },
    {
      id: 'viewActive',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'All views', id: '' },
        { label: 'Active', id: 'true' },
        { label: 'Inactive', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['get_views'] },
      mode: 'advanced',
    },
    {
      id: 'viewAccess',
      title: 'Access',
      type: 'dropdown',
      options: [
        { label: 'Any access', id: '' },
        { label: 'Personal', id: 'personal' },
        { label: 'Shared', id: 'shared' },
        { label: 'Account', id: 'account' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['get_views'] },
      mode: 'advanced',
    },
    {
      id: 'macroId',
      title: 'Macro ID',
      type: 'short-input',
      placeholder: 'Macro ID',
      required: true,
      condition: { field: 'operation', value: ['preview_macro'] },
    },
    {
      id: 'macroActive',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'All macros', id: '' },
        { label: 'Active', id: 'true' },
        { label: 'Inactive', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['get_macros'] },
      mode: 'advanced',
    },
    {
      id: 'macroAccess',
      title: 'Access',
      type: 'dropdown',
      options: [
        { label: 'Any access', id: '' },
        { label: 'Personal', id: 'personal' },
        { label: 'Agents (admins only)', id: 'agents' },
        { label: 'Shared', id: 'shared' },
        { label: 'Account', id: 'account' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['get_macros'] },
      mode: 'advanced',
    },
    {
      id: 'memberGroupId',
      title: 'Group ID',
      type: 'short-input',
      placeholder: 'Group ID',
      required: true,
      condition: { field: 'operation', value: ['get_group_users'] },
    },
    {
      id: 'ticketRelation',
      title: 'Relation',
      type: 'dropdown',
      options: [
        { label: 'Default (requested)', id: '' },
        { label: 'Requested', id: 'requested' },
        { label: 'Assigned', id: 'assigned' },
        { label: 'Copied on', id: 'ccd' },
        { label: 'Followed', id: 'followed' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['get_user_tickets'] },
    },
    {
      id: 'upsertEmail',
      title: 'Email',
      type: 'short-input',
      placeholder: 'User email (required without an external ID)',
      condition: { field: 'operation', value: ['create_or_update_user'] },
    },
    {
      id: 'upsertExternalId',
      title: 'External ID',
      type: 'short-input',
      placeholder: 'ID from your system (required without an email)',
      condition: { field: 'operation', value: ['create_or_update_user'] },
    },
    {
      id: 'skipVerifyEmail',
      title: 'Verification Email',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Do not send', id: 'true' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['create_or_update_user'] },
      mode: 'advanced',
    },
    {
      id: 'verified',
      title: 'Verified',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Verified', id: 'true' },
        { label: 'Not verified', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['create_user', 'update_user'] },
      mode: 'advanced',
    },
    {
      id: 'permissionSet',
      title: 'Custom Role ID',
      type: 'short-input',
      placeholder: 'Custom role ID (Enterprise plans)',
      condition: { field: 'operation', value: ['get_users'] },
      mode: 'advanced',
    },
    {
      id: 'userFields',
      title: 'Custom User Fields',
      type: 'long-input',
      placeholder: '{"plan": "enterprise"}',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object of Zendesk custom user fields based on the user's description.
Each key is the field key set in Zendesk and each value is the value to set.

Example: {"plan": "enterprise", "renewal_date": "2026-01-31"}

Return ONLY the JSON object - no explanations.`,
        placeholder: 'Describe the custom field values to set...',
        generationType: 'json-object',
      },
      condition: {
        field: 'operation',
        value: ['create_user', 'update_user', 'create_or_update_user'],
      },
      mode: 'advanced',
    },
    {
      id: 'organizationFields',
      title: 'Custom Organization Fields',
      type: 'long-input',
      placeholder: '{"plan": "enterprise"}',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object of Zendesk custom organization fields based on the user's description.
Each key is the field key set in Zendesk and each value is the value to set.

Example: {"plan": "enterprise", "renewal_date": "2026-01-31"}

Return ONLY the JSON object - no explanations.`,
        placeholder: 'Describe the custom field values to set...',
        generationType: 'json-object',
      },
      condition: { field: 'operation', value: ['create_organization', 'update_organization'] },
      mode: 'advanced',
    },
    {
      id: 'articleQuery',
      title: 'Search Text',
      type: 'short-input',
      placeholder: 'Text to search for (optional with a category, section, or label)',
      condition: { field: 'operation', value: ['search_articles'] },
    },
    {
      id: 'articleId',
      title: 'Article ID',
      type: 'short-input',
      placeholder: 'Article ID',
      required: true,
      condition: { field: 'operation', value: ['get_article'] },
    },
    {
      id: 'articleLocale',
      title: 'Locale',
      type: 'short-input',
      placeholder: 'Locale (e.g., en-us)',
      condition: { field: 'operation', value: ['search_articles', 'get_article'] },
      mode: 'advanced',
    },
    {
      id: 'articleCategoryIds',
      title: 'Category IDs',
      type: 'short-input',
      placeholder: 'Comma-separated category IDs',
      condition: { field: 'operation', value: ['search_articles'] },
      mode: 'advanced',
    },
    {
      id: 'articleSectionIds',
      title: 'Section IDs',
      type: 'short-input',
      placeholder: 'Comma-separated section IDs',
      condition: { field: 'operation', value: ['search_articles'] },
      mode: 'advanced',
    },
    {
      id: 'articleLabels',
      title: 'Labels',
      type: 'short-input',
      placeholder: 'Comma-separated labels',
      condition: { field: 'operation', value: ['search_articles'] },
      mode: 'advanced',
    },
    // Pagination fields
    {
      id: 'perPage',
      title: 'Per Page',
      type: 'short-input',
      placeholder: 'Results per page (max: 100)',
      condition: {
        field: 'operation',
        value: [
          'get_tickets',
          'get_users',
          'get_organizations',
          'search_users',
          'autocomplete_organizations',
          'search',
          'search_articles',
          'get_ticket_comments',
          'get_ticket_audits',
          'get_views',
          'get_view_tickets',
          'get_macros',
          'get_groups',
          'get_group_users',
          'get_ticket_fields',
          'get_user_tickets',
          'get_organization_users',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'pageAfter',
      title: 'Page After (Cursor)',
      type: 'short-input',
      placeholder: 'Cursor from previous response (after_cursor)',
      description: 'Cursor value from a previous response to fetch the next page of results',
      condition: {
        field: 'operation',
        value: [
          'get_tickets',
          'get_users',
          'get_organizations',
          'search',
          'get_ticket_comments',
          'get_ticket_audits',
          'get_views',
          'get_view_tickets',
          'get_macros',
          'get_groups',
          'get_group_users',
          'get_ticket_fields',
          'get_user_tickets',
          'get_organization_users',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page Number',
      type: 'short-input',
      placeholder: 'Page number (default: 1)',
      description: 'Page number for offset-based pagination',
      condition: {
        field: 'operation',
        value: ['search_users', 'autocomplete_organizations', 'search_articles'],
      },
      mode: 'advanced',
    },
    ...getTrigger('zendesk_ticket_created').subBlocks,
    ...getTrigger('zendesk_ticket_status_changed').subBlocks,
    ...getTrigger('zendesk_ticket_comment_added').subBlocks,
    ...getTrigger('zendesk_ticket_priority_changed').subBlocks,
    ...getTrigger('zendesk_webhook').subBlocks,
  ],
  tools: {
    access: [
      'zendesk_get_tickets',
      'zendesk_get_ticket',
      'zendesk_create_ticket',
      'zendesk_create_tickets_bulk',
      'zendesk_update_ticket',
      'zendesk_update_tickets_bulk',
      'zendesk_delete_ticket',
      'zendesk_merge_tickets',
      'zendesk_get_users',
      'zendesk_get_user',
      'zendesk_get_current_user',
      'zendesk_search_users',
      'zendesk_create_user',
      'zendesk_create_users_bulk',
      'zendesk_update_user',
      'zendesk_update_users_bulk',
      'zendesk_delete_user',
      'zendesk_get_organizations',
      'zendesk_get_organization',
      'zendesk_autocomplete_organizations',
      'zendesk_create_organization',
      'zendesk_create_organizations_bulk',
      'zendesk_update_organization',
      'zendesk_delete_organization',
      'zendesk_search',
      'zendesk_search_count',
      'zendesk_get_ticket_comments',
      'zendesk_add_ticket_comment',
      'zendesk_add_ticket_tags',
      'zendesk_remove_ticket_tags',
      'zendesk_get_ticket_audits',
      'zendesk_get_ticket_metrics',
      'zendesk_get_views',
      'zendesk_get_view_tickets',
      'zendesk_get_macros',
      'zendesk_preview_macro',
      'zendesk_get_groups',
      'zendesk_get_group_users',
      'zendesk_get_ticket_fields',
      'zendesk_get_user_tickets',
      'zendesk_create_or_update_user',
      'zendesk_get_organization_users',
      'zendesk_get_job_status',
      'zendesk_search_articles',
      'zendesk_get_article',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'get_tickets':
            return 'zendesk_get_tickets'
          case 'get_ticket':
            return 'zendesk_get_ticket'
          case 'create_ticket':
            return 'zendesk_create_ticket'
          case 'create_tickets_bulk':
            return 'zendesk_create_tickets_bulk'
          case 'update_ticket':
            return 'zendesk_update_ticket'
          case 'update_tickets_bulk':
            return 'zendesk_update_tickets_bulk'
          case 'delete_ticket':
            return 'zendesk_delete_ticket'
          case 'merge_tickets':
            return 'zendesk_merge_tickets'
          case 'get_users':
            return 'zendesk_get_users'
          case 'get_user':
            return 'zendesk_get_user'
          case 'get_current_user':
            return 'zendesk_get_current_user'
          case 'search_users':
            return 'zendesk_search_users'
          case 'create_user':
            return 'zendesk_create_user'
          case 'create_users_bulk':
            return 'zendesk_create_users_bulk'
          case 'update_user':
            return 'zendesk_update_user'
          case 'update_users_bulk':
            return 'zendesk_update_users_bulk'
          case 'delete_user':
            return 'zendesk_delete_user'
          case 'get_organizations':
            return 'zendesk_get_organizations'
          case 'get_organization':
            return 'zendesk_get_organization'
          case 'autocomplete_organizations':
            return 'zendesk_autocomplete_organizations'
          case 'create_organization':
            return 'zendesk_create_organization'
          case 'create_organizations_bulk':
            return 'zendesk_create_organizations_bulk'
          case 'update_organization':
            return 'zendesk_update_organization'
          case 'delete_organization':
            return 'zendesk_delete_organization'
          case 'search':
            return 'zendesk_search'
          case 'search_count':
            return 'zendesk_search_count'
          case 'get_ticket_comments':
            return 'zendesk_get_ticket_comments'
          case 'add_ticket_comment':
            return 'zendesk_add_ticket_comment'
          case 'add_ticket_tags':
            return 'zendesk_add_ticket_tags'
          case 'remove_ticket_tags':
            return 'zendesk_remove_ticket_tags'
          case 'get_ticket_audits':
            return 'zendesk_get_ticket_audits'
          case 'get_ticket_metrics':
            return 'zendesk_get_ticket_metrics'
          case 'get_views':
            return 'zendesk_get_views'
          case 'get_view_tickets':
            return 'zendesk_get_view_tickets'
          case 'get_macros':
            return 'zendesk_get_macros'
          case 'preview_macro':
            return 'zendesk_preview_macro'
          case 'get_groups':
            return 'zendesk_get_groups'
          case 'get_group_users':
            return 'zendesk_get_group_users'
          case 'get_ticket_fields':
            return 'zendesk_get_ticket_fields'
          case 'get_user_tickets':
            return 'zendesk_get_user_tickets'
          case 'create_or_update_user':
            return 'zendesk_create_or_update_user'
          case 'get_organization_users':
            return 'zendesk_get_organization_users'
          case 'get_job_status':
            return 'zendesk_get_job_status'
          case 'search_articles':
            return 'zendesk_search_articles'
          case 'get_article':
            return 'zendesk_get_article'
          default:
            throw new Error(`Unknown operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const {
          apiToken,
          organizationName,
          commentPublic,
          userFields,
          organizationFields,
          ...rest
        } = params
        const cleanParams: Record<string, unknown> = { apiToken }

        Object.entries(rest).forEach(([key, value]) => {
          if (value !== undefined && value !== null && value !== '') {
            cleanParams[key] = value
          }
        })

        // Organization tools take `name`; the block's `name` field belongs to users.
        const selectedOperation = mapperOperation(params, context)
        if (
          selectedOperation === 'autocomplete_organizations' ||
          selectedOperation === 'create_organization' ||
          selectedOperation === 'update_organization'
        ) {
          cleanParams.name = organizationName || toolCallArg(context, rest.name) || undefined
        }

        // A filled user or organization field replaces `customFields`. When it is blank, a ticket
        // `customFields` value left in the block is still sent, so saved workflows do not change.
        const filled = (value: unknown) =>
          typeof value === 'string' && !value.trim() ? undefined : value
        const fieldsByOperation: Record<string, unknown> = {
          create_user: userFields,
          update_user: userFields,
          create_organization: organizationFields,
          update_organization: organizationFields,
        }
        const customFields = filled(fieldsByOperation[selectedOperation])
        if (customFields) {
          cleanParams.customFields = failToolCallOnError(context, () =>
            JSON.stringify(parseZendeskFields(customFields))
          )
        }

        // The saved values these names hold on the canvas belong to other operations.
        if (selectedOperation === 'create_or_update_user') {
          const field = (blockValue: unknown, toolValue: unknown) =>
            blockFieldOrToolArg(context, blockValue, toolValue) || undefined
          cleanParams.userEmail = field(rest.upsertEmail, rest.userEmail)
          cleanParams.externalId = field(rest.upsertExternalId, rest.externalId)
          cleanParams.customFields = field(filled(userFields), rest.customFields)
        }

        cleanParams.commentPublic = parseOptionalBooleanInput(commentPublic)
        return cleanParams
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    email: { type: 'string', description: 'Zendesk email address' },
    apiToken: { type: 'string', description: 'Zendesk API token' },
    subdomain: { type: 'string', description: 'Zendesk subdomain' },
    sort: { type: 'string', description: 'Sort field for ticket listing' },
  },
  outputs: {
    // Ticket operations - list
    tickets: {
      type: 'json',
      description: 'Array of ticket objects (get_tickets, get_view_tickets, get_user_tickets)',
    },
    // Ticket operations - single
    ticket: {
      type: 'json',
      description:
        'Single ticket object (get_ticket, create_ticket, update_ticket, add_ticket_comment)',
    },
    // User operations - list
    users: {
      type: 'json',
      description:
        'Array of user objects (get_users, search_users, get_group_users, get_organization_users)',
    },
    // User operations - single
    user: {
      type: 'json',
      description:
        'Single user object (get_user, get_current_user, create_user, update_user, create_or_update_user)',
    },
    // Organization operations - list
    organizations: {
      type: 'json',
      description: 'Array of organization objects (get_organizations, autocomplete_organizations)',
    },
    // Organization operations - single
    organization: {
      type: 'json',
      description:
        'Single organization object (get_organization, create_organization, update_organization)',
    },
    // Search operations
    results: { type: 'json', description: 'Array of search result objects (search)' },
    count: { type: 'number', description: 'Number of matching results (search_count)' },
    // Bulk/async operations
    jobStatus: {
      type: 'json',
      description:
        'Job status for async operations (create_tickets_bulk, update_tickets_bulk, merge_tickets, create_users_bulk, update_users_bulk, create_organizations_bulk)',
    },
    job_status: {
      type: 'json',
      description:
        'Job status (id, url, status, job_type, total, progress, message, results) for bulk and merge operations',
    },
    job_id: { type: 'string', description: 'Background job ID for bulk and merge operations' },
    ticket_id: {
      type: 'any',
      description:
        'Ticket ID: a number from get, create, and update ticket; a string from delete ticket',
    },
    target_ticket_id: {
      type: 'string',
      description: 'Ticket the source tickets were merged into (merge_tickets)',
    },
    user_id: {
      type: 'any',
      description:
        'User ID: a number from get, current, create, and update user; a string from delete user',
    },
    organization_id: {
      type: 'any',
      description:
        'Organization ID: a number from get, create, and update organization; a string from delete organization',
    },
    comments: {
      type: 'json',
      description:
        'Ticket comments [{id, type, author_id, body, html_body, public, created_at, attachments}] (get_ticket_comments)',
    },
    audit_id: {
      type: 'number',
      description: 'Audit that recorded the comment (add_ticket_comment)',
    },
    tags: {
      type: 'json',
      description: 'Tags on the ticket after the change (add_ticket_tags, remove_ticket_tags)',
    },
    audits: {
      type: 'json',
      description:
        'Ticket updates [{id, ticket_id, author_id, created_at, via, events}] (get_ticket_audits)',
    },
    ticket_metric: {
      type: 'json',
      description:
        'Ticket metrics (replies, reopens, reply_time_in_minutes, full_resolution_time_in_minutes, solved_at) (get_ticket_metrics)',
    },
    views: {
      type: 'json',
      description: 'Views [{id, title, description, active, conditions}] (get_views)',
    },
    macros: {
      type: 'json',
      description: 'Macros [{id, title, description, active, actions}] (get_macros)',
    },
    macro_preview: {
      type: 'json',
      description: 'The ticket as it would be after the macro (preview_macro)',
    },
    groups: { type: 'json', description: 'Groups [{id, name, description}] (get_groups)' },
    ticket_fields: {
      type: 'json',
      description:
        'Ticket fields [{id, type, title, required, custom_field_options}] (get_ticket_fields)',
    },
    articles: {
      type: 'json',
      description:
        'Help Center articles without their body [{id, title, html_url, snippet}] (search_articles)',
    },
    article: {
      type: 'json',
      description: 'Help Center article (id, title, body, html_url, locale) (get_article)',
    },
    // Delete operations
    deleted: {
      type: 'boolean',
      description: 'Deletion confirmation (delete_ticket, delete_user, delete_organization)',
    },
    // Cursor-based pagination (shared across list operations)
    paging: {
      type: 'json',
      description:
        'Pagination information (after_cursor, has_more, next_page); search_users, autocomplete_organizations, and search_articles page by number, so after_cursor is null there',
    },
    // Metadata (shared across all operations)
    metadata: {
      type: 'json',
      description: 'List metadata (total_returned, has_more)',
    },
  },

  triggers: {
    enabled: true,
    available: [
      'zendesk_ticket_created',
      'zendesk_ticket_status_changed',
      'zendesk_ticket_comment_added',
      'zendesk_ticket_priority_changed',
      'zendesk_webhook',
    ],
  },
}

export const ZendeskV2Block: BlockConfig = {
  ...ZendeskBlock,
  type: 'zendesk_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(ZendeskBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'zendesk',
    title: 'Zendesk Credential',
  }),
}

export const ZendeskBlockMeta = {
  tags: ['customer-support', 'ticketing'],
  url: 'https://www.zendesk.com',
  templates: [
    {
      icon: ZendeskIcon,
      title: 'Zendesk ticket knowledge search',
      prompt:
        'Create a knowledge base connected to my Zendesk account so all past tickets, resolutions, and agent notes are automatically synced and searchable. Then build an agent my support team can ask things like "how do we usually resolve the SSO login issue?" or "has anyone reported this billing bug before?" to find past solutions instantly.',
      modules: ['knowledge-base', 'agent'],
      category: 'support',
      tags: ['support', 'research', 'team'],
    },
    {
      icon: ZendeskIcon,
      title: 'Zendesk auto-classifier',
      prompt:
        'Build a scheduled workflow that polls Zendesk for new tickets, classifies each one by product area, severity, and intent, applies the matching tags, sets priority, and assigns it to the right group so triage happens automatically.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'support',
      tags: ['support', 'automation'],
    },
    {
      icon: ZendeskIcon,
      title: 'Zendesk SLA breach alert',
      prompt:
        'Create a scheduled workflow that searches Zendesk every 15 minutes for tickets at risk of breaching first-response or resolution SLA, summarizes each one, and posts a Slack alert to the responsible group with deep links to the tickets.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'support',
      tags: ['support', 'monitoring', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: ZendeskIcon,
      title: 'Zendesk ticket deflector',
      prompt:
        'Create a knowledge base from help center articles and past ticket resolutions, then build a scheduled workflow that polls for new Zendesk tickets, drafts a public reply using the knowledge base with citations, and posts it as an internal note for agents to send with one click.',
      modules: ['scheduled', 'knowledge-base', 'agent', 'workflows'],
      category: 'support',
      tags: ['support', 'automation', 'communication'],
    },
    {
      icon: ZendeskIcon,
      title: 'Zendesk to Jira engineering bridge',
      prompt:
        'Build a scheduled workflow that searches Zendesk for tickets newly tagged as a bug, creates a linked Jira issue with the ticket details and customer impact, and posts the Jira link back as an internal note on the Zendesk ticket.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'support',
      tags: ['support', 'engineering', 'automation'],
      alsoIntegrations: ['jira'],
    },
    {
      icon: ZendeskIcon,
      title: 'Zendesk weekly CX pulse',
      prompt:
        'Create a scheduled weekly workflow that pulls Zendesk ticket volume, CSAT, top tags, and recurring issues, generates a narrative CX pulse with week-over-week deltas, and posts it to Slack with links to the standout tickets.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'support',
      tags: ['support', 'reporting', 'analysis'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: ZendeskIcon,
      title: 'Zendesk customer record sync',
      prompt:
        'Build a workflow that watches my CRM for new or updated accounts, searches Zendesk for the matching user and organization, and creates or updates them in bulk so support agents always see the latest company, plan, and contact details on every ticket.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'crm', 'sync'],
      alsoIntegrations: ['salesforce'],
    },
  ],
  skills: [
    {
      name: 'triage-new-ticket',
      description:
        'Read a Zendesk ticket, classify it, and update priority, tags, and assignee accordingly.',
      content:
        '# Triage a Zendesk Ticket\n\nClassify an incoming ticket and route it correctly.\n\n## Steps\n1. Get the ticket by ID to read the subject, description, and requester.\n2. Classify the issue type, urgency, and the team or queue it belongs to.\n3. Update the ticket with the right priority, tags, and assignee or group.\n4. Optionally add an internal note explaining the triage decision.\n\n## Output\nReport the ticket ID, the classification, and the priority, tags, and assignee set. Note anything that needs human review.',
    },
    {
      name: 'create-support-ticket',
      description:
        'Create a Zendesk ticket from an inbound request, linking it to the right requester.',
      content:
        '# Create a Zendesk Ticket\n\nLog an inbound issue as a support ticket.\n\n## Steps\n1. Gather the subject, description, and requester details.\n2. Look up the requester with search-users, creating the user if they do not exist.\n3. Call create-ticket with the subject, body, requester, priority, and any tags.\n4. Capture the new ticket ID.\n\n## Output\nReturn the created ticket ID, its priority, and the requester it is linked to. Confirm whether a new user was created.',
    },
    {
      name: 'search-tickets',
      description:
        'Run a Zendesk search to find tickets matching status, requester, or keyword criteria.',
      content:
        '# Search Zendesk Tickets\n\nFind tickets that match a set of conditions.\n\n## Steps\n1. Express the criteria as a Zendesk search query, for example status, tags, requester, or keyword.\n2. Call the search operation, choosing the right sort order.\n3. Read the results and pull the fields needed for the task.\n\n## Output\nReturn the matching tickets with ID, subject, status, priority, and assignee. State the query used and the total count via search-count if a volume figure is needed.',
    },
    {
      name: 'sync-organization',
      description:
        'Create or update a Zendesk organization and its associated users for account hygiene.',
      content:
        '# Sync a Zendesk Organization\n\nKeep an organization record and its users accurate.\n\n## Steps\n1. Look up the organization with get-organizations or autocomplete-organizations to check if it exists.\n2. Create the organization, or update it with the latest name, domains, and details.\n3. Reconcile the associated users, creating or updating them so they map to the organization.\n\n## Output\nReport the organization ID and whether it was created or updated, plus a count of users created or updated. List any conflicts found.',
    },
  ],
} as const satisfies BlockMeta
