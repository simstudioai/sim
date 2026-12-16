import { toBooleanFromInput } from '@sim/utils/coerce'
import { SequenzyIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation } from '@/blocks/utils'

const EMAIL_REQUIRED_OPERATIONS = [
  'sequenzy_create_subscriber',
  'sequenzy_get_subscriber',
  'sequenzy_add_tag',
  'sequenzy_remove_tag',
]

const EMAIL_VISIBLE_OPERATIONS = [...EMAIL_REQUIRED_OPERATIONS, 'sequenzy_trigger_event']

const EXTERNAL_ID_OPERATIONS = ['sequenzy_create_subscriber', 'sequenzy_trigger_event']

const NAME_OPERATIONS = ['sequenzy_create_subscriber', 'sequenzy_trigger_event']

const TAG_OPERATIONS = ['sequenzy_add_tag', 'sequenzy_remove_tag']

export const SequenzyBlock: BlockConfig = {
  type: 'sequenzy',
  name: 'Sequenzy',
  description: 'Send transactional emails and manage subscribers, tags, and events with Sequenzy.',
  longDescription:
    'Send transactional or marketing emails via templates or direct HTML, create and retrieve subscribers, trigger lifecycle events, and add or remove subscriber tags in Sequenzy.',
  docsLink: 'https://docs.sim.ai/integrations/sequenzy',
  category: 'tools',
  integrationType: IntegrationType.Email,
  bgColor: '#FC655F',
  icon: SequenzyIcon,
  authMode: AuthMode.ApiKey,

  canvasPresentation: {
    defaultTitle: 'Sequenzy',
    sentences: {
      byOperation: {
        sequenzy_send_email: [
          { text: 'Send email to', field: 'to', core: true },
          { text: 'using template', field: 'slug' },
          { text: 'about', field: 'subject' },
        ],
        sequenzy_create_subscriber: [
          { text: 'Create subscriber', field: 'email', core: true },
          { text: 'with tags', field: 'tags' },
        ],
        sequenzy_get_subscriber: [{ text: 'Read subscriber', field: 'email', core: true }],
        sequenzy_trigger_event: [
          { text: 'Trigger event', field: 'event', core: true },
          { text: 'for', field: ['email', 'externalId'] },
        ],
        sequenzy_add_tag: [
          { text: 'Add tag', field: 'tag', core: true },
          { text: 'to', field: 'email', core: true },
        ],
        sequenzy_remove_tag: [
          { text: 'Remove tag', field: 'tag', core: true },
          { text: 'from', field: 'email', core: true },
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
        { label: 'Send Email', id: 'sequenzy_send_email' },
        { label: 'Create Subscriber', id: 'sequenzy_create_subscriber' },
        { label: 'Get Subscriber', id: 'sequenzy_get_subscriber' },
        { label: 'Trigger Event', id: 'sequenzy_trigger_event' },
        { label: 'Add Tag', id: 'sequenzy_add_tag' },
        { label: 'Remove Tag', id: 'sequenzy_remove_tag' },
      ],
      value: () => 'sequenzy_send_email',
    },
    {
      id: 'credential',
      title: 'Sequenzy Account',
      type: 'oauth-input',
      serviceId: 'sequenzy',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Sequenzy credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Sequenzy Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },

    // Send Email fields
    {
      id: 'to',
      title: 'To',
      canvasNoun: 'a recipient',
      type: 'short-input',
      placeholder: 'recipient@example.com (comma-separated for multiple)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      required: true,
    },
    {
      id: 'slug',
      title: 'Template Slug',
      type: 'short-input',
      placeholder: 'welcome-email (or leave empty to send subject + body)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    {
      id: 'subject',
      title: 'Subject',
      type: 'short-input',
      placeholder: 'Email subject (required when not using a template slug)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a concise email subject line (50 characters or less) matching the user description. Return ONLY the subject line.',
        placeholder: 'Describe the email subject...',
      },
    },
    {
      id: 'body',
      title: 'Body',
      type: 'long-input',
      placeholder: 'HTML or plain text body (required when not using a template slug)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate clear HTML email body content matching the user description. Return ONLY the HTML body.',
        placeholder: 'Describe the email content...',
      },
    },
    {
      id: 'variables',
      title: 'Variables',
      type: 'code',
      language: 'json',
      placeholder: '{"firstName": "Ada", "resetUrl": "https://app.example.com/reset"}',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON object of template merge variables for a Sequenzy email. Return ONLY a JSON object.',
        placeholder: 'Describe the template variables...',
      },
    },
    {
      id: 'from',
      title: 'From Address',
      type: 'short-input',
      placeholder: 'Defaults to your verified Sequenzy sender',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'replyTo',
      title: 'Reply To',
      type: 'short-input',
      placeholder: 'Defaults to your workspace reply profile',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'preview',
      title: 'Preview Text',
      type: 'short-input',
      placeholder: 'Short inbox preview snippet',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'cc',
      title: 'CC',
      type: 'short-input',
      placeholder: 'cc@example.com (comma-separated)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'bcc',
      title: 'BCC',
      type: 'short-input',
      placeholder: 'bcc@example.com (comma-separated)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'emailType',
      title: 'Email Type',
      type: 'dropdown',
      options: [
        { label: 'Transactional (Default)', id: 'transactional' },
        { label: 'Marketing', id: 'marketing' },
      ],
      value: () => 'transactional',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'trackAs',
      title: 'Track As Slug',
      type: 'short-input',
      placeholder: 'weekly-digest (direct content sends only)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'subscriberExternalId',
      title: 'Subscriber External ID',
      type: 'short-input',
      placeholder: 'usr_123 (single-recipient analytics/localization)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },
    {
      id: 'idempotencyKey',
      title: 'Idempotency Key',
      type: 'short-input',
      placeholder: 'Unique key to deduplicate retries for 14 days',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
      mode: 'advanced',
    },

    // Shared subscriber email field
    {
      id: 'email',
      title: 'Email',
      canvasNoun: 'a subscriber',
      type: 'short-input',
      placeholder: 'user@example.com',
      condition: { field: 'operation', value: EMAIL_VISIBLE_OPERATIONS },
      required: { field: 'operation', value: EMAIL_REQUIRED_OPERATIONS },
    },

    // Trigger Event primary field
    {
      id: 'event',
      title: 'Event Name',
      type: 'short-input',
      placeholder: 'trial.started',
      condition: { field: 'operation', value: 'sequenzy_trigger_event' },
      required: true,
    },

    // Tag primary field
    {
      id: 'tag',
      title: 'Tag',
      type: 'short-input',
      placeholder: 'pro-plan',
      condition: { field: 'operation', value: TAG_OPERATIONS },
      required: true,
    },

    // External ID (create_subscriber + trigger_event)
    {
      id: 'externalId',
      title: 'External ID',
      type: 'short-input',
      placeholder: 'usr_123 (optional external user ID)',
      condition: { field: 'operation', value: EXTERNAL_ID_OPERATIONS },
      mode: 'advanced',
    },

    // Profile fields (create_subscriber + trigger_event)
    {
      id: 'firstName',
      title: 'First Name',
      type: 'short-input',
      placeholder: 'Ada',
      condition: { field: 'operation', value: NAME_OPERATIONS },
    },
    {
      id: 'lastName',
      title: 'Last Name',
      type: 'short-input',
      placeholder: 'Lovelace',
      condition: { field: 'operation', value: NAME_OPERATIONS },
    },

    // Create Subscriber specific fields
    {
      id: 'tags',
      title: 'Tags',
      type: 'short-input',
      placeholder: 'saas, trial (comma-separated or JSON array)',
      condition: { field: 'operation', value: 'sequenzy_create_subscriber' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate comma-separated tag names for a Sequenzy subscriber. Return ONLY the comma-separated tag names.',
        placeholder: 'Describe the subscriber tags...',
      },
    },
    {
      id: 'lists',
      title: 'List IDs',
      type: 'short-input',
      placeholder: 'list_123, list_456 (comma-separated or JSON array)',
      condition: { field: 'operation', value: 'sequenzy_create_subscriber' },
      mode: 'advanced',
    },
    {
      id: 'customAttributes',
      title: 'Custom Attributes',
      type: 'code',
      language: 'json',
      placeholder: '{"plan": "pro", "company": "Acme"}',
      condition: { field: 'operation', value: 'sequenzy_create_subscriber' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON object of custom subscriber attributes for Sequenzy. Return ONLY a JSON object.',
        placeholder: 'Describe the custom attributes...',
      },
    },
    {
      id: 'duplicateStrategy',
      title: 'Duplicate Strategy',
      type: 'dropdown',
      options: [
        { label: 'Skip (Default)', id: '' },
        { label: 'Merge', id: 'merge' },
        { label: 'Overwrite', id: 'overwrite' },
        { label: 'Skip', id: 'skip' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'sequenzy_create_subscriber' },
      mode: 'advanced',
    },
    {
      id: 'enrollInSequences',
      title: 'Enroll in Sequences',
      type: 'dropdown',
      options: [
        { label: 'Default (True)', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'sequenzy_create_subscriber' },
      mode: 'advanced',
    },

    // Trigger Event optional fields
    {
      id: 'properties',
      title: 'Event Properties',
      type: 'code',
      language: 'json',
      placeholder: '{"plan": "pro", "amount": 49}',
      condition: { field: 'operation', value: 'sequenzy_trigger_event' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON object of event properties for a Sequenzy subscriber event. Return ONLY a JSON object.',
        placeholder: 'Describe the event properties...',
      },
    },
    {
      id: 'eventId',
      title: 'Event ID',
      type: 'short-input',
      placeholder: 'evt_123 (unique ID for retry deduplication)',
      condition: { field: 'operation', value: 'sequenzy_trigger_event' },
      mode: 'advanced',
    },
    {
      id: 'occurredAt',
      title: 'Occurred At',
      type: 'short-input',
      placeholder: '2026-01-15T12:00:00Z (defaults to now)',
      condition: { field: 'operation', value: 'sequenzy_trigger_event' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt:
          'Generate an ISO 8601 timestamp for when the event occurred. Return ONLY the timestamp string.',
        placeholder: 'Describe when the event occurred...',
      },
    },
  ],

  tools: {
    access: [
      'sequenzy_send_email',
      'sequenzy_create_subscriber',
      'sequenzy_get_subscriber',
      'sequenzy_trigger_event',
      'sequenzy_add_tag',
      'sequenzy_remove_tag',
    ],
    config: {
      tool: (params) => params.operation || 'sequenzy_send_email',
      params: (params, context) => {
        const operation = mapperOperation(params, context) || 'sequenzy_send_email'
        const base: Record<string, unknown> = {}
        if (params.oauthCredential !== undefined) {
          base.oauthCredential = params.oauthCredential
        }

        switch (operation) {
          case 'sequenzy_send_email':
            return {
              ...base,
              to: params.to,
              slug: params.slug || undefined,
              subject: params.subject || undefined,
              body: params.body || undefined,
              preview: params.preview || undefined,
              from: params.from || undefined,
              replyTo: params.replyTo || undefined,
              cc: params.cc || undefined,
              bcc: params.bcc || undefined,
              variables: params.variables || undefined,
              emailType: params.emailType || undefined,
              trackAs: params.trackAs || undefined,
              subscriberExternalId: params.subscriberExternalId || undefined,
              idempotencyKey: params.idempotencyKey || undefined,
            }
          case 'sequenzy_create_subscriber':
            return {
              ...base,
              email: params.email,
              externalId: params.externalId || undefined,
              firstName: params.firstName || undefined,
              lastName: params.lastName || undefined,
              tags: params.tags || undefined,
              lists: params.lists || undefined,
              customAttributes: params.customAttributes || undefined,
              duplicateStrategy: params.duplicateStrategy || undefined,
              enrollInSequences: toBooleanFromInput(params.enrollInSequences),
            }
          case 'sequenzy_get_subscriber':
            return {
              ...base,
              email: params.email,
            }
          case 'sequenzy_trigger_event':
            return {
              ...base,
              event: params.event,
              email: params.email || undefined,
              externalId: params.externalId || undefined,
              eventId: params.eventId || undefined,
              properties: params.properties || undefined,
              firstName: params.firstName || undefined,
              lastName: params.lastName || undefined,
              occurredAt: params.occurredAt || undefined,
            }
          case 'sequenzy_add_tag':
          case 'sequenzy_remove_tag':
            return {
              ...base,
              email: params.email,
              tag: params.tag,
            }
          default:
            return params
        }
      },
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Sequenzy API-key credential ID' },
    to: { type: 'string', description: 'Recipient email address(es)' },
    slug: { type: 'string', description: 'Saved transactional email template slug' },
    subject: { type: 'string', description: 'Email subject line' },
    body: { type: 'string', description: 'Email HTML or plain text body' },
    preview: { type: 'string', description: 'Inbox preview text' },
    from: { type: 'string', description: 'Custom sender address on a verified domain' },
    replyTo: { type: 'string', description: 'Reply-to email address' },
    cc: { type: 'string', description: 'Carbon copy recipient email address(es)' },
    bcc: { type: 'string', description: 'Blind carbon copy recipient email address(es)' },
    variables: { type: 'json', description: 'Template merge variables object' },
    emailType: { type: 'string', description: 'Email type ("transactional" or "marketing")' },
    trackAs: { type: 'string', description: 'Code-managed transactional email tracking slug' },
    subscriberExternalId: { type: 'string', description: 'External ID for single-recipient sends' },
    idempotencyKey: { type: 'string', description: 'Idempotency key header for retry safety' },
    email: { type: 'string', description: 'Subscriber email address' },
    externalId: { type: 'string', description: 'Subscriber external user ID' },
    firstName: { type: 'string', description: 'Subscriber first name' },
    lastName: { type: 'string', description: 'Subscriber last name' },
    tags: { type: 'json', description: 'Tags to apply to the subscriber' },
    lists: { type: 'json', description: 'List IDs for the subscriber' },
    customAttributes: { type: 'json', description: 'Custom subscriber attributes object' },
    duplicateStrategy: {
      type: 'string',
      description: 'Existing subscriber handling ("skip", "merge", or "overwrite")',
    },
    enrollInSequences: {
      type: 'boolean',
      description: 'Whether to enroll the subscriber in matching sequences',
    },
    event: { type: 'string', description: 'Event name to trigger' },
    eventId: { type: 'string', description: 'Unique event ID for deduplication' },
    properties: { type: 'json', description: 'Custom event properties object' },
    occurredAt: { type: 'string', description: 'ISO 8601 timestamp when the event occurred' },
    tag: { type: 'string', description: 'Tag name to add or remove' },
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the Sequenzy API request succeeded' },
    emailSendId: {
      type: 'string',
      description: 'Durable Sequenzy email send ID',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    emailType: {
      type: 'string',
      description: 'Accepted email type ("transactional" or "marketing")',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    jobId: {
      type: 'string',
      description: 'Queue job ID (deprecated; prefer emailSendId)',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    to: {
      type: 'array',
      description: 'Recipient email addresses accepted for delivery',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    captured: {
      type: 'boolean',
      description: 'Whether the send was captured without live delivery',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    idempotentReplay: {
      type: 'boolean',
      description: 'Whether this response replayed a prior send for the same Idempotency-Key',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    transactional: {
      type: 'json',
      description:
        'Transactional template metadata ({id, slug, name}) when sent via slug or trackAs',
      condition: { field: 'operation', value: 'sequenzy_send_email' },
    },
    subscriber: {
      type: 'json',
      description:
        'Subscriber record (id, email, externalId, firstName, lastName, status, tags, lists, customAttributes, created, updated, skipped)',
      condition: {
        field: 'operation',
        value: [
          'sequenzy_create_subscriber',
          'sequenzy_get_subscriber',
          'sequenzy_trigger_event',
          'sequenzy_add_tag',
          'sequenzy_remove_tag',
        ],
      },
    },
    sequencesStarted: {
      type: 'array',
      description: 'Automation sequences started for the subscriber ([{id, name}])',
      condition: { field: 'operation', value: 'sequenzy_create_subscriber' },
    },
    event: {
      type: 'json',
      description: 'Triggered event metadata ({id, name, definitionCreated})',
      condition: { field: 'operation', value: 'sequenzy_trigger_event' },
    },
    duplicate: {
      type: 'boolean',
      description: 'Whether the event was deduplicated by eventId',
      condition: { field: 'operation', value: 'sequenzy_trigger_event' },
    },
    tag: {
      type: 'json',
      description: 'Tag mutation result ({name, created} for add; {name, removed} for remove)',
      condition: { field: 'operation', value: ['sequenzy_add_tag', 'sequenzy_remove_tag'] },
    },
    subscriberFound: {
      type: 'boolean',
      description: 'Whether a matching subscriber existed when removing the tag',
      condition: { field: 'operation', value: 'sequenzy_remove_tag' },
    },
  },
}

export const SequenzyBlockMeta = {
  tags: ['email-marketing', 'messaging', 'automation'],
  url: 'https://sequenzy.com',
  templates: [
    {
      icon: SequenzyIcon,
      title: 'Sequenzy SaaS signup onboarding',
      prompt:
        'Build a workflow that receives new user signup webhooks, creates the subscriber in Sequenzy with their name, plan custom attributes, and trial tag, and sends a personalized welcome email using a Sequenzy template slug.',
      modules: ['agent', 'workflows'],
      category: 'marketing',
      tags: ['onboarding', 'automation', 'email'],
      featured: true,
    },
    {
      icon: SequenzyIcon,
      title: 'Sequenzy Stripe upgrade lifecycle',
      prompt:
        'Create a workflow that listens for Stripe subscription upgrades, removes the trial tag and adds the paid tag on the subscriber in Sequenzy, and triggers a subscription.upgraded event with the new plan properties so upgrade sequences run automatically.',
      modules: ['workflows'],
      category: 'sales',
      tags: ['billing', 'lifecycle', 'automation'],
      alsoIntegrations: ['stripe'],
    },
    {
      icon: SequenzyIcon,
      title: 'Sequenzy transactional receipt sender',
      prompt:
        'Build a workflow that takes order confirmation details, renders an HTML receipt or passes merge variables to a Sequenzy transactional template with an idempotency key, and records the returned emailSendId in a Sim table for audit tracking.',
      modules: ['tables', 'workflows'],
      category: 'operations',
      tags: ['transactional', 'audit', 'automation'],
    },
    {
      icon: SequenzyIcon,
      title: 'Sequenzy churn risk re-engagement',
      prompt:
        'Create a scheduled workflow that reads inactive accounts from a Sim table, looks up each subscriber in Sequenzy to verify they are still active, tags them as at-risk, and triggers an inactivity.detected event to start a win-back sequence.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'marketing',
      tags: ['retention', 'lifecycle', 'automation'],
    },
    {
      icon: SequenzyIcon,
      title: 'Sequenzy lead enrichment sync',
      prompt:
        'Build a workflow that takes new leads from a form submission, enriches their company details with an agent, creates or merges the subscriber in Sequenzy with custom attributes and segment tags, and posts a summary to Slack.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['leads', 'crm', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: SequenzyIcon,
      title: 'Sequenzy support ticket follow-up',
      prompt:
        'Create a workflow that triggers when a support ticket is resolved, looks up the customer in Sequenzy by email, records a support.ticket_resolved event with the ticket topic, and sends a follow-up transactional email with a feedback link.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'feedback', 'communication'],
    },
    {
      icon: SequenzyIcon,
      title: 'Sequenzy event-driven product digest',
      prompt:
        'Build a scheduled workflow that compiles each user’s weekly activity from a Sim table, drafts a concise summary with an agent, and sends a direct-content transactional email through Sequenzy tracked under a weekly-digest trackAs slug.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['digest', 'reporting', 'email'],
    },
  ],
  skills: [
    {
      name: 'send-sequenzy-transactional-email',
      description:
        'Send a transactional email through Sequenzy using either a saved template slug or direct HTML content.',
      content:
        '# Send Sequenzy Transactional Email\n\nDeliver a reliable transactional email via Sequenzy.\n\n## Steps\n1. Choose whether to send a saved template (`slug` plus optional `variables`) or direct content (`subject` and `body`, optionally grouped with `trackAs`).\n2. Provide an `idempotencyKey` when the workflow may retry so duplicate emails are never sent.\n3. Run `sequenzy_send_email` and confirm `success` is true and an `emailSendId` was returned.\n\n## Output\nReturn the `emailSendId`, `emailType`, and accepted recipients (`to`).',
    },
    {
      name: 'onboard-sequenzy-subscriber',
      description:
        'Create or merge a subscriber in Sequenzy with custom attributes, tags, and list memberships.',
      content:
        '# Onboard Sequenzy Subscriber\n\nAdd a new user to Sequenzy with structured profile attributes for segmentation and sequences.\n\n## Steps\n1. Run `sequenzy_get_subscriber` if you need to inspect existing tags or status first.\n2. Run `sequenzy_create_subscriber` with the email address, optional name, `tags`, `lists`, and `customAttributes`.\n3. Use `duplicateStrategy: "merge"` when enriching existing contacts without overwriting prior attributes.\n\n## Output\nReturn the subscriber ID, current tags, and any `sequencesStarted`.',
    },
    {
      name: 'trigger-sequenzy-lifecycle-event',
      description:
        'Record a product lifecycle event in Sequenzy to start event-triggered email sequences.',
      content:
        '# Trigger Sequenzy Lifecycle Event\n\nEmit a product or billing event for a subscriber in Sequenzy.\n\n## Steps\n1. Identify the subscriber by `email` or `externalId`.\n2. Pass the `event` name, structured `properties`, and a stable `eventId` for idempotency.\n3. Run `sequenzy_trigger_event` and check whether `duplicate` is false.\n\n## Output\nReturn the event ID, subscriber ID, and whether the event was newly recorded or deduplicated.',
    },
    {
      name: 'manage-sequenzy-subscriber-tags',
      description:
        'Add or remove subscriber tags in Sequenzy to move contacts between lifecycle segments and tag-triggered sequences.',
      content:
        '# Manage Sequenzy Subscriber Tags\n\nTransition a subscriber between tag-based segments.\n\n## Steps\n1. Run `sequenzy_add_tag` with `email` and `tag` to apply a new lifecycle tag.\n2. Run `sequenzy_remove_tag` with `email` and the obsolete `tag` when a user changes state (for example, trial to paid).\n3. Confirm the updated `subscriber.tags` array.\n\n## Output\nReturn the subscriber ID, updated tags list, and whether the tag was created or removed.',
    },
  ],
} as const satisfies BlockMeta
