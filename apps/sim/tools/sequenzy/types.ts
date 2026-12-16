import type { OutputProperty, ToolResponse } from '@/tools/types'

/** Every Sequenzy tool authenticates with the saved Sequenzy API key credential. */
interface SequenzyBaseParams {
  accessToken: string
}

export interface SequenzySendEmailParams extends SequenzyBaseParams {
  to: string | string[]
  slug?: string
  subject?: string
  body?: string
  preview?: string
  from?: string
  replyTo?: string
  cc?: string | string[]
  bcc?: string | string[]
  variables?: Record<string, unknown> | string
  emailType?: 'transactional' | 'marketing'
  trackAs?: string
  subscriberExternalId?: string
  idempotencyKey?: string
}

interface SequenzyTransactionalRef {
  id: string
  slug: string
  name: string
}

export interface SequenzySendEmailResponse extends ToolResponse {
  output: {
    success: boolean
    emailSendId: string
    emailType: string
    jobId: string | null
    to: string[]
    captured: boolean
    idempotentReplay: boolean
    transactional: SequenzyTransactionalRef | null
  }
}

export interface SequenzyCreateSubscriberParams extends SequenzyBaseParams {
  email: string
  externalId?: string
  firstName?: string
  lastName?: string
  tags?: string[] | string
  lists?: string[] | string
  customAttributes?: Record<string, unknown> | string
  duplicateStrategy?: 'skip' | 'merge' | 'overwrite'
  enrollInSequences?: boolean
}

export interface SequenzySubscriberRecord {
  id: string
  email: string | null
  externalId: string | null
  firstName: string | null
  lastName: string | null
  status: string
  tags: string[]
  customAttributes: Record<string, unknown> | null
  createdAt: string | null
  updatedAt: string | null
  unsubscribedAt: string | null
  created: boolean
  updated: boolean
  skipped: boolean
}

interface SequenzyStartedSequence {
  id: string
  name: string
}

export interface SequenzyCreateSubscriberResponse extends ToolResponse {
  output: {
    success: boolean
    subscriber: SequenzySubscriberRecord
    sequencesStarted: SequenzyStartedSequence[]
  }
}

export interface SequenzyGetSubscriberParams extends SequenzyBaseParams {
  email: string
}

export interface SequenzySubscriberListMembership {
  id: string
  name: string
  description: string | null
  isPrivate: boolean
  subscribedAt: string | null
  unsubscribedAt: string | null
}

export interface SequenzySubscriberDetail {
  id: string
  email: string | null
  externalId: string | null
  firstName: string | null
  lastName: string | null
  timezone: string | null
  status: string
  phone: string | null
  smsStatus: string | null
  tags: string[]
  lists: SequenzySubscriberListMembership[]
  customAttributes: Record<string, unknown> | null
  createdAt: string | null
  updatedAt: string | null
  unsubscribedAt: string | null
}

export interface SequenzyGetSubscriberResponse extends ToolResponse {
  output: {
    success: boolean
    subscriber: SequenzySubscriberDetail
  }
}

export interface SequenzyTriggerEventParams extends SequenzyBaseParams {
  event: string
  email?: string
  externalId?: string
  eventId?: string
  properties?: Record<string, unknown> | string
  firstName?: string
  lastName?: string
  occurredAt?: string
}

export interface SequenzyEventSubscriber {
  id: string
  email: string | null
  externalId: string | null
  created: boolean
}

interface SequenzyTriggeredEvent {
  id: string
  name: string
  definitionCreated: boolean
}

export interface SequenzyTriggerEventResponse extends ToolResponse {
  output: {
    success: boolean
    subscriber: SequenzyEventSubscriber
    event: SequenzyTriggeredEvent
    duplicate: boolean
  }
}

export interface SequenzyTagParams extends SequenzyBaseParams {
  email: string
  tag: string
}

export interface SequenzyTagSubscriber extends SequenzyEventSubscriber {
  tags: string[]
}

export interface SequenzyAddTagResponse extends ToolResponse {
  output: {
    success: boolean
    subscriber: SequenzyTagSubscriber
    tag: {
      name: string
      created: boolean
    }
  }
}

export interface SequenzyRemoveTagResponse extends ToolResponse {
  output: {
    success: boolean
    subscriber: SequenzyTagSubscriber
    tag: {
      name: string
      removed: boolean
    }
    subscriberFound: boolean
  }
}

export const SEQUENZY_SUBSCRIBER_RECORD_PROPERTIES = {
  id: { type: 'string', description: 'Unique subscriber ID' },
  email: { type: 'string', description: 'Subscriber email address', nullable: true },
  externalId: { type: 'string', description: 'External user identifier', nullable: true },
  firstName: { type: 'string', description: 'Subscriber first name', nullable: true },
  lastName: { type: 'string', description: 'Subscriber last name', nullable: true },
  status: { type: 'string', description: 'Subscription status (e.g., active, unsubscribed)' },
  tags: {
    type: 'array',
    description: 'Tag names assigned to the subscriber',
    items: { type: 'string', description: 'Tag name' },
  },
  customAttributes: {
    type: 'json',
    description: 'Custom subscriber attributes',
    nullable: true,
  },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)', nullable: true },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)', nullable: true },
  unsubscribedAt: {
    type: 'string',
    description: 'Unsubscribe timestamp (ISO 8601), if unsubscribed',
    nullable: true,
  },
  created: { type: 'boolean', description: 'Whether a new subscriber record was created' },
  updated: { type: 'boolean', description: 'Whether an existing subscriber record was updated' },
  skipped: { type: 'boolean', description: 'Whether an existing subscriber record was skipped' },
} as const satisfies Record<string, OutputProperty>

const SEQUENZY_SUBSCRIBER_LIST_PROPERTIES = {
  id: { type: 'string', description: 'List ID' },
  name: { type: 'string', description: 'List name' },
  description: { type: 'string', description: 'List description', nullable: true },
  isPrivate: { type: 'boolean', description: 'Whether the list is hidden from preference pages' },
  subscribedAt: {
    type: 'string',
    description: 'When the subscriber joined the list (ISO 8601)',
    nullable: true,
  },
  unsubscribedAt: {
    type: 'string',
    description: 'When the subscriber left the list (ISO 8601)',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const SEQUENZY_SUBSCRIBER_DETAIL_PROPERTIES = {
  id: { type: 'string', description: 'Unique subscriber ID' },
  email: { type: 'string', description: 'Subscriber email address', nullable: true },
  externalId: { type: 'string', description: 'External user identifier', nullable: true },
  firstName: { type: 'string', description: 'Subscriber first name', nullable: true },
  lastName: { type: 'string', description: 'Subscriber last name', nullable: true },
  timezone: { type: 'string', description: 'IANA timezone identifier', nullable: true },
  status: { type: 'string', description: 'Subscription status (e.g., active, unsubscribed)' },
  phone: { type: 'string', description: 'Phone number', nullable: true },
  smsStatus: { type: 'string', description: 'SMS subscription status', nullable: true },
  tags: {
    type: 'array',
    description: 'Tag names assigned to the subscriber',
    items: { type: 'string', description: 'Tag name' },
  },
  lists: {
    type: 'array',
    description: 'Lists the subscriber belongs to',
    items: {
      type: 'object',
      description: 'List membership',
      properties: SEQUENZY_SUBSCRIBER_LIST_PROPERTIES,
    },
  },
  customAttributes: {
    type: 'json',
    description: 'Custom subscriber attributes',
    nullable: true,
  },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)', nullable: true },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)', nullable: true },
  unsubscribedAt: {
    type: 'string',
    description: 'Unsubscribe timestamp (ISO 8601), if unsubscribed',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const SEQUENZY_EVENT_SUBSCRIBER_PROPERTIES = {
  id: { type: 'string', description: 'Unique subscriber ID' },
  email: { type: 'string', description: 'Subscriber email address', nullable: true },
  externalId: { type: 'string', description: 'External user identifier', nullable: true },
  created: { type: 'boolean', description: 'Whether the subscriber was auto-created by this call' },
} as const satisfies Record<string, OutputProperty>

export const SEQUENZY_TAG_SUBSCRIBER_PROPERTIES = {
  ...SEQUENZY_EVENT_SUBSCRIBER_PROPERTIES,
  tags: {
    type: 'array',
    description: 'Current tag names on the subscriber',
    items: { type: 'string', description: 'Tag name' },
  },
} as const satisfies Record<string, OutputProperty>
