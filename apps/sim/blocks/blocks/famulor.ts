import { FamulorIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import {
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

const OPS = {
  listAssistants: 'famulor_list_assistants',
  getAssistant: 'famulor_get_assistant',
  listCalls: 'famulor_list_calls',
  getCall: 'famulor_get_call',
  createCall: 'famulor_create_call',
  listCampaigns: 'famulor_list_campaigns',
  getCampaign: 'famulor_get_campaign',
  listLeads: 'famulor_list_leads',
  listCampaignLeads: 'famulor_list_campaign_leads',
  createLead: 'famulor_create_lead',
  addCampaignLeads: 'famulor_add_campaign_leads',
  deleteLead: 'famulor_delete_lead',
  listPhoneNumbers: 'famulor_list_phone_numbers',
} as const

const PAGED_OPERATIONS: readonly string[] = [
  OPS.listAssistants,
  OPS.listCalls,
  OPS.listCampaigns,
  OPS.listLeads,
  OPS.listCampaignLeads,
  OPS.listPhoneNumbers,
]

const ops = (...operations: string[]) => ({ field: 'operation', value: operations })

const BOOLEAN_OPTIONS = [
  { label: 'Any', id: '' },
  { label: 'Yes', id: 'true' },
  { label: 'No', id: 'false' },
]

export const FamulorBlock: BlockConfig = {
  type: 'famulor',
  name: 'Famulor',
  description: 'Manage Famulor AI voice agents, calls, campaigns, and leads',
  longDescription:
    'Work with the Famulor Platform API: list and read voice assistants, start outbound calls, read call transcripts and summaries, list campaigns, manage Audience contacts and campaign leads, and list phone numbers. Start workflows when a call completes.',
  docsLink: 'https://docs.sim.ai/integrations/famulor',
  category: 'tools',
  integrationType: IntegrationType.Communication,
  authMode: AuthMode.ApiKey,
  bgColor: '#1FD5FA',
  icon: FamulorIcon,
  canvasPresentation: {
    defaultTitle: 'Famulor',
    sentences: {
      byOperation: {
        [OPS.listAssistants]: ['List assistants'],
        [OPS.getAssistant]: [{ text: 'Read assistant', field: 'assistantId', core: true }],
        [OPS.listCalls]: ['List calls', { text: 'for assistant', field: 'callAssistantId' }],
        [OPS.getCall]: [{ text: 'Read call', field: 'callId', core: true }],
        [OPS.createCall]: [
          { text: 'Call', field: 'toNumber', core: true },
          { text: 'with assistant', field: 'assistantId' },
        ],
        [OPS.listCampaigns]: ['List campaigns', { text: 'with status', field: 'campaignStatus' }],
        [OPS.getCampaign]: [{ text: 'Read campaign', field: 'campaignId', core: true }],
        [OPS.listLeads]: ['List leads', { text: 'matching', field: 'search' }],
        [OPS.listCampaignLeads]: [
          { text: 'List leads in campaign', field: 'campaignId', core: true },
        ],
        [OPS.createLead]: ['Create lead', { field: 'phone', core: true }],
        [OPS.addCampaignLeads]: [
          { text: 'Add leads to campaign', field: 'campaignId', core: true },
        ],
        [OPS.deleteLead]: [
          { text: 'Remove lead', field: 'leadId', core: true },
          { text: 'from campaign', field: 'campaignId' },
        ],
        [OPS.listPhoneNumbers]: ['List phone numbers'],
      },
    },
  },

  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Assistants', id: 'famulor_list_assistants' },
        { label: 'Get Assistant', id: 'famulor_get_assistant' },
        { label: 'List Calls', id: 'famulor_list_calls' },
        { label: 'Get Call', id: 'famulor_get_call' },
        { label: 'Start Outbound Call', id: 'famulor_create_call' },
        { label: 'List Campaigns', id: 'famulor_list_campaigns' },
        { label: 'Get Campaign', id: 'famulor_get_campaign' },
        { label: 'List Leads', id: 'famulor_list_leads' },
        { label: 'List Campaign Leads', id: 'famulor_list_campaign_leads' },
        { label: 'Create Lead', id: 'famulor_create_lead' },
        { label: 'Add Campaign Leads', id: 'famulor_add_campaign_leads' },
        { label: 'Remove Campaign Lead', id: 'famulor_delete_lead' },
        { label: 'List Phone Numbers', id: 'famulor_list_phone_numbers' },
      ],
      value: () => OPS.listAssistants,
    },
    {
      id: 'credential',
      title: 'Famulor Account',
      type: 'oauth-input',
      serviceId: 'famulor',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Famulor credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Famulor Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'assistantId',
      title: 'Assistant ID',
      type: 'short-input',
      placeholder: 'Assistant ID from List Assistants',
      condition: ops(OPS.getAssistant, OPS.createCall),
      required: true,
    },
    {
      id: 'callId',
      title: 'Call ID',
      type: 'short-input',
      placeholder: 'Call ID from List Calls or Start Outbound Call',
      condition: ops(OPS.getCall),
      required: true,
    },
    {
      id: 'toNumber',
      title: 'To Number',
      type: 'short-input',
      placeholder: '+493012345678',
      condition: ops(OPS.createCall),
      required: true,
    },
    {
      id: 'phoneNumberId',
      title: 'Caller ID (Phone Number ID)',
      type: 'short-input',
      placeholder: 'Defaults to the number assigned to the assistant',
      condition: ops(OPS.createCall),
      mode: 'advanced',
    },
    {
      id: 'lead',
      title: 'Lead',
      type: 'long-input',
      placeholder: '{"name": "Max Mustermann"}',
      description: 'Contact context for the call as a JSON object',
      condition: ops(OPS.createCall),
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object with contact context for a phone call. Return ONLY the JSON object.',
        generationType: 'json-object',
      },
    },
    {
      id: 'variables',
      title: 'Variables',
      type: 'long-input',
      placeholder: '{"customer_name": "Max"}',
      description: 'Per-call variable values as a JSON object',
      condition: ops(OPS.createCall),
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: 'Generate a JSON object of call variable values. Return ONLY the JSON object.',
        generationType: 'json-object',
      },
    },
    {
      id: 'waitForCapacity',
      title: 'Wait For Capacity',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      condition: ops(OPS.createCall),
      mode: 'advanced',
    },
    {
      id: 'callAssistantId',
      title: 'Assistant ID',
      type: 'short-input',
      placeholder: 'Only calls of this assistant',
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'callCampaignId',
      title: 'Campaign ID',
      type: 'short-input',
      placeholder: 'Only calls of this campaign',
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'callStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Queued', id: 'queued' },
        { label: 'Ringing', id: 'ringing' },
        { label: 'In Progress', id: 'in_progress' },
        { label: 'Completed', id: 'completed' },
        { label: 'Failed', id: 'failed' },
        { label: 'No Answer', id: 'no_answer' },
        { label: 'Busy', id: 'busy' },
      ],
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'direction',
      title: 'Direction',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Inbound', id: 'inbound' },
        { label: 'Outbound', id: 'outbound' },
        { label: 'Web', id: 'web' },
      ],
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'dropdown',
      options: [
        { label: 'Created At', id: 'created_at' },
        { label: 'Updated At', id: 'updated_at' },
      ],
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'from',
      title: 'From',
      type: 'short-input',
      placeholder: '2026-01-01T00:00:00Z',
      condition: ops(OPS.listCalls),
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'to',
      title: 'To',
      type: 'short-input',
      placeholder: '2026-01-31T23:59:59Z',
      condition: ops(OPS.listCalls),
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'sentiment',
      title: 'Sentiment',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Positive', id: 'positive' },
        { label: 'Neutral', id: 'neutral' },
        { label: 'Negative', id: 'negative' },
      ],
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'success',
      title: 'Success',
      type: 'dropdown',
      options: BOOLEAN_OPTIONS,
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'q',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Search transcript and summary',
      condition: ops(OPS.listCalls),
      mode: 'advanced',
    },
    {
      id: 'campaignStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Draft', id: 'draft' },
        { label: 'Running', id: 'running' },
        { label: 'Paused', id: 'paused' },
        { label: 'Completed', id: 'completed' },
        { label: 'Archived', id: 'archived' },
      ],
      condition: ops(OPS.listCampaigns),
      mode: 'advanced',
    },
    {
      id: 'campaignId',
      title: 'Campaign ID',
      type: 'short-input',
      placeholder: 'Campaign ID from List Campaigns',
      condition: ops(OPS.getCampaign, OPS.listCampaignLeads, OPS.addCampaignLeads, OPS.deleteLead),
      required: true,
    },
    {
      id: 'search',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Search contact name, phone, or email',
      condition: ops(OPS.listLeads),
    },
    {
      id: 'leadCampaignId',
      title: 'Campaign ID',
      type: 'short-input',
      placeholder: 'Campaign ID, or none for contacts without a campaign',
      condition: ops(OPS.listLeads),
      mode: 'advanced',
    },
    {
      id: 'dnc',
      title: 'Do Not Call',
      type: 'dropdown',
      options: BOOLEAN_OPTIONS,
      condition: ops(OPS.listLeads),
      mode: 'advanced',
    },
    {
      id: 'leadStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Pending', id: 'pending' },
        { label: 'Queued', id: 'queued' },
        { label: 'Calling', id: 'calling' },
        { label: 'Completed', id: 'completed' },
        { label: 'Failed', id: 'failed' },
        { label: 'No Answer', id: 'no_answer' },
        { label: 'Busy', id: 'busy' },
        { label: 'Do Not Call', id: 'do_not_call' },
      ],
      condition: ops(OPS.listCampaignLeads),
      mode: 'advanced',
    },
    {
      id: 'displayStatus',
      title: 'Display Status',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Created', id: 'created' },
        { label: 'Processing', id: 'processing' },
        { label: 'Rescheduled', id: 'rescheduled' },
        { label: 'Max Retries', id: 'max_retries' },
        { label: 'Completed', id: 'completed' },
        { label: 'DNC', id: 'dnc' },
      ],
      condition: ops(OPS.listCampaignLeads),
      mode: 'advanced',
    },
    {
      id: 'leadId',
      title: 'Lead ID',
      type: 'short-input',
      placeholder: 'Lead ID from List Campaign Leads',
      condition: ops(OPS.deleteLead),
      required: true,
    },
    {
      id: 'phone',
      title: 'Phone',
      type: 'short-input',
      placeholder: '+4915123456789',
      condition: ops(OPS.createLead, OPS.addCampaignLeads),
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'max@example.com',
      condition: ops(OPS.createLead, OPS.addCampaignLeads),
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Contact name',
      condition: ops(OPS.createLead, OPS.addCampaignLeads),
    },
    {
      id: 'tags',
      title: 'Tags',
      type: 'short-input',
      placeholder: 'vip, newsletter',
      condition: ops(OPS.createLead),
      mode: 'advanced',
    },
    {
      id: 'customFields',
      title: 'Custom Fields',
      type: 'long-input',
      placeholder: '{"company": "Beispiel GmbH"}',
      condition: ops(OPS.createLead, OPS.addCampaignLeads),
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: 'Generate a JSON object of custom contact fields. Return ONLY the JSON object.',
        generationType: 'json-object',
      },
    },
    {
      id: 'leads',
      title: 'Leads (bulk)',
      type: 'long-input',
      placeholder: '[{"phone": "+4915123456789", "name": "Max"}]',
      description: 'Several leads as a JSON array. Use instead of the single-lead fields',
      condition: ops(OPS.addCampaignLeads),
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of lead objects, each with a phone in E.164 format and optional name, email, and custom_fields. Return ONLY the JSON array.',
        generationType: 'json-object',
      },
    },
    {
      id: 'phoneAssistantId',
      title: 'Assistant ID',
      type: 'short-input',
      placeholder: 'Only numbers assigned to this assistant',
      condition: ops(OPS.listPhoneNumbers),
      mode: 'advanced',
    },
    {
      id: 'phoneStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Active', id: 'active' },
        { label: 'Pending', id: 'pending' },
        { label: 'Released', id: 'released' },
        { label: 'Suspended', id: 'suspended' },
      ],
      condition: ops(OPS.listPhoneNumbers),
      mode: 'advanced',
    },
    {
      id: 'country',
      title: 'Country',
      type: 'short-input',
      placeholder: 'DE',
      condition: ops(OPS.listPhoneNumbers),
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Defaults to 50 (1 to 200)',
      condition: ops(...PAGED_OPERATIONS),
      mode: 'advanced',
    },
    {
      id: 'offset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'Defaults to 0',
      condition: ops(...PAGED_OPERATIONS),
      mode: 'advanced',
    },
    ...getTrigger('famulor_call_completed').subBlocks,
  ],

  triggers: {
    enabled: true,
    available: ['famulor_call_completed'],
  },

  tools: {
    access: [
      'famulor_list_assistants',
      'famulor_get_assistant',
      'famulor_list_calls',
      'famulor_get_call',
      'famulor_create_call',
      'famulor_list_campaigns',
      'famulor_get_campaign',
      'famulor_list_leads',
      'famulor_list_campaign_leads',
      'famulor_create_lead',
      'famulor_add_campaign_leads',
      'famulor_delete_lead',
      'famulor_list_phone_numbers',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const paged = PAGED_OPERATIONS.includes(operation)
        const calls = operation === OPS.listCalls
        /**
         * Workflow runs read subBlock values. Agent tool calls pass the operation in `context` and
         * supply arguments under tool param names, so an alias subBlock falls back to the model's value.
         */
        const pick = (alias: string, param: string) => {
          const value = params[alias]
          const blank = value === undefined || value === null || value === ''
          return blank && context?.operation ? params[param] : value
        }
        return {
          ...params,
          assistantId: calls
            ? pick('callAssistantId', 'assistantId')
            : operation === OPS.listPhoneNumbers
              ? pick('phoneAssistantId', 'assistantId')
              : params.assistantId,
          campaignId: calls
            ? pick('callCampaignId', 'campaignId')
            : operation === OPS.listLeads
              ? pick('leadCampaignId', 'campaignId')
              : params.campaignId,
          status: calls
            ? pick('callStatus', 'status')
            : operation === OPS.listCampaigns
              ? pick('campaignStatus', 'status')
              : operation === OPS.listCampaignLeads
                ? pick('leadStatus', 'status')
                : operation === OPS.listPhoneNumbers
                  ? pick('phoneStatus', 'status')
                  : undefined,
          success: calls ? parseOptionalBooleanInput(params.success) : undefined,
          dnc: operation === OPS.listLeads ? parseOptionalBooleanInput(params.dnc) : undefined,
          waitForCapacity:
            operation === OPS.createCall
              ? parseOptionalBooleanInput(params.waitForCapacity)
              : undefined,
          limit: paged
            ? parseOptionalNumberInput(params.limit, 'Limit', { integer: true, min: 1, max: 200 })
            : undefined,
          offset: paged
            ? parseOptionalNumberInput(params.offset, 'Offset', { integer: true, min: 0 })
            : undefined,
        }
      },
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Famulor operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Famulor API key credential' },
    assistantId: { type: 'string', description: 'Assistant ID' },
    callId: { type: 'string', description: 'Call ID' },
    toNumber: { type: 'string', description: 'Destination phone number in E.164 format' },
    phoneNumberId: { type: 'string', description: 'Caller ID phone number ID' },
    lead: { type: 'json', description: 'Contact context for the call' },
    variables: { type: 'json', description: 'Per-call variable values' },
    waitForCapacity: { type: 'boolean', description: 'Wait for capacity instead of failing' },
    campaignId: { type: 'string', description: 'Campaign ID' },
    leadId: { type: 'string', description: 'Lead ID' },
    search: { type: 'string', description: 'Search text' },
    phone: { type: 'string', description: 'Lead phone number' },
    email: { type: 'string', description: 'Lead email' },
    name: { type: 'string', description: 'Lead name' },
    tags: { type: 'string', description: 'Lead tags' },
    customFields: { type: 'json', description: 'Custom contact fields' },
    leads: { type: 'json', description: 'Leads to add as a JSON array' },
    limit: { type: 'number', description: 'Results per page' },
    offset: { type: 'number', description: 'Results to skip' },
  },

  outputs: {
    assistants: { type: 'json', description: 'Assistants' },
    assistant: { type: 'json', description: 'Assistant' },
    calls: { type: 'json', description: 'Calls' },
    call: { type: 'json', description: 'Call' },
    queued: { type: 'boolean', description: 'Whether the call is waiting for capacity' },
    scheduledCallbackId: { type: 'string', description: 'Scheduled callback ID' },
    campaigns: { type: 'json', description: 'Campaigns' },
    campaign: { type: 'json', description: 'Campaign' },
    leads: { type: 'json', description: 'Leads' },
    lead: { type: 'json', description: 'Lead' },
    id: { type: 'string', description: 'Lead ID' },
    created: { type: 'json', description: 'Whether or how many leads were created' },
    campaignId: { type: 'string', description: 'Campaign ID' },
    removedFromCampaign: { type: 'boolean', description: 'Whether the lead was removed' },
    deleted: { type: 'boolean', description: 'Whether the contact was deleted' },
    dncFlagged: { type: 'number', description: 'Leads flagged as Do-Not-Call' },
    invalid: { type: 'number', description: 'Invalid lead rows' },
    phoneNumbers: { type: 'json', description: 'Phone numbers' },
    pagination: { type: 'json', description: 'Page position {limit, offset, total}' },
  },
}

const TEMPLATE_MODULES = ['agent', 'workflows'] as const

export const FamulorBlockMeta: BlockMeta = {
  tags: ['messaging', 'automation', 'webhooks'],
  url: 'https://famulor.io',
  templates: [
    {
      icon: FamulorIcon,
      title: 'Famulor outbound follow-up call',
      prompt:
        'Build a workflow that starts a Famulor outbound call to a new lead with the Famulor assistant, then reads the call transcript and summary with Get Call and posts the summary to Slack.',
      modules: TEMPLATE_MODULES,
      category: 'operations',
      tags: ['voice', 'sales'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: FamulorIcon,
      title: 'Famulor call summary to CRM',
      prompt:
        'Create a workflow triggered when a Famulor call completes that extracts the call summary and sentiment and updates the matching contact in HubSpot.',
      modules: TEMPLATE_MODULES,
      category: 'operations',
      tags: ['voice', 'automation'],
      alsoIntegrations: ['hubspot'],
    },
    {
      icon: FamulorIcon,
      title: 'Famulor campaign lead import',
      prompt:
        'Build a workflow that reads new contacts from a Google Sheet and adds them as leads to a Famulor campaign.',
      modules: TEMPLATE_MODULES,
      category: 'operations',
      tags: ['sales', 'automation'],
      alsoIntegrations: ['google_sheets'],
    },
    {
      icon: FamulorIcon,
      title: 'Famulor missed call report',
      prompt:
        'Create a scheduled workflow that lists Famulor calls with status no_answer or busy from the last day and emails a report.',
      modules: TEMPLATE_MODULES,
      category: 'operations',
      tags: ['voice', 'reporting'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: FamulorIcon,
      title: 'Famulor lead lookup agent',
      prompt:
        'Build an agent that searches Famulor leads by phone number or email and returns the contact details and campaign status.',
      modules: ['agent'] as const,
      category: 'operations',
      tags: ['voice', 'support'],
    },
    {
      icon: FamulorIcon,
      title: 'Famulor campaign progress digest',
      prompt:
        'Create a daily workflow that lists Famulor campaigns, reads each running campaign with its total leads, and posts a progress digest to Slack.',
      modules: TEMPLATE_MODULES,
      category: 'operations',
      tags: ['reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: FamulorIcon,
      title: 'Famulor assistant inventory',
      prompt:
        'Build a workflow that lists Famulor assistants and phone numbers and writes an inventory of assistants, their status, and assigned numbers to a table.',
      modules: TEMPLATE_MODULES,
      category: 'operations',
      tags: ['operations'],
    },
  ],
}
