import { toBooleanFromInput } from '@sim/utils/coerce'
import { KlaviyoIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation, parseOptionalNumberInput } from '@/blocks/utils'

const PROFILE_WRITE_OPERATIONS = [
  'klaviyo_create_profile',
  'klaviyo_update_profile',
  'klaviyo_create_or_update_profile',
]

const CONSENT_OPERATIONS = ['klaviyo_subscribe_profiles', 'klaviyo_unsubscribe_profiles']

const SUPPRESSION_OPERATIONS = ['klaviyo_suppress_profiles', 'klaviyo_unsuppress_profiles']

const MEMBER_PROFILE_OPERATIONS = ['klaviyo_get_list_profiles', 'klaviyo_get_segment_profiles']

const FILTERED_LIST_OPERATIONS = [
  'klaviyo_list_profiles',
  'klaviyo_list_lists',
  'klaviyo_list_segments',
  'klaviyo_list_events',
  'klaviyo_list_metrics',
  'klaviyo_list_campaigns',
  'klaviyo_list_flows',
  'klaviyo_list_templates',
  'klaviyo_list_catalog_items',
  ...MEMBER_PROFILE_OPERATIONS,
]

const SORTED_LIST_OPERATIONS = FILTERED_LIST_OPERATIONS.filter(
  (operation) => operation !== 'klaviyo_list_metrics'
)

const PAGE_SIZE_OPERATIONS = [...SORTED_LIST_OPERATIONS, 'klaviyo_query_metric_aggregates']

const TEMPLATE_WRITE_OPERATIONS = ['klaviyo_create_template', 'klaviyo_update_template']

const CATALOG_WRITE_OPERATIONS = ['klaviyo_create_catalog_item', 'klaviyo_update_catalog_item']

const FILTER_WAND = {
  enabled: true,
  placeholder: 'Describe which records to match, e.g. "created after March 1, 2024"',
  prompt:
    'Generate a Klaviyo API filter string in JSON:API filter syntax, such as equals(email,"jane@example.com"), greater-than(created,2024-03-01T00:00:00Z), contains(name,"Sale"), or any(id,["abc","def"]). Combine conditions with and(cond1,cond2). Quote strings with double quotes; leave dates, numbers, and booleans unquoted. Use only the fields the operation allows. Return ONLY the filter string.',
}

const timestampWand = (subject: string) => ({
  enabled: true,
  prompt: `Generate an ISO 8601 timestamp for ${subject}. Return ONLY the timestamp string.`,
  generationType: 'timestamp' as const,
})

const jsonObjectWand = (subject: string) => ({
  enabled: true,
  prompt: `Generate ${subject} as a JSON object. Return ONLY the JSON object.`,
  generationType: 'json-object' as const,
})

/** Klaviyo email and SMS marketing. */
export const KlaviyoBlock: BlockConfig = {
  type: 'klaviyo',
  name: 'Klaviyo',
  description: 'Manage Klaviyo profiles, consent, lists, events, campaigns, flows, and templates',
  longDescription:
    'Create, update, and look up Klaviyo profiles, subscribe or unsubscribe them from email and SMS marketing, and suppress or unsuppress email addresses. Manage lists and their members, read segments and who is in them, track events that trigger flows, and query metric totals over time. List, read, send, or cancel campaigns, turn flows on or off, work with email templates, and keep the product catalog in sync. Connects with a Klaviyo private API key.',
  docsLink: 'https://docs.sim.ai/integrations/klaviyo',
  category: 'tools',
  integrationType: IntegrationType.Marketing,
  bgColor: '#1D1E20',
  icon: KlaviyoIcon,
  authMode: AuthMode.OAuth,
  canvasPresentation: {
    defaultTitle: 'Klaviyo',
    sentences: {
      byOperation: {
        klaviyo_list_profiles: ['List profiles', { text: 'matching', field: 'filter' }],
        klaviyo_get_profile: [{ text: 'Read profile', field: 'profileId', core: true }],
        klaviyo_create_profile: ['Create a profile', { text: 'for', field: 'email' }],
        klaviyo_update_profile: [{ text: 'Update profile', field: 'profileId', core: true }],
        klaviyo_create_or_update_profile: [
          'Create or update a profile',
          { text: 'for', field: 'email' },
        ],
        klaviyo_subscribe_profiles: [
          'Subscribe profiles',
          { text: 'with email', field: 'email' },
          { text: 'to list', field: 'listId' },
        ],
        klaviyo_unsubscribe_profiles: [
          'Unsubscribe profiles',
          { text: 'with email', field: 'email' },
          { text: 'from list', field: 'listId' },
        ],
        klaviyo_suppress_profiles: [
          'Suppress profiles',
          { text: 'with emails', field: 'emails' },
          { text: 'in list', field: 'listId' },
        ],
        klaviyo_unsuppress_profiles: [
          'Unsuppress profiles',
          { text: 'with emails', field: 'emails' },
          { text: 'in list', field: 'listId' },
        ],
        klaviyo_get_profile_lists: [
          { text: 'List lists of profile', field: 'profileId', core: true },
        ],
        klaviyo_get_profile_segments: [
          { text: 'List segments of profile', field: 'profileId', core: true },
        ],
        klaviyo_list_lists: ['List lists', { text: 'matching', field: 'filter' }],
        klaviyo_get_list: [{ text: 'Read list', field: 'listId', core: true }],
        klaviyo_create_list: [{ text: 'Create list', field: 'name', core: true }],
        klaviyo_update_list: [
          { text: 'Update list', field: 'listId', core: true },
          { text: 'to', field: 'name' },
        ],
        klaviyo_delete_list: [{ text: 'Delete list', field: 'listId', core: true }],
        klaviyo_get_list_profiles: [{ text: 'List profiles in', field: 'listId', core: true }],
        klaviyo_add_profiles_to_list: [
          { text: 'Add', field: 'profileIds', core: true },
          { text: 'to', field: 'listId', core: true },
        ],
        klaviyo_remove_profiles_from_list: [
          { text: 'Remove', field: 'profileIds', core: true },
          { text: 'from', field: 'listId', core: true },
        ],
        klaviyo_list_segments: ['List segments', { text: 'matching', field: 'filter' }],
        klaviyo_get_segment: [{ text: 'Read segment', field: 'segmentId', core: true }],
        klaviyo_get_segment_profiles: [
          { text: 'List profiles in', field: 'segmentId', core: true },
        ],
        klaviyo_create_event: [
          { text: 'Track', field: 'metricName', core: true },
          { text: 'for', field: 'email' },
        ],
        klaviyo_list_events: ['List events', { text: 'matching', field: 'filter' }],
        klaviyo_get_event: [{ text: 'Read event', field: 'eventId', core: true }],
        klaviyo_list_metrics: ['List metrics', { text: 'matching', field: 'filter' }],
        klaviyo_get_metric: [{ text: 'Read metric', field: 'metricId', core: true }],
        klaviyo_query_metric_aggregates: [
          { text: 'Aggregate', field: 'metricId', core: true },
          { text: 'from', field: 'startDate', core: true },
          { text: 'to', field: 'endDate', core: true },
        ],
        klaviyo_list_campaigns: ['List campaigns', { text: 'matching', field: 'filter' }],
        klaviyo_get_campaign: [{ text: 'Read campaign', field: 'campaignId', core: true }],
        klaviyo_send_campaign: [{ text: 'Send campaign', field: 'campaignId', core: true }],
        klaviyo_get_campaign_send_job: [
          { text: 'Check send of campaign', field: 'campaignId', core: true },
        ],
        klaviyo_cancel_campaign_send: [
          { text: 'Stop sending campaign', field: 'campaignId', core: true },
          { text: 'with', field: 'action' },
        ],
        klaviyo_list_flows: ['List flows', { text: 'matching', field: 'filter' }],
        klaviyo_get_flow: [{ text: 'Read flow', field: 'flowId', core: true }],
        klaviyo_update_flow_status: [
          { text: 'Set flow', field: 'flowId', core: true },
          { text: 'to', field: 'status', core: true },
        ],
        klaviyo_list_templates: ['List templates', { text: 'matching', field: 'filter' }],
        klaviyo_get_template: [{ text: 'Read template', field: 'templateId', core: true }],
        klaviyo_create_template: [{ text: 'Create template', field: 'name', core: true }],
        klaviyo_update_template: [{ text: 'Update template', field: 'templateId', core: true }],
        klaviyo_delete_template: [{ text: 'Delete template', field: 'templateId', core: true }],
        klaviyo_render_template: [{ text: 'Render template', field: 'templateId', core: true }],
        klaviyo_clone_template: [
          { text: 'Copy template', field: 'templateId', core: true },
          { text: 'as', field: 'name' },
        ],
        klaviyo_list_catalog_items: ['List catalog items', { text: 'matching', field: 'filter' }],
        klaviyo_get_catalog_item: [
          { text: 'Read catalog item', field: 'catalogItemId', core: true },
        ],
        klaviyo_create_catalog_item: [{ text: 'Add catalog item', field: 'itemTitle', core: true }],
        klaviyo_update_catalog_item: [
          { text: 'Update catalog item', field: 'catalogItemId', core: true },
        ],
        klaviyo_delete_catalog_item: [
          { text: 'Delete catalog item', field: 'catalogItemId', core: true },
        ],
        klaviyo_get_account: ['Read account details'],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Profiles', id: 'klaviyo_list_profiles' },
        { label: 'Get Profile', id: 'klaviyo_get_profile' },
        { label: 'Create Profile', id: 'klaviyo_create_profile' },
        { label: 'Update Profile', id: 'klaviyo_update_profile' },
        { label: 'Create or Update Profile', id: 'klaviyo_create_or_update_profile' },
        { label: 'Subscribe Profiles', id: 'klaviyo_subscribe_profiles' },
        { label: 'Unsubscribe Profiles', id: 'klaviyo_unsubscribe_profiles' },
        { label: 'Suppress Profiles', id: 'klaviyo_suppress_profiles' },
        { label: 'Unsuppress Profiles', id: 'klaviyo_unsuppress_profiles' },
        { label: 'Get Profile Lists', id: 'klaviyo_get_profile_lists' },
        { label: 'Get Profile Segments', id: 'klaviyo_get_profile_segments' },
        { label: 'List Lists', id: 'klaviyo_list_lists' },
        { label: 'Get List', id: 'klaviyo_get_list' },
        { label: 'Create List', id: 'klaviyo_create_list' },
        { label: 'Update List', id: 'klaviyo_update_list' },
        { label: 'Delete List', id: 'klaviyo_delete_list' },
        { label: 'Get List Profiles', id: 'klaviyo_get_list_profiles' },
        { label: 'Add Profiles to List', id: 'klaviyo_add_profiles_to_list' },
        { label: 'Remove Profiles from List', id: 'klaviyo_remove_profiles_from_list' },
        { label: 'List Segments', id: 'klaviyo_list_segments' },
        { label: 'Get Segment', id: 'klaviyo_get_segment' },
        { label: 'Get Segment Profiles', id: 'klaviyo_get_segment_profiles' },
        { label: 'Create Event', id: 'klaviyo_create_event' },
        { label: 'List Events', id: 'klaviyo_list_events' },
        { label: 'Get Event', id: 'klaviyo_get_event' },
        { label: 'List Metrics', id: 'klaviyo_list_metrics' },
        { label: 'Get Metric', id: 'klaviyo_get_metric' },
        { label: 'Query Metric Aggregates', id: 'klaviyo_query_metric_aggregates' },
        { label: 'List Campaigns', id: 'klaviyo_list_campaigns' },
        { label: 'Get Campaign', id: 'klaviyo_get_campaign' },
        { label: 'Send Campaign', id: 'klaviyo_send_campaign' },
        { label: 'Get Campaign Send Job', id: 'klaviyo_get_campaign_send_job' },
        { label: 'Cancel Campaign Send', id: 'klaviyo_cancel_campaign_send' },
        { label: 'List Flows', id: 'klaviyo_list_flows' },
        { label: 'Get Flow', id: 'klaviyo_get_flow' },
        { label: 'Update Flow Status', id: 'klaviyo_update_flow_status' },
        { label: 'List Templates', id: 'klaviyo_list_templates' },
        { label: 'Get Template', id: 'klaviyo_get_template' },
        { label: 'Create Template', id: 'klaviyo_create_template' },
        { label: 'Update Template', id: 'klaviyo_update_template' },
        { label: 'Delete Template', id: 'klaviyo_delete_template' },
        { label: 'Render Template', id: 'klaviyo_render_template' },
        { label: 'Clone Template', id: 'klaviyo_clone_template' },
        { label: 'List Catalog Items', id: 'klaviyo_list_catalog_items' },
        { label: 'Get Catalog Item', id: 'klaviyo_get_catalog_item' },
        { label: 'Create Catalog Item', id: 'klaviyo_create_catalog_item' },
        { label: 'Update Catalog Item', id: 'klaviyo_update_catalog_item' },
        { label: 'Delete Catalog Item', id: 'klaviyo_delete_catalog_item' },
        { label: 'Get Account', id: 'klaviyo_get_account' },
      ],
      value: () => 'klaviyo_list_profiles',
    },
    {
      id: 'credential',
      title: 'Klaviyo Account',
      type: 'oauth-input',
      serviceId: 'klaviyo',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Klaviyo credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Klaviyo Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'profileId',
      title: 'Profile ID',
      type: 'short-input',
      placeholder: 'e.g. 01GDDKASAP8TKDDA2GRZDSVP4H',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_get_profile',
          'klaviyo_update_profile',
          'klaviyo_create_or_update_profile',
          'klaviyo_get_profile_lists',
          'klaviyo_get_profile_segments',
          'klaviyo_create_event',
          ...CONSENT_OPERATIONS,
        ],
      },
      required: {
        field: 'operation',
        value: [
          'klaviyo_get_profile',
          'klaviyo_update_profile',
          'klaviyo_get_profile_lists',
          'klaviyo_get_profile_segments',
        ],
      },
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'sarah.mason@example.com',
      condition: {
        field: 'operation',
        value: [...PROFILE_WRITE_OPERATIONS, ...CONSENT_OPERATIONS, 'klaviyo_create_event'],
      },
    },
    {
      id: 'phoneNumber',
      title: 'Phone Number',
      type: 'short-input',
      placeholder: '+15005550006',
      condition: {
        field: 'operation',
        value: [...PROFILE_WRITE_OPERATIONS, ...CONSENT_OPERATIONS, 'klaviyo_create_event'],
      },
    },
    {
      id: 'externalId',
      title: 'External ID',
      type: 'short-input',
      placeholder: 'Your ID for this person in another system',
      condition: {
        field: 'operation',
        value: [...PROFILE_WRITE_OPERATIONS, 'klaviyo_create_event'],
      },
      mode: 'advanced',
    },
    {
      id: 'firstName',
      title: 'First Name',
      type: 'short-input',
      placeholder: 'Sarah',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
    },
    {
      id: 'lastName',
      title: 'Last Name',
      type: 'short-input',
      placeholder: 'Mason',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
    },
    {
      id: 'organization',
      title: 'Organization',
      type: 'short-input',
      placeholder: 'Company name',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'title',
      title: 'Job Title',
      type: 'short-input',
      placeholder: 'Regional Manager',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'locale',
      title: 'Locale',
      type: 'short-input',
      placeholder: 'en-US',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'image',
      title: 'Image URL',
      type: 'short-input',
      placeholder: 'https://example.com/photo.jpg',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'location',
      title: 'Location',
      type: 'code',
      language: 'json',
      placeholder: '{"city": "Boston", "region": "MA", "country": "United States", "zip": "02110"}',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: jsonObjectWand(
        'a Klaviyo profile location with any of address1, address2, city, region, country, zip, timezone (IANA), ip, latitude, longitude'
      ),
    },
    {
      id: 'properties',
      title: 'Custom Properties',
      type: 'code',
      language: 'json',
      placeholder: '{"plan": "pro", "favorite_color": "blue"}',
      condition: { field: 'operation', value: PROFILE_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: jsonObjectWand('custom Klaviyo profile properties as key/value pairs'),
    },
    {
      id: 'profiles',
      title: 'Profiles',
      type: 'code',
      language: 'json',
      placeholder: '[{"email": "a@example.com"}, {"phoneNumber": "+15005550006"}]',
      condition: { field: 'operation', value: CONSENT_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of profiles, each an object with email, phoneNumber (E.164), and/or id. Return ONLY the JSON array.',
        generationType: 'json-array',
      },
    },
    {
      id: 'channels',
      title: 'Channels',
      type: 'dropdown',
      multiSelect: true,
      options: [
        { label: 'Email marketing', id: 'email_marketing' },
        { label: 'SMS marketing', id: 'sms_marketing' },
        { label: 'Transactional SMS', id: 'sms_transactional' },
      ],
      condition: { field: 'operation', value: CONSENT_OPERATIONS },
    },
    {
      id: 'listId',
      title: 'List ID',
      type: 'short-input',
      placeholder: 'e.g. Y6nRLr',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_get_list',
          'klaviyo_update_list',
          'klaviyo_delete_list',
          'klaviyo_get_list_profiles',
          'klaviyo_add_profiles_to_list',
          'klaviyo_remove_profiles_from_list',
          ...CONSENT_OPERATIONS,
          ...SUPPRESSION_OPERATIONS,
        ],
      },
      required: {
        field: 'operation',
        value: [
          'klaviyo_get_list',
          'klaviyo_update_list',
          'klaviyo_delete_list',
          'klaviyo_get_list_profiles',
          'klaviyo_add_profiles_to_list',
          'klaviyo_remove_profiles_from_list',
        ],
      },
    },
    {
      id: 'customSource',
      title: 'Consent Source',
      type: 'short-input',
      placeholder: 'e.g. Checkout signup form',
      condition: { field: 'operation', value: 'klaviyo_subscribe_profiles' },
      mode: 'advanced',
    },
    {
      id: 'historicalImport',
      title: 'Historical import (consent collected earlier)',
      type: 'switch',
      condition: { field: 'operation', value: 'klaviyo_subscribe_profiles' },
      mode: 'advanced',
    },
    {
      id: 'consentedAt',
      title: 'Consented At',
      type: 'short-input',
      placeholder: '2024-01-15T09:30:00Z',
      condition: { field: 'operation', value: 'klaviyo_subscribe_profiles' },
      mode: 'advanced',
      wandConfig: timestampWand('when the consent was collected'),
    },
    {
      id: 'emails',
      title: 'Email Addresses',
      type: 'long-input',
      placeholder: 'Comma-separated, up to 100',
      condition: { field: 'operation', value: SUPPRESSION_OPERATIONS },
      wandConfig: {
        enabled: true,
        placeholder: 'Paste text containing the email addresses',
        prompt:
          'Extract the email addresses from the input. Return ONLY a comma-separated list of email addresses, with duplicates removed.',
      },
    },
    {
      id: 'segmentId',
      title: 'Segment ID',
      type: 'short-input',
      placeholder: 'Enter the segment ID',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_segment', 'klaviyo_get_segment_profiles', ...SUPPRESSION_OPERATIONS],
      },
      required: {
        field: 'operation',
        value: ['klaviyo_get_segment', 'klaviyo_get_segment_profiles'],
      },
    },
    {
      id: 'profileIds',
      title: 'Profile IDs',
      type: 'long-input',
      placeholder: 'Comma-separated profile IDs, up to 1,000',
      condition: {
        field: 'operation',
        value: ['klaviyo_add_profiles_to_list', 'klaviyo_remove_profiles_from_list'],
      },
      required: true,
      wandConfig: {
        enabled: true,
        prompt:
          'Extract the Klaviyo profile IDs from the input. Return ONLY a JSON array of ID strings, with duplicates removed.',
        generationType: 'json-array',
      },
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'e.g. Newsletter',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_create_list',
          'klaviyo_update_list',
          ...TEMPLATE_WRITE_OPERATIONS,
          'klaviyo_clone_template',
        ],
      },
      required: { field: 'operation', value: ['klaviyo_create_list', 'klaviyo_create_template'] },
    },
    {
      id: 'optInProcess',
      title: 'Opt-in Process',
      type: 'dropdown',
      options: [
        { label: 'Account default', id: '' },
        { label: 'Single opt-in', id: 'single_opt_in' },
        { label: 'Double opt-in', id: 'double_opt_in' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ['klaviyo_create_list', 'klaviyo_update_list'] },
      mode: 'advanced',
    },
    {
      id: 'metricName',
      title: 'Metric Name',
      type: 'short-input',
      placeholder: 'e.g. Placed Order',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
      required: true,
    },
    {
      id: 'eventProperties',
      title: 'Event Properties',
      type: 'code',
      language: 'json',
      placeholder: '{"OrderId": "1234", "Items": ["Winnie the Pooh"]}',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
      required: true,
      wandConfig: jsonObjectWand('Klaviyo event properties as key/value pairs'),
    },
    {
      id: 'value',
      title: 'Value',
      type: 'short-input',
      placeholder: 'e.g. 29.99',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
    },
    {
      id: 'valueCurrency',
      title: 'Currency',
      type: 'short-input',
      placeholder: 'e.g. USD',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
      mode: 'advanced',
    },
    {
      id: 'time',
      title: 'Event Time',
      type: 'short-input',
      placeholder: 'Defaults to when Klaviyo receives it',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
      mode: 'advanced',
      wandConfig: timestampWand('when the event happened'),
    },
    {
      id: 'uniqueId',
      title: 'Unique ID',
      type: 'short-input',
      placeholder: 'e.g. the order ID, to record the event only once',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
      mode: 'advanced',
    },
    {
      id: 'profileProperties',
      title: 'Profile Properties',
      type: 'code',
      language: 'json',
      placeholder: '{"loyalty_tier": "gold"}',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
      mode: 'advanced',
      wandConfig: jsonObjectWand('custom Klaviyo profile properties as key/value pairs'),
    },
    {
      id: 'backfill',
      title: 'Backfill (do not trigger flows)',
      type: 'switch',
      condition: { field: 'operation', value: 'klaviyo_create_event' },
      mode: 'advanced',
    },
    {
      id: 'eventId',
      title: 'Event ID',
      type: 'short-input',
      placeholder: 'Enter the event ID',
      condition: { field: 'operation', value: 'klaviyo_get_event' },
      required: true,
    },
    {
      id: 'metricId',
      title: 'Metric ID',
      type: 'short-input',
      placeholder: 'e.g. UMTLbD',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_metric', 'klaviyo_query_metric_aggregates'],
      },
      required: true,
    },
    {
      id: 'measurements',
      title: 'Measurements',
      type: 'dropdown',
      multiSelect: true,
      options: [
        { label: 'Count', id: 'count' },
        { label: 'Sum of value', id: 'sum_value' },
        { label: 'Unique profiles', id: 'unique' },
      ],
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
      required: true,
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: '2024-01-01T00:00:00',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
      required: true,
      wandConfig: timestampWand('the start of the requested time range'),
    },
    {
      id: 'endDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: '2024-02-01T00:00:00 (exclusive)',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
      required: true,
      wandConfig: timestampWand('the end of the requested time range'),
    },
    {
      id: 'interval',
      title: 'Interval',
      type: 'dropdown',
      options: [
        { label: 'Day', id: 'day' },
        { label: 'Hour', id: 'hour' },
        { label: 'Week', id: 'week' },
        { label: 'Month', id: 'month' },
      ],
      value: () => 'day',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
    },
    {
      id: 'by',
      title: 'Group By',
      type: 'short-input',
      placeholder: 'e.g. $message, $flow, Campaign Name',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        placeholder: 'Describe how to break down the results, e.g. "by campaign"',
        prompt:
          'Choose Klaviyo metric aggregate dimensions for the request, from: $attributed_channel, $attributed_flow, $attributed_message, $attributed_variation, $campaign_channel, $flow, $flow_channel, $message, $message_send_cohort, $usage_amount, $value_currency, $variation, $variation_send_cohort, Bot Click, Bounce Type, Campaign Name, Client Canonical, Client Name, Client Type, Email Domain, Failure Source, Failure Type, From Number, From Phone Region, Inbox Provider, List, Message Format, Message Name, Message Type, Method, Segment Count, Subject, To Number, To Phone Region, URL, form_id. Return ONLY a comma-separated list of dimension names.',
      },
    },
    {
      id: 'additionalFilters',
      title: 'Additional Filters',
      type: 'code',
      language: 'json',
      placeholder: '["equals($message,\\"01GMRWDSA0ARTAKE1SFX8JGXAY\\")"]',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        placeholder: 'Describe extra conditions, e.g. "only one campaign message"',
        prompt:
          'Generate Klaviyo metric aggregate filter conditions in JSON:API syntax, such as equals($message,"01GMRWDSA0ARTAKE1SFX8JGXAY"). Do not include the datetime range. Return ONLY a JSON array of condition strings.',
        generationType: 'json-array',
      },
    },
    {
      id: 'timezone',
      title: 'Time Zone',
      type: 'short-input',
      placeholder: 'Defaults to UTC, e.g. America/New_York',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: 'Return ONLY the IANA time zone name for the described location.',
        generationType: 'timezone',
      },
    },
    {
      id: 'campaignId',
      title: 'Campaign ID',
      type: 'short-input',
      placeholder: 'Enter the campaign ID',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_get_campaign',
          'klaviyo_send_campaign',
          'klaviyo_get_campaign_send_job',
          'klaviyo_cancel_campaign_send',
        ],
      },
      required: true,
    },
    {
      id: 'action',
      title: 'Action',
      type: 'dropdown',
      options: [
        { label: 'Cancel permanently', id: 'cancel' },
        { label: 'Revert to draft', id: 'revert' },
      ],
      value: () => 'revert',
      condition: { field: 'operation', value: 'klaviyo_cancel_campaign_send' },
      required: true,
    },
    {
      id: 'flowId',
      title: 'Flow ID',
      type: 'short-input',
      placeholder: 'e.g. XVTP5Q',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_flow', 'klaviyo_update_flow_status'],
      },
      required: true,
    },
    {
      id: 'status',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'Draft', id: 'draft' },
        { label: 'Manual', id: 'manual' },
        { label: 'Live', id: 'live' },
      ],
      value: () => 'draft',
      condition: { field: 'operation', value: 'klaviyo_update_flow_status' },
      required: true,
    },
    {
      id: 'templateId',
      title: 'Template ID',
      type: 'short-input',
      placeholder: 'Enter the template ID',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_get_template',
          'klaviyo_update_template',
          'klaviyo_delete_template',
          'klaviyo_render_template',
          'klaviyo_clone_template',
        ],
      },
      required: true,
    },
    {
      id: 'includeDefinition',
      title: 'Include definition',
      type: 'switch',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_flow', 'klaviyo_get_template', 'klaviyo_list_templates'],
      },
      mode: 'advanced',
    },
    {
      id: 'editorType',
      title: 'Editor Type',
      type: 'dropdown',
      options: [
        { label: 'Code (HTML)', id: 'CODE' },
        { label: 'Hybrid (HTML with drag-and-drop)', id: 'USER_DRAGGABLE' },
        { label: 'Drag-and-drop definition', id: 'SYSTEM_DRAGGABLE' },
      ],
      value: () => 'CODE',
      condition: { field: 'operation', value: 'klaviyo_create_template' },
      required: true,
    },
    {
      id: 'html',
      title: 'HTML',
      type: 'code',
      placeholder: '<html><body>Hello {{ first_name|default:"there" }}</body></html>',
      condition: { field: 'operation', value: TEMPLATE_WRITE_OPERATIONS },
    },
    {
      id: 'text',
      title: 'Plain Text',
      type: 'long-input',
      placeholder: 'Plain-text version of the email',
      condition: { field: 'operation', value: TEMPLATE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'amp',
      title: 'AMP',
      type: 'code',
      placeholder: 'AMP version of the email (requires AMP Email)',
      condition: { field: 'operation', value: TEMPLATE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'definition',
      title: 'Definition',
      type: 'code',
      language: 'json',
      placeholder: 'Drag-and-drop definition JSON (SYSTEM_DRAGGABLE only)',
      condition: { field: 'operation', value: TEMPLATE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'context',
      title: 'Template Variables',
      type: 'code',
      language: 'json',
      placeholder: '{"first_name": "Jane", "last_name": "Smith"}',
      condition: { field: 'operation', value: 'klaviyo_render_template' },
      wandConfig: jsonObjectWand('sample values for Klaviyo email template variables'),
    },
    {
      id: 'catalogItemId',
      title: 'Catalog Item ID',
      type: 'short-input',
      placeholder: '$custom:::$default:::SKU-123',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_get_catalog_item',
          'klaviyo_update_catalog_item',
          'klaviyo_delete_catalog_item',
        ],
      },
      required: true,
    },
    {
      id: 'itemExternalId',
      title: 'Product ID',
      type: 'short-input',
      placeholder: 'Your product ID, e.g. SKU-123',
      condition: { field: 'operation', value: 'klaviyo_create_catalog_item' },
      required: true,
    },
    {
      id: 'itemTitle',
      title: 'Product Title',
      type: 'short-input',
      placeholder: 'e.g. Ocean Blue Shirt',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      required: { field: 'operation', value: 'klaviyo_create_catalog_item' },
    },
    {
      id: 'description',
      title: 'Product Description',
      type: 'long-input',
      placeholder: 'Describe the product',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      required: { field: 'operation', value: 'klaviyo_create_catalog_item' },
    },
    {
      id: 'url',
      title: 'Product URL',
      type: 'short-input',
      placeholder: 'https://example.com/products/ocean-blue-shirt',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      required: { field: 'operation', value: 'klaviyo_create_catalog_item' },
    },
    {
      id: 'price',
      title: 'Price',
      type: 'short-input',
      placeholder: 'e.g. 42',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
    },
    {
      id: 'imageFullUrl',
      title: 'Image URL',
      type: 'short-input',
      placeholder: 'https://example.com/images/shirt.jpg',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'imageThumbnailUrl',
      title: 'Thumbnail URL',
      type: 'short-input',
      placeholder: 'https://example.com/images/shirt-thumb.jpg',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'images',
      title: 'More Image URLs',
      type: 'long-input',
      placeholder: 'Comma-separated image URLs',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        placeholder: 'Paste text containing the image URLs',
        prompt:
          'Extract the image URLs from the input. Return ONLY a comma-separated list of URLs.',
      },
    },
    {
      id: 'customMetadata',
      title: 'Custom Metadata',
      type: 'code',
      language: 'json',
      placeholder: '{"Top Pick": true}',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: jsonObjectWand('flat custom metadata for a Klaviyo catalog item'),
    },
    {
      id: 'published',
      title: 'Published',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'categoryIds',
      title: 'Category IDs',
      type: 'short-input',
      placeholder: 'Comma-separated, e.g. $custom:::$default:::APPAREL',
      condition: { field: 'operation', value: CATALOG_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        placeholder: 'Paste text containing the category IDs',
        prompt:
          'Extract the Klaviyo catalog category IDs (format $custom:::$default:::<external id>) from the input. Return ONLY a comma-separated list of IDs.',
      },
    },
    {
      id: 'includeProfileCount',
      title: 'Include profile count',
      type: 'switch',
      condition: { field: 'operation', value: ['klaviyo_get_list', 'klaviyo_get_segment'] },
      mode: 'advanced',
    },
    {
      id: 'additionalFields',
      title: 'Additional Profile Data',
      type: 'dropdown',
      multiSelect: true,
      options: [
        { label: 'Consent (subscriptions)', id: 'subscriptions' },
        { label: 'Predictive analytics', id: 'predictive_analytics' },
        { label: 'Hashed email', id: 'hashed_email' },
        { label: 'Hashed phone number', id: 'hashed_phone_number' },
      ],
      condition: {
        field: 'operation',
        value: ['klaviyo_list_profiles', 'klaviyo_get_profile', ...MEMBER_PROFILE_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'filter',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'e.g. equals(email,"sarah.mason@example.com")',
      condition: { field: 'operation', value: FILTERED_LIST_OPERATIONS },
      mode: 'advanced',
      wandConfig: FILTER_WAND,
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'short-input',
      placeholder: 'Field to sort by; prefix with - for descending',
      condition: {
        field: 'operation',
        value: [...SORTED_LIST_OPERATIONS, 'klaviyo_query_metric_aggregates'],
      },
      mode: 'advanced',
    },
    {
      id: 'pageSize',
      title: 'Page Size',
      type: 'short-input',
      placeholder: "Defaults to Klaviyo's page size for the operation",
      condition: { field: 'operation', value: PAGE_SIZE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'pageCursor',
      title: 'Page Cursor',
      type: 'short-input',
      placeholder: 'nextCursor from the previous page',
      condition: { field: 'operation', value: FILTERED_LIST_OPERATIONS },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'klaviyo_list_profiles',
      'klaviyo_get_profile',
      'klaviyo_create_profile',
      'klaviyo_update_profile',
      'klaviyo_create_or_update_profile',
      'klaviyo_subscribe_profiles',
      'klaviyo_unsubscribe_profiles',
      'klaviyo_suppress_profiles',
      'klaviyo_unsuppress_profiles',
      'klaviyo_get_profile_lists',
      'klaviyo_get_profile_segments',
      'klaviyo_list_lists',
      'klaviyo_get_list',
      'klaviyo_create_list',
      'klaviyo_update_list',
      'klaviyo_delete_list',
      'klaviyo_get_list_profiles',
      'klaviyo_add_profiles_to_list',
      'klaviyo_remove_profiles_from_list',
      'klaviyo_list_segments',
      'klaviyo_get_segment',
      'klaviyo_get_segment_profiles',
      'klaviyo_create_event',
      'klaviyo_list_events',
      'klaviyo_get_event',
      'klaviyo_list_metrics',
      'klaviyo_get_metric',
      'klaviyo_query_metric_aggregates',
      'klaviyo_list_campaigns',
      'klaviyo_get_campaign',
      'klaviyo_send_campaign',
      'klaviyo_get_campaign_send_job',
      'klaviyo_cancel_campaign_send',
      'klaviyo_list_flows',
      'klaviyo_get_flow',
      'klaviyo_update_flow_status',
      'klaviyo_list_templates',
      'klaviyo_get_template',
      'klaviyo_create_template',
      'klaviyo_update_template',
      'klaviyo_delete_template',
      'klaviyo_render_template',
      'klaviyo_clone_template',
      'klaviyo_list_catalog_items',
      'klaviyo_get_catalog_item',
      'klaviyo_create_catalog_item',
      'klaviyo_update_catalog_item',
      'klaviyo_delete_catalog_item',
      'klaviyo_get_account',
    ],
    config: {
      tool: (params) => params.operation,
      /**
       * Workflow runs read subBlock values; agent tool calls pass the operation in `context` and
       * supply arguments under tool param names, so a param whose subBlock has a different id
       * falls back to the model's value.
       */
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        return {
          pageSize: PAGE_SIZE_OPERATIONS.includes(operation)
            ? parseOptionalNumberInput(params.pageSize, 'Page size')
            : undefined,
          value: parseOptionalNumberInput(params.value, 'Value'),
          price: parseOptionalNumberInput(params.price, 'Price'),
          published: toBooleanFromInput(params.published),
          ...(operation === 'klaviyo_create_event' && {
            properties: blockFieldOrToolArg(context, params.eventProperties, params.properties),
          }),
          ...(operation === 'klaviyo_create_catalog_item' && {
            externalId: blockFieldOrToolArg(context, params.itemExternalId, params.externalId),
          }),
          ...(CATALOG_WRITE_OPERATIONS.includes(operation) && {
            title: blockFieldOrToolArg(context, params.itemTitle, params.title),
          }),
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Klaviyo private API key credential' },
    profileId: { type: 'string', description: 'Klaviyo profile ID' },
    email: { type: 'string', description: 'Email address' },
    phoneNumber: { type: 'string', description: 'Phone number in E.164 format' },
    externalId: { type: 'string', description: 'ID in an external system' },
    firstName: { type: 'string', description: 'First name' },
    lastName: { type: 'string', description: 'Last name' },
    organization: { type: 'string', description: 'Company or organization' },
    title: { type: 'string', description: 'Job title' },
    locale: { type: 'string', description: 'Locale (IETF BCP 47)' },
    image: { type: 'string', description: 'Profile image URL' },
    location: { type: 'json', description: 'Profile location' },
    properties: { type: 'json', description: 'Custom profile properties' },
    profiles: { type: 'json', description: 'Profiles to subscribe or unsubscribe' },
    channels: { type: 'array', description: 'Consent channels to change' },
    listId: { type: 'string', description: 'Klaviyo list ID' },
    customSource: { type: 'string', description: 'Source stored on consent records' },
    historicalImport: { type: 'boolean', description: 'Import consent collected earlier' },
    consentedAt: { type: 'string', description: 'When consent was collected' },
    emails: { type: 'string', description: 'Email addresses to suppress or unsuppress' },
    segmentId: { type: 'string', description: 'Klaviyo segment ID' },
    profileIds: { type: 'string', description: 'Profile IDs to add or remove' },
    name: { type: 'string', description: 'List or template name' },
    optInProcess: { type: 'string', description: 'List opt-in process' },
    metricName: { type: 'string', description: 'Event metric name' },
    eventProperties: { type: 'json', description: 'Event properties' },
    value: { type: 'number', description: 'Monetary value of the event' },
    valueCurrency: { type: 'string', description: 'Currency of the event value' },
    time: { type: 'string', description: 'When the event happened' },
    uniqueId: { type: 'string', description: 'Unique event ID' },
    profileProperties: { type: 'json', description: 'Profile properties to set with the event' },
    backfill: { type: 'boolean', description: 'Record the event without triggering flows' },
    eventId: { type: 'string', description: 'Klaviyo event ID' },
    metricId: { type: 'string', description: 'Klaviyo metric ID' },
    measurements: { type: 'array', description: 'Measurements to aggregate' },
    startDate: { type: 'string', description: 'Start of the aggregate range' },
    endDate: { type: 'string', description: 'End of the aggregate range (exclusive)' },
    interval: { type: 'string', description: 'Aggregate interval' },
    by: { type: 'string', description: 'Dimensions to group aggregates by' },
    additionalFilters: { type: 'json', description: 'Extra aggregate filter conditions' },
    timezone: { type: 'string', description: 'Time zone for aggregates' },
    campaignId: { type: 'string', description: 'Klaviyo campaign ID' },
    action: { type: 'string', description: 'cancel or revert a sending campaign' },
    flowId: { type: 'string', description: 'Klaviyo flow ID' },
    status: { type: 'string', description: 'Flow status' },
    templateId: { type: 'string', description: 'Klaviyo template ID' },
    includeDefinition: { type: 'boolean', description: 'Include the flow or template definition' },
    editorType: { type: 'string', description: 'Template editor type' },
    html: { type: 'string', description: 'Template HTML' },
    text: { type: 'string', description: 'Template plain text' },
    amp: { type: 'string', description: 'Template AMP version' },
    definition: { type: 'json', description: 'Template drag-and-drop definition' },
    context: { type: 'json', description: 'Template variables for rendering' },
    catalogItemId: { type: 'string', description: 'Catalog item ID' },
    itemExternalId: { type: 'string', description: 'Product ID in your system' },
    itemTitle: { type: 'string', description: 'Product title' },
    description: { type: 'string', description: 'Product description' },
    url: { type: 'string', description: 'Product URL' },
    price: { type: 'number', description: 'Product price' },
    imageFullUrl: { type: 'string', description: 'Product image URL' },
    imageThumbnailUrl: { type: 'string', description: 'Product thumbnail URL' },
    images: { type: 'string', description: 'More product image URLs' },
    customMetadata: { type: 'json', description: 'Product custom metadata' },
    published: { type: 'string', description: 'Whether the product is published' },
    categoryIds: { type: 'string', description: 'Catalog category IDs' },
    includeProfileCount: { type: 'boolean', description: 'Include the profile count' },
    additionalFields: { type: 'array', description: 'Extra profile data to include' },
    filter: { type: 'string', description: 'Filter in Klaviyo JSON:API syntax' },
    sort: { type: 'string', description: 'Sort field' },
    pageSize: { type: 'number', description: 'Results per page' },
    pageCursor: { type: 'string', description: 'Cursor for the next page' },
  },
  outputs: {
    profiles: {
      type: 'json',
      description:
        'Profiles (id, email, phoneNumber, externalId, firstName, lastName, organization, locale, title, image, created, updated, lastEventDate, location, properties, subscriptions, predictiveAnalytics, hashedEmail, hashedPhoneNumber; joinedGroupAt for list and segment members)',
      condition: {
        field: 'operation',
        value: ['klaviyo_list_profiles', ...MEMBER_PROFILE_OPERATIONS],
      },
    },
    profile: {
      type: 'json',
      description:
        'Profile (id, email, phoneNumber, externalId, firstName, lastName, organization, locale, title, image, created, updated, lastEventDate, location, properties, subscriptions, predictiveAnalytics, hashedEmail, hashedPhoneNumber)',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_profile', ...PROFILE_WRITE_OPERATIONS],
      },
    },
    created: {
      type: 'boolean',
      description: 'True when a new profile was created, false when an existing one was updated',
      condition: { field: 'operation', value: 'klaviyo_create_or_update_profile' },
    },
    accepted: {
      type: 'boolean',
      description: 'Klaviyo accepted the request; it is processed asynchronously',
      condition: {
        field: 'operation',
        value: [...CONSENT_OPERATIONS, 'klaviyo_create_event'],
      },
    },
    job: {
      type: 'json',
      description:
        'Suppression job (id, status, createdAt, totalCount, completedCount, completedAt, skippedCount)',
      condition: { field: 'operation', value: SUPPRESSION_OPERATIONS },
    },
    lists: {
      type: 'json',
      description: 'Lists (id, name, created, updated, optInProcess, profileCount)',
      condition: {
        field: 'operation',
        value: ['klaviyo_list_lists', 'klaviyo_get_profile_lists'],
      },
    },
    list: {
      type: 'json',
      description: 'List (id, name, created, updated, optInProcess, profileCount)',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_list', 'klaviyo_create_list', 'klaviyo_update_list'],
      },
    },
    listId: {
      type: 'string',
      description: 'ID of the list the profiles were added to or removed from',
      condition: {
        field: 'operation',
        value: ['klaviyo_add_profiles_to_list', 'klaviyo_remove_profiles_from_list'],
      },
    },
    profileIds: {
      type: 'array',
      description: 'IDs of the profiles added or removed',
      condition: {
        field: 'operation',
        value: ['klaviyo_add_profiles_to_list', 'klaviyo_remove_profiles_from_list'],
      },
    },
    segments: {
      type: 'json',
      description:
        'Segments (id, name, definition, created, updated, isActive, isProcessing, isStarred, profileCount)',
      condition: {
        field: 'operation',
        value: ['klaviyo_list_segments', 'klaviyo_get_profile_segments'],
      },
    },
    segment: {
      type: 'json',
      description:
        'Segment (id, name, definition, created, updated, isActive, isProcessing, isStarred, profileCount)',
      condition: { field: 'operation', value: 'klaviyo_get_segment' },
    },
    events: {
      type: 'json',
      description: 'Events (id, timestamp, datetime, uuid, eventProperties, metricId, profileId)',
      condition: { field: 'operation', value: 'klaviyo_list_events' },
    },
    event: {
      type: 'json',
      description: 'Event (id, timestamp, datetime, uuid, eventProperties, metricId, profileId)',
      condition: { field: 'operation', value: 'klaviyo_get_event' },
    },
    metrics: {
      type: 'json',
      description: 'Metrics (id, name, metricType, created, updated, integration)',
      condition: { field: 'operation', value: 'klaviyo_list_metrics' },
    },
    metric: {
      type: 'json',
      description: 'Metric (id, name, metricType, created, updated, integration)',
      condition: { field: 'operation', value: 'klaviyo_get_metric' },
    },
    dates: {
      type: 'array',
      description: 'Dates of the query range, one per interval',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
    },
    data: {
      type: 'json',
      description:
        'Aggregate rows (dimensions, measurements mapping each measurement to one value per date)',
      condition: { field: 'operation', value: 'klaviyo_query_metric_aggregates' },
    },
    campaigns: {
      type: 'json',
      description:
        'Campaigns (id, name, builder, archived, color, description, sendSettings, createdAt, updatedAt, messageIds, audienceIds, tagIds)',
      condition: { field: 'operation', value: 'klaviyo_list_campaigns' },
    },
    campaign: {
      type: 'json',
      description:
        'Campaign (id, name, builder, archived, color, description, sendSettings, createdAt, updatedAt, messageIds, audienceIds, tagIds)',
      condition: { field: 'operation', value: 'klaviyo_get_campaign' },
    },
    campaignId: {
      type: 'string',
      description: 'ID of the campaign',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_send_campaign',
          'klaviyo_get_campaign_send_job',
          'klaviyo_cancel_campaign_send',
        ],
      },
    },
    status: {
      type: 'string',
      description: 'Send job status: queued, processing, complete, or cancelled',
      condition: {
        field: 'operation',
        value: ['klaviyo_send_campaign', 'klaviyo_get_campaign_send_job'],
      },
    },
    action: {
      type: 'string',
      description: 'The action taken: cancel or revert',
      condition: { field: 'operation', value: 'klaviyo_cancel_campaign_send' },
    },
    flows: {
      type: 'json',
      description: 'Flows (id, name, status, archived, created, updated, triggerType, definition)',
      condition: { field: 'operation', value: 'klaviyo_list_flows' },
    },
    flow: {
      type: 'json',
      description: 'Flow (id, name, status, archived, created, updated, triggerType, definition)',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_flow', 'klaviyo_update_flow_status'],
      },
    },
    templates: {
      type: 'json',
      description:
        'Templates (id, name, editorType, html, text, amp, created, updated, screenshotUrl, definition)',
      condition: { field: 'operation', value: 'klaviyo_list_templates' },
    },
    template: {
      type: 'json',
      description:
        'Template (id, name, editorType, html, text, amp, created, updated, screenshotUrl, definition)',
      condition: {
        field: 'operation',
        value: [
          'klaviyo_get_template',
          ...TEMPLATE_WRITE_OPERATIONS,
          'klaviyo_render_template',
          'klaviyo_clone_template',
        ],
      },
    },
    items: {
      type: 'json',
      description:
        'Catalog items (id, externalId, title, description, price, url, imageFullUrl, imageThumbnailUrl, images, customMetadata, published, created, updated)',
      condition: { field: 'operation', value: 'klaviyo_list_catalog_items' },
    },
    item: {
      type: 'json',
      description:
        'Catalog item (id, externalId, title, description, price, url, imageFullUrl, imageThumbnailUrl, images, customMetadata, published, created, updated)',
      condition: {
        field: 'operation',
        value: ['klaviyo_get_catalog_item', ...CATALOG_WRITE_OPERATIONS],
      },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether the record was deleted',
      condition: {
        field: 'operation',
        value: ['klaviyo_delete_list', 'klaviyo_delete_template', 'klaviyo_delete_catalog_item'],
      },
    },
    account: {
      type: 'json',
      description:
        'Account (id, testAccount, contactInformation, industry, timezone, preferredCurrency, publicApiKey, locale)',
      condition: { field: 'operation', value: 'klaviyo_get_account' },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page, or null on the last page',
      condition: { field: 'operation', value: FILTERED_LIST_OPERATIONS },
    },
  },
}

export const KlaviyoBlockMeta = {
  tags: ['email-marketing', 'marketing', 'automation', 'events'],
  url: 'https://www.klaviyo.com',
  templates: [
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo signup sync',
      prompt:
        'Build a workflow that takes a new signup from a web form, creates or updates their Klaviyo profile, subscribes them to email marketing with the Newsletter list and the form name as the consent source, and saves the profile ID to a signups table.',
      modules: ['agent', 'workflows', 'tables'],
      category: 'marketing',
      tags: ['marketing', 'automation'],
      featured: true,
    },
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo order events',
      prompt:
        'Create a workflow that receives a Stripe payment webhook, tracks a Placed Order event in Klaviyo for the customer email with the order total as the value and the order ID as the unique ID, so post-purchase flows run.',
      modules: ['workflows'],
      category: 'marketing',
      tags: ['ecommerce', 'automation'],
      alsoIntegrations: ['stripe'],
    },
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo weekly revenue digest',
      prompt:
        'Build a scheduled weekly workflow that finds the Placed Order metric in Klaviyo, queries the last seven days of summed order value grouped by campaign and flow message, and posts the top performers to a Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['reporting', 'marketing'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo product catalog sync',
      prompt:
        'Create a scheduled daily workflow that reads products from a Shopify store, then creates or updates each one as a Klaviyo catalog item with its title, price, URL, and image so product blocks stay current.',
      modules: ['scheduled', 'workflows'],
      category: 'marketing',
      tags: ['ecommerce', 'automation'],
      alsoIntegrations: ['shopify'],
    },
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo unsubscribe handler',
      prompt:
        'Build a workflow that reads support emails asking to stop marketing messages, finds the sender in Klaviyo, unsubscribes them from email marketing, and replies to confirm.',
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'compliance'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo CRM profile sync',
      prompt:
        'Create a workflow that runs when a HubSpot contact changes, then creates or updates the matching Klaviyo profile with their name, company, and lifecycle stage as a custom property.',
      modules: ['workflows'],
      category: 'sales',
      tags: ['crm', 'automation'],
      alsoIntegrations: ['hubspot'],
    },
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo flow audit',
      prompt:
        'Build a scheduled monthly workflow that lists every Klaviyo flow, flags flows that are still in draft or manual and have not been updated in 90 days, and writes them to a review table for the marketing team.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'marketing',
      tags: ['reporting', 'operations'],
    },
    {
      icon: KlaviyoIcon,
      title: 'Klaviyo campaign send guard',
      prompt:
        'Create an agent that takes a Klaviyo campaign ID and the ID of its email template, renders the template with sample data, checks the copy for broken variables and missing links, and only sends the campaign when the check passes.',
      modules: ['agent', 'workflows'],
      category: 'marketing',
      tags: ['marketing', 'quality'],
    },
  ],
  skills: [
    {
      name: 'subscribe-klaviyo-signup',
      description:
        'Subscribe a new signup to Klaviyo email or SMS marketing with consent recorded.',
      content:
        '# Subscribe Klaviyo Signup\n\nRecord marketing consent for a new signup.\n\n## Steps\n1. Confirm the person agreed to marketing; never subscribe without consent.\n2. Run Subscribe Profiles with their email (and phone number for SMS), the list to add them to, and the form or page as the consent source.\n3. If the list uses double opt-in, tell the user a confirmation message was sent.\n\n## Output\nThe email or phone number subscribed, the list, and the channels.',
    },
    {
      name: 'track-klaviyo-order',
      description: 'Send a Placed Order event to Klaviyo so post-purchase flows run.',
      content:
        '# Track Klaviyo Order\n\nRecord a purchase for the customer.\n\n## Steps\n1. Run Create Event with the metric name Placed Order and the customer email.\n2. Put the order items and totals in the event properties, the total in Value, and the order ID in Unique ID so a retry is recorded once.\n3. For an old order being backfilled, turn on Backfill so flows do not fire.\n\n## Output\nConfirm the event was accepted and which customer it was for.',
    },
    {
      name: 'report-klaviyo-revenue',
      description: 'Report attributed revenue by flow over a date range from Klaviyo metrics.',
      content:
        '# Report Klaviyo Revenue\n\nSummarize attributed revenue for a period.\n\n## Steps\n1. Run List Metrics and pick the Placed Order metric ID.\n2. Run Query Metric Aggregates with sum_value and count, the date range, and Group By $attributed_flow.\n3. Rank the rows by revenue and name each flow ID with Get Flow.\n\n## Output\nA ranked table of flows with orders and revenue for the period.',
    },
    {
      name: 'process-klaviyo-opt-out',
      description: 'Unsubscribe a person from Klaviyo marketing after an opt-out request.',
      content:
        '# Process Klaviyo Opt-Out\n\nHonor a request to stop marketing messages.\n\n## Steps\n1. Run List Profiles filtered by the email to confirm the profile exists.\n2. Run Unsubscribe Profiles with the email and the channels asked for. Leave the list empty to unsubscribe globally.\n3. Run Get Profile with consent data to confirm the new status once the job finishes.\n\n## Output\nThe email, the channels unsubscribed, and the confirmed consent status.',
    },
    {
      name: 'sync-klaviyo-catalog-item',
      description: 'Create or update a product in the Klaviyo catalog from store data.',
      content:
        '# Sync Klaviyo Catalog Item\n\nKeep a product current in the Klaviyo catalog.\n\n## Steps\n1. Run Get Catalog Item with $custom:::$default::: followed by the product ID.\n2. If it exists, run Update Catalog Item with the new price, title, or images; otherwise run Create Catalog Item with the product ID, title, description, URL, and price.\n\n## Output\nThe catalog item ID and the fields that changed.',
    },
    {
      name: 'audit-klaviyo-flows',
      description: 'List Klaviyo flows and flag ones that are paused or stale.',
      content:
        '# Audit Klaviyo Flows\n\nReview automation health.\n\n## Steps\n1. Run List Flows, paging with the next cursor until done.\n2. Flag flows in draft or manual status and flows not updated recently.\n3. Only change a flow with Update Flow Status when the user asks, since a live flow sends messages.\n\n## Output\nA table of flows with status, trigger type, last update, and a recommendation.',
    },
    {
      name: 'preview-klaviyo-template',
      description: 'Render a Klaviyo email template with sample data to check it before sending.',
      content:
        '# Preview Klaviyo Template\n\nCheck a template renders correctly.\n\n## Steps\n1. Run Render Template with the template ID and sample values for its variables.\n2. Check the rendered HTML and text for empty variables, broken links, and missing unsubscribe text.\n\n## Output\nThe issues found, or confirmation that the template renders cleanly.',
    },
  ],
} as const satisfies BlockMeta
