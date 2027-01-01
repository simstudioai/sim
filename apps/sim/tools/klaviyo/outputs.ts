import type { OutputProperty } from '@/tools/types'

/** Klaviyo profile fields mapped by `mapKlaviyoProfile`. */
export const KLAVIYO_PROFILE_PROPERTIES = {
  id: { type: 'string', description: 'Profile ID', nullable: true },
  email: { type: 'string', description: 'Email address', nullable: true },
  phoneNumber: { type: 'string', description: 'Phone number in E.164 format', nullable: true },
  externalId: { type: 'string', description: 'ID in an external system', nullable: true },
  firstName: { type: 'string', description: 'First name', nullable: true },
  lastName: { type: 'string', description: 'Last name', nullable: true },
  organization: { type: 'string', description: 'Company or organization', nullable: true },
  locale: { type: 'string', description: 'Locale (IETF BCP 47)', nullable: true },
  title: { type: 'string', description: 'Job title', nullable: true },
  image: { type: 'string', description: 'Profile image URL', nullable: true },
  created: { type: 'string', description: 'When the profile was created', nullable: true },
  updated: { type: 'string', description: 'When the profile was last updated', nullable: true },
  lastEventDate: {
    type: 'string',
    description: 'When the most recent event updated the profile',
    nullable: true,
  },
  location: {
    type: 'json',
    description: 'Location',
    nullable: true,
    properties: {
      address1: { type: 'string', description: 'First line of street address', nullable: true },
      address2: { type: 'string', description: 'Second line of street address', nullable: true },
      city: { type: 'string', description: 'City', nullable: true },
      country: { type: 'string', description: 'Country', nullable: true },
      region: { type: 'string', description: 'State, province, or region', nullable: true },
      zip: { type: 'string', description: 'Zip code', nullable: true },
      timezone: { type: 'string', description: 'IANA time zone', nullable: true },
      ip: { type: 'string', description: 'IP address', nullable: true },
      latitude: { type: 'string', description: 'Latitude (string or number)', nullable: true },
      longitude: { type: 'string', description: 'Longitude (string or number)', nullable: true },
    },
  },
  properties: {
    type: 'json',
    description: 'Custom profile properties',
    nullable: true,
  },
  subscriptions: {
    type: 'json',
    description:
      'Consent by channel (email, sms, mobile_push, whatsapp, data_sharing_and_selling) as Klaviyo returns it; only when requested with additional fields',
    nullable: true,
  },
  predictiveAnalytics: {
    type: 'json',
    description:
      'Predictive analytics as Klaviyo returns it (historic_clv, predicted_clv, total_clv, churn_probability, expected_date_of_next_order, ...); only when requested with additional fields',
    nullable: true,
  },
  hashedEmail: {
    type: 'string',
    description: 'SHA-256 hash of the email address; only when requested with additional fields',
    nullable: true,
  },
  hashedPhoneNumber: {
    type: 'string',
    description: 'SHA-256 hash of the phone number; only when requested with additional fields',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_MEMBER_PROFILE_PROPERTIES = {
  ...KLAVIYO_PROFILE_PROPERTIES,
  joinedGroupAt: {
    type: 'string',
    description: 'When the profile most recently joined the list or segment',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_LIST_PROPERTIES = {
  id: { type: 'string', description: 'List ID', nullable: true },
  name: { type: 'string', description: 'List name', nullable: true },
  created: { type: 'string', description: 'When the list was created', nullable: true },
  updated: { type: 'string', description: 'When the list was last updated', nullable: true },
  optInProcess: {
    type: 'string',
    description: 'Opt-in process: single_opt_in or double_opt_in',
    nullable: true,
  },
  profileCount: {
    type: 'number',
    description: 'Number of profiles in the list; only when requested',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_SEGMENT_PROPERTIES = {
  id: { type: 'string', description: 'Segment ID', nullable: true },
  name: { type: 'string', description: 'Segment name', nullable: true },
  definition: {
    type: 'json',
    description: 'Segment definition (condition groups) as Klaviyo returns it',
    nullable: true,
  },
  created: { type: 'string', description: 'When the segment was created', nullable: true },
  updated: { type: 'string', description: 'When the segment was last updated', nullable: true },
  isActive: {
    type: 'boolean',
    description: 'Whether the segment is active and its membership updates',
    nullable: true,
  },
  isProcessing: {
    type: 'boolean',
    description: 'Whether the segment is processing',
    nullable: true,
  },
  isStarred: { type: 'boolean', description: 'Whether the segment is starred', nullable: true },
  profileCount: {
    type: 'number',
    description: 'Number of profiles in the segment; only when requested',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_EVENT_PROPERTIES = {
  id: { type: 'string', description: 'Event ID', nullable: true },
  timestamp: { type: 'number', description: 'Event time in Unix seconds', nullable: true },
  datetime: { type: 'string', description: 'Event time in ISO 8601', nullable: true },
  uuid: { type: 'string', description: 'Unique event identifier', nullable: true },
  eventProperties: {
    type: 'json',
    description: 'Event properties, including identifiers and extra properties',
    nullable: true,
  },
  metricId: { type: 'string', description: 'ID of the event metric', nullable: true },
  profileId: { type: 'string', description: 'ID of the profile', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_METRIC_PROPERTIES = {
  id: { type: 'string', description: 'Metric ID', nullable: true },
  name: { type: 'string', description: 'Metric name', nullable: true },
  metricType: {
    type: 'string',
    description:
      'Profile (individual events are available) or Aggregate (pre-aggregated counts only)',
    nullable: true,
  },
  created: { type: 'string', description: 'When the metric was created', nullable: true },
  updated: { type: 'string', description: 'When the metric was last updated', nullable: true },
  integration: {
    type: 'json',
    description: 'The integration that records the metric',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_CAMPAIGN_PROPERTIES = {
  id: { type: 'string', description: 'Campaign ID', nullable: true },
  name: { type: 'string', description: 'Campaign name', nullable: true },
  builder: { type: 'string', description: 'Builder type: canvas or wizard', nullable: true },
  archived: { type: 'boolean', description: 'Whether the campaign is archived', nullable: true },
  color: { type: 'string', description: 'Display color as a 6-digit hex string', nullable: true },
  description: { type: 'string', description: 'Campaign description', nullable: true },
  sendSettings: {
    type: 'json',
    description: 'Send settings',
    nullable: true,
    properties: {
      send_timezone: { type: 'string', description: 'IANA send time zone', nullable: true },
      send_strategy: { type: 'string', description: 'Send strategy', nullable: true },
      send_passed_rltz_immediately: {
        type: 'boolean',
        description: 'Send to past-timezone recipients immediately',
        nullable: true,
      },
      exit_condition_enabled: {
        type: 'boolean',
        description: 'Whether exit conditions are enabled',
        nullable: true,
      },
      exit_condition_conversion_metric_id: {
        type: 'string',
        description: 'Conversion metric ID used for exit conditions',
        nullable: true,
      },
    },
  },
  createdAt: { type: 'string', description: 'When the campaign was created', nullable: true },
  updatedAt: { type: 'string', description: 'When the campaign was last updated', nullable: true },
  messageIds: {
    type: 'array',
    description: 'IDs of the campaign messages',
    items: { type: 'string', description: 'Campaign message ID' },
  },
  audienceIds: {
    type: 'array',
    description: 'IDs of the campaign audiences',
    items: { type: 'string', description: 'Campaign audience ID' },
  },
  tagIds: {
    type: 'array',
    description: 'IDs of the campaign tags',
    items: { type: 'string', description: 'Tag ID' },
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_FLOW_PROPERTIES = {
  id: { type: 'string', description: 'Flow ID', nullable: true },
  name: { type: 'string', description: 'Flow name', nullable: true },
  status: { type: 'string', description: 'Flow status (draft, manual, or live)', nullable: true },
  archived: { type: 'boolean', description: 'Whether the flow is archived', nullable: true },
  created: { type: 'string', description: 'When the flow was created', nullable: true },
  updated: { type: 'string', description: 'When the flow was last updated', nullable: true },
  triggerType: {
    type: 'string',
    description:
      'What triggers the flow: Added to List, Date Based, Low Inventory, Metric, Price Drop, or Unconfigured',
    nullable: true,
  },
  definition: {
    type: 'json',
    description: 'Flow definition (triggers, actions, entry action); only when requested',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_TEMPLATE_PROPERTIES = {
  id: { type: 'string', description: 'Template ID', nullable: true },
  name: { type: 'string', description: 'Template name', nullable: true },
  editorType: {
    type: 'string',
    description: 'Editor type: SYSTEM_DRAGGABLE, SIMPLE, CODE, or USER_DRAGGABLE',
    nullable: true,
  },
  html: { type: 'string', description: 'Template HTML', nullable: true },
  text: { type: 'string', description: 'Plain-text version', nullable: true },
  amp: { type: 'string', description: 'AMP version', nullable: true },
  created: { type: 'string', description: 'When the template was created', nullable: true },
  updated: { type: 'string', description: 'When the template was last updated', nullable: true },
  screenshotUrl: {
    type: 'string',
    description: 'Presigned screenshot URL, valid for 24 hours',
    nullable: true,
  },
  definition: {
    type: 'json',
    description: 'Drag-and-drop template definition; only when requested',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_CATALOG_ITEM_PROPERTIES = {
  id: {
    type: 'string',
    description: 'Catalog item ID ({integration}:::{catalog}:::{external_id})',
    nullable: true,
  },
  externalId: { type: 'string', description: 'ID in an external system', nullable: true },
  title: { type: 'string', description: 'Item title', nullable: true },
  description: { type: 'string', description: 'Item description', nullable: true },
  price: { type: 'number', description: 'Price shown in emails', nullable: true },
  url: { type: 'string', description: 'Item URL on your website', nullable: true },
  imageFullUrl: { type: 'string', description: 'Full-size image URL', nullable: true },
  imageThumbnailUrl: { type: 'string', description: 'Thumbnail image URL', nullable: true },
  images: {
    type: 'array',
    description: 'Image URLs',
    items: { type: 'string', description: 'Image URL' },
  },
  customMetadata: { type: 'json', description: 'Custom metadata', nullable: true },
  published: { type: 'boolean', description: 'Whether the item is published', nullable: true },
  created: { type: 'string', description: 'When the item was created', nullable: true },
  updated: { type: 'string', description: 'When the item was last updated', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_BULK_JOB_PROPERTIES = {
  id: { type: 'string', description: 'Job ID', nullable: true },
  status: {
    type: 'string',
    description: 'Job status: queued, processing, complete, or cancelled',
    nullable: true,
  },
  createdAt: { type: 'string', description: 'When the job was created', nullable: true },
  totalCount: { type: 'number', description: 'Operations the job will process', nullable: true },
  completedCount: { type: 'number', description: 'Operations completed', nullable: true },
  completedAt: { type: 'string', description: 'When the job completed', nullable: true },
  skippedCount: { type: 'number', description: 'Profiles skipped', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const KLAVIYO_NEXT_CURSOR_OUTPUT = {
  type: 'string',
  description: 'Cursor for the next page, or null on the last page',
  nullable: true,
} as const satisfies OutputProperty
