import type { OutputProperty } from '@/tools/types'

const NUMBER_LIST = { type: 'number' } as const
const STRING_LIST = { type: 'string' } as const

/** https://developers.brevo.com/reference/get-contacts */
export const BREVO_CONTACT_PROPERTIES = {
  id: { type: 'number', description: 'Contact ID' },
  email: { type: 'string', description: 'Email address', optional: true },
  emailBlacklisted: { type: 'boolean', description: 'Whether email campaigns are blocked' },
  smsBlacklisted: { type: 'boolean', description: 'Whether SMS campaigns are blocked' },
  whatsappBlacklisted: {
    type: 'boolean',
    description: 'Whether WhatsApp campaigns are blocked',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the contact was created (UTC)' },
  modifiedAt: { type: 'string', description: 'When the contact was last changed (UTC)' },
  listIds: { type: 'array', description: 'IDs of the lists the contact is in', items: NUMBER_LIST },
  listUnsubscribed: {
    type: 'array',
    description: 'IDs of the lists the contact unsubscribed from',
    optional: true,
    items: NUMBER_LIST,
  },
  attributes: {
    type: 'json',
    description: 'Attribute values keyed by attribute name, such as FIRSTNAME',
    open: true,
  },
  consentGroups: {
    type: 'array',
    description: 'Consent groups and their status, when consent groups are enabled',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Consent group ID' },
        status: { type: 'string', description: 'subscribed or unsubscribed' },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

const CAMPAIGN_EVENT = {
  type: 'array',
  optional: true,
  items: {
    type: 'object',
    properties: {
      campaignId: { type: 'number', description: 'Campaign ID' },
      eventTime: { type: 'string', description: 'When it happened (UTC)' },
    },
  },
} as const

/** https://developers.brevo.com/reference/get-contact-info */
export const BREVO_CONTACT_STATISTICS_PROPERTIES = {
  messagesSent: { ...CAMPAIGN_EVENT, description: 'Campaigns sent to the contact' },
  delivered: { ...CAMPAIGN_EVENT, description: 'Campaigns delivered to the contact' },
  hardBounces: { ...CAMPAIGN_EVENT, description: 'Hard bounces' },
  softBounces: { ...CAMPAIGN_EVENT, description: 'Soft bounces' },
  complaints: { ...CAMPAIGN_EVENT, description: 'Spam complaints' },
  opened: {
    type: 'array',
    description: 'Campaign opens',
    optional: true,
    items: {
      type: 'object',
      properties: {
        campaignId: { type: 'number', description: 'Campaign ID' },
        count: { type: 'number', description: 'Number of opens' },
        eventTime: { type: 'string', description: 'When it happened (UTC)' },
        ip: { type: 'string', description: 'IP address the email was opened from' },
      },
    },
  },
  clicked: {
    type: 'array',
    description: 'Campaign clicks, with the links clicked',
    optional: true,
    items: {
      type: 'object',
      properties: {
        campaignId: { type: 'number', description: 'Campaign ID' },
        links: {
          type: 'array',
          description: 'Links clicked (count, eventTime, ip, url)',
        },
      },
    },
  },
  unsubscriptions: {
    type: 'json',
    description: 'Unsubscriptions, split into userUnsubscription and adminUnsubscription',
    optional: true,
  },
  transacAttributes: {
    type: 'array',
    description: 'Transactional attributes of the contact',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-lists */
export const BREVO_LIST_SUMMARY_PROPERTIES = {
  id: { type: 'number', description: 'List ID' },
  name: { type: 'string', description: 'List name' },
  uniqueSubscribers: { type: 'number', description: 'Number of unique contacts in the list' },
  totalSubscribers: { type: 'number', description: 'Number of contacts in the list' },
  totalBlacklisted: { type: 'number', description: 'Number of blocklisted contacts in the list' },
  folderId: { type: 'number', description: 'ID of the folder the list is in', optional: true },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-list */
export const BREVO_LIST_PROPERTIES = {
  id: { type: 'number', description: 'List ID' },
  name: { type: 'string', description: 'List name' },
  uniqueSubscribers: { type: 'number', description: 'Number of unique contacts in the list' },
  totalSubscribers: { type: 'number', description: 'Number of contacts in the list' },
  totalBlacklisted: { type: 'number', description: 'Number of blocklisted contacts in the list' },
  folderId: { type: 'number', description: 'ID of the folder the list is in' },
  createdAt: { type: 'string', description: 'When the list was created (UTC)' },
  dynamicList: { type: 'boolean', description: 'Whether the list is dynamic', optional: true },
  campaignStats: {
    type: 'array',
    description: 'Statistics of the campaigns sent to the list (campaignId, stats)',
    optional: true,
    items: {
      type: 'object',
      properties: {
        campaignId: { type: 'number', description: 'Campaign ID' },
        stats: { type: 'json', description: 'Campaign statistics for this list', open: true },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-folders */
export const BREVO_FOLDER_PROPERTIES = {
  id: { type: 'number', description: 'Folder ID' },
  name: { type: 'string', description: 'Folder name' },
  uniqueSubscribers: { type: 'number', description: 'Number of unique contacts in the folder' },
  totalSubscribers: { type: 'number', description: 'Number of contacts in the folder' },
  totalBlacklisted: {
    type: 'number',
    description: 'Number of blocklisted contacts in the folder',
  },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-attributes */
export const BREVO_ATTRIBUTE_PROPERTIES = {
  name: { type: 'string', description: 'Attribute name' },
  category: {
    type: 'string',
    description: 'normal, transactional, category, calculated or global',
  },
  type: {
    type: 'string',
    description: 'text, date, float, id, boolean, multiple-choice or user',
    optional: true,
  },
  enumeration: {
    type: 'array',
    description: 'Values of a category attribute (label, value, valueStr)',
    optional: true,
    items: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Label of the value' },
        value: { type: 'number', description: 'Numeric ID of the value' },
        valueStr: { type: 'string', description: 'The value as stored' },
      },
    },
  },
  multiCategoryOptions: {
    type: 'array',
    description: 'Options of a multiple-choice attribute',
    optional: true,
    items: STRING_LIST,
  },
  calculatedValue: {
    type: 'string',
    description: 'Formula of a calculated attribute',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-segments */
export const BREVO_SEGMENT_PROPERTIES = {
  id: { type: 'number', description: 'Segment ID' },
  segmentName: { type: 'string', description: 'Segment name' },
  categoryName: { type: 'string', description: 'Segment category name' },
  updatedAt: {
    type: 'string',
    description: 'When the segment was last changed (UTC)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-senders */
export const BREVO_SENDER_PROPERTIES = {
  id: { type: 'number', description: 'Sender ID' },
  name: { type: 'string', description: 'From name' },
  email: { type: 'string', description: 'From email address' },
  active: { type: 'boolean', description: 'Whether the sender is active' },
  ips: {
    type: 'array',
    description: 'Dedicated IPs of the sender (ip, domain, weight); empty on shared IPs',
    items: {
      type: 'object',
      properties: {
        ip: { type: 'string', description: 'Dedicated IP' },
        domain: { type: 'string', description: 'Domain of the IP' },
        weight: { type: 'number', description: 'Weight of the IP for this sender' },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-transac-emails-list */
export const BREVO_TRANSACTIONAL_EMAIL_PROPERTIES = {
  uuid: { type: 'string', description: 'ID of the email sent to this recipient' },
  messageId: { type: 'string', description: 'Message ID' },
  email: { type: 'string', description: 'Recipient email address' },
  subject: { type: 'string', description: 'Subject' },
  date: { type: 'string', description: 'When the email was sent' },
  from: { type: 'string', description: 'Sender email address', optional: true },
  templateId: { type: 'number', description: 'Template ID', optional: true },
  tags: { type: 'array', description: 'Tags', optional: true, items: STRING_LIST },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-email-event-report */
export const BREVO_EMAIL_EVENT_PROPERTIES = {
  event: {
    type: 'string',
    description:
      'Event: requests, delivered, opened, clicks, hardBounces, softBounces, bounces, spam, invalid, deferred, blocked, unsubscribed, error or loadedByProxy',
  },
  email: { type: 'string', description: 'Recipient email address' },
  date: { type: 'string', description: 'When the event happened (UTC)' },
  messageId: { type: 'string', description: 'Message ID' },
  subject: { type: 'string', description: 'Subject', optional: true },
  from: { type: 'string', description: 'Sender email address', optional: true },
  templateId: { type: 'number', description: 'Template ID', optional: true },
  tag: { type: 'string', description: 'Tag of the email', optional: true },
  reason: { type: 'string', description: 'Bounce reason', optional: true },
  link: { type: 'string', description: 'Link clicked or loaded', optional: true },
  ip: { type: 'string', description: 'IP address of an open or click', optional: true },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-smtp-template */
export const BREVO_TEMPLATE_PROPERTIES = {
  id: { type: 'number', description: 'Template ID' },
  name: { type: 'string', description: 'Template name' },
  subject: { type: 'string', description: 'Subject' },
  isActive: { type: 'boolean', description: 'Whether the template is active' },
  testSent: { type: 'boolean', description: 'Whether a test email has been sent' },
  sender: {
    type: 'json',
    description: 'Sender of the template (id, name, email)',
    properties: {
      id: { type: 'string', description: 'Sender ID', optional: true },
      name: { type: 'string', description: 'From name', optional: true },
      email: { type: 'string', description: 'From email address', optional: true },
    },
  },
  replyTo: { type: 'string', description: 'Reply-to email address' },
  toField: { type: 'string', description: 'Personalized To field' },
  tag: { type: 'string', description: 'Tag' },
  htmlContent: { type: 'string', description: 'HTML content' },
  createdAt: { type: 'string', description: 'When the template was created (UTC)' },
  modifiedAt: { type: 'string', description: 'When the template was last changed (UTC)' },
  doiTemplate: {
    type: 'boolean',
    description: 'Whether it is a double opt-in template',
    optional: true,
  },
  customTemplateId: {
    type: 'string',
    description: 'Custom template ID, when one was set',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** https://developers.brevo.com/reference/get-email-campaigns */
export const BREVO_CAMPAIGN_PROPERTIES = {
  id: { type: 'number', description: 'Campaign ID' },
  name: { type: 'string', description: 'Campaign name' },
  type: { type: 'string', description: 'classic or trigger' },
  status: {
    type: 'string',
    description:
      'draft, sent, archive, queued, suspended, in_process, in_review, cancelling or cancelled',
  },
  subject: {
    type: 'string',
    description: 'Subject, when A/B testing is off',
    optional: true,
  },
  previewText: { type: 'string', description: 'Preview text', optional: true },
  sender: {
    type: 'json',
    description: 'Sender (id, name, email)',
    properties: {
      id: { type: 'number', description: 'Sender ID', optional: true },
      name: { type: 'string', description: 'From name', optional: true },
      email: { type: 'string', description: 'From email address', optional: true },
    },
  },
  replyTo: { type: 'string', description: 'Reply-to email address' },
  toField: { type: 'string', description: 'Personalized To field', optional: true },
  tag: { type: 'string', description: 'Tag', optional: true },
  tags: { type: 'array', description: 'Tags', optional: true, items: STRING_LIST },
  header: { type: 'string', description: 'Header' },
  footer: { type: 'string', description: 'Footer' },
  attachmentFile: {
    type: 'string',
    description: 'URL of the attached file, when there is one',
    optional: true,
  },
  inlineImageActivation: {
    type: 'boolean',
    description: 'Whether images are embedded in the email',
    optional: true,
  },
  mirrorActive: {
    type: 'boolean',
    description: 'Whether the view-in-browser link is on',
    optional: true,
  },
  sendAtBestTime: {
    type: 'boolean',
    description: 'Whether each contact gets it at their best time',
    optional: true,
  },
  recurring: {
    type: 'boolean',
    description: 'Trigger campaigns only: whether a contact can get it more than once',
    optional: true,
  },
  abTesting: { type: 'boolean', description: 'Whether A/B testing is on', optional: true },
  subjectA: { type: 'string', description: 'Subject A of an A/B test', optional: true },
  subjectB: { type: 'string', description: 'Subject B of an A/B test', optional: true },
  splitRule: {
    type: 'number',
    description: 'Percent of recipients in each A/B test group',
    optional: true,
  },
  winnerCriteria: {
    type: 'string',
    description: 'How the A/B winner is picked: open or click',
    optional: true,
  },
  winnerDelay: {
    type: 'number',
    description: 'Hours the A/B test runs before the winner is sent',
    optional: true,
  },
  scheduledAt: {
    type: 'string',
    description: 'When it is scheduled to send (UTC)',
    optional: true,
  },
  sentDate: { type: 'string', description: 'When it was sent (UTC)', optional: true },
  createdAt: { type: 'string', description: 'When the campaign was created (UTC)' },
  modifiedAt: { type: 'string', description: 'When the campaign was last changed (UTC)' },
  testSent: { type: 'boolean', description: 'Whether a test email has been sent' },
  shareLink: { type: 'string', description: 'Public share link', optional: true },
  htmlContent: { type: 'string', description: 'HTML content (empty when excluded)' },
  recipients: {
    type: 'json',
    description: 'Lists and segments the campaign goes to or excludes',
    properties: {
      lists: { type: 'array', description: 'List IDs', items: NUMBER_LIST },
      exclusionLists: { type: 'array', description: 'Excluded list IDs', items: NUMBER_LIST },
      segments: {
        type: 'array',
        description: 'Segment IDs',
        optional: true,
        items: NUMBER_LIST,
      },
      excludedSegments: {
        type: 'array',
        description: 'Excluded segment IDs',
        optional: true,
        items: NUMBER_LIST,
      },
    },
  },
  statistics: {
    type: 'json',
    description:
      'Statistics: globalStats (sent, delivered, uniqueViews, uniqueClicks, opensRate, hardBounces, softBounces, unsubscriptions, complaints, …), campaignStats per list, linksStats, and the breakdown asked for',
    open: true,
  },
} as const satisfies Record<string, OutputProperty>

export const BREVO_PAGE_COUNT_OUTPUT = {
  type: 'number',
  description: 'Total number of matching records',
  nullable: true,
} as const satisfies OutputProperty
