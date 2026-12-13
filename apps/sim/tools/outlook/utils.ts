import {
  toBooleanFromInput,
  toBooleanOrNull,
  toNumberOrNull,
  toStringOrNull,
} from '@sim/utils/coerce'
import { isPlainRecord, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type {
  CleanedOutlookAutoReplies,
  CleanedOutlookCategory,
  CleanedOutlookContact,
  CleanedOutlookFlag,
  CleanedOutlookMessage,
  CleanedOutlookRule,
  GraphDateTimeTimeZone,
  OutlookFollowupFlag,
  OutlookMessage,
  OutlookRecipient,
  OutlookRuleWriteParams,
} from '@/tools/outlook/types'
import { assertGraphNextPageUrlForCollection } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

function mapOutlookRecipients(
  recipients: OutlookRecipient[] | undefined
): Array<{ name?: string; address?: string }> {
  return (
    recipients?.map((recipient) => ({
      name: recipient.emailAddress?.name,
      address: recipient.emailAddress?.address,
    })) ?? []
  )
}

function cleanFlag(flag: OutlookFollowupFlag | undefined): CleanedOutlookFlag | null {
  if (!flag) return null
  return {
    flagStatus: flag.flagStatus ?? null,
    startDateTime: flag.startDateTime ?? null,
    dueDateTime: flag.dueDateTime ?? null,
    completedDateTime: flag.completedDateTime ?? null,
  }
}

/**
 * Maps a Graph `message` to the cleaned shape shared by the read and search tools.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/message
 */
export function cleanOutlookMessage(message: OutlookMessage): CleanedOutlookMessage {
  return {
    id: message.id,
    subject: message.subject,
    bodyPreview: message.bodyPreview,
    body: {
      contentType: message.body?.contentType,
      content: message.body?.content,
    },
    sender: {
      name: message.sender?.emailAddress?.name,
      address: message.sender?.emailAddress?.address,
    },
    from: {
      name: message.from?.emailAddress?.name,
      address: message.from?.emailAddress?.address,
    },
    toRecipients: mapOutlookRecipients(message.toRecipients),
    ccRecipients: mapOutlookRecipients(message.ccRecipients),
    bccRecipients: mapOutlookRecipients(message.bccRecipients),
    replyTo: mapOutlookRecipients(message.replyTo),
    receivedDateTime: message.receivedDateTime,
    sentDateTime: message.sentDateTime,
    hasAttachments: message.hasAttachments,
    isRead: message.isRead,
    importance: message.importance,
    internetMessageId: message.internetMessageId ?? null,
    conversationId: message.conversationId ?? null,
    parentFolderId: message.parentFolderId ?? null,
    categories: message.categories ?? [],
    flag: cleanFlag(message.flag),
    isDraft: message.isDraft ?? null,
    webLink: message.webLink ?? null,
  }
}

function parseRecipientList(value: string | undefined): OutlookRecipient[] {
  if (!value) return []
  return value
    .split(',')
    .map((email) => email.trim())
    .filter((email) => email.length > 0)
    .map((address) => ({ emailAddress: { address } }))
}

/**
 * Builds the optional `message` object for reply, replyAll, and forward actions
 * carrying extra Cc/Bcc recipients, or `null` when none were given.
 * @see https://learn.microsoft.com/en-us/graph/api/message-reply
 */
export function buildOutlookRecipientMessage(input: {
  cc?: string
  bcc?: string
}): { ccRecipients?: OutlookRecipient[]; bccRecipients?: OutlookRecipient[] } | null {
  const ccRecipients = parseRecipientList(input.cc)
  const bccRecipients = parseRecipientList(input.bcc)
  if (ccRecipients.length === 0 && bccRecipients.length === 0) return null
  return {
    ...(ccRecipients.length > 0 ? { ccRecipients } : {}),
    ...(bccRecipients.length > 0 ? { bccRecipients } : {}),
  }
}

const OUTLOOK_IMPORTANCE_VALUES = ['low', 'normal', 'high'] as const
type OutlookImportance = (typeof OUTLOOK_IMPORTANCE_VALUES)[number]

/** Lowercases an importance value; unknown values are dropped so the send still goes out. */
export function normalizeOutlookImportance(value: unknown): OutlookImportance | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return OUTLOOK_IMPORTANCE_VALUES.find((option) => option === normalized) ?? null
}

/** Authorization headers for a Graph request, plus a JSON content type when it sends a body. */
export function outlookGraphHeaders(
  accessToken: string | undefined,
  withJsonBody = false
): Record<string, string> {
  if (!accessToken) throw new Error('Access token is required')
  return {
    Authorization: `Bearer ${accessToken}`,
    ...(withJsonBody ? { 'Content-Type': 'application/json' } : {}),
  }
}

/**
 * Reads a param that must be a JSON object. Agents and block references deliver either an object
 * or its JSON text, so both are accepted; blank means "not provided".
 */
function parseOutlookJsonObject(
  value: unknown,
  label: string
): Record<string, unknown> | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(`${label} must be a JSON object`)
    }
  }
  if (!isPlainRecord(parsed)) throw new Error(`${label} must be a JSON object`)
  return parsed
}

/** Splits a comma-separated list (or passes an array through), dropping blank entries. */
export function splitOutlookList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  return items.map((item) => String(item).trim()).filter(Boolean)
}

/**
 * Maps a Graph `messageRule` to the shape the rule tools return.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/messagerule
 */
export function cleanOutlookRule(value: unknown): CleanedOutlookRule {
  const rule = toRecord(value)
  return {
    id: toStringOrNull(rule.id) ?? '',
    displayName: toStringOrNull(rule.displayName),
    sequence: toNumberOrNull(rule.sequence),
    isEnabled: toBooleanOrNull(rule.isEnabled),
    hasError: toBooleanOrNull(rule.hasError),
    isReadOnly: toBooleanOrNull(rule.isReadOnly),
    conditions: toRecordOrNull(rule.conditions),
    actions: toRecordOrNull(rule.actions),
    exceptions: toRecordOrNull(rule.exceptions),
  }
}

/**
 * Maps a Graph `contact` to the shape the contact tools return.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/contact
 */
export function cleanOutlookContact(value: unknown): CleanedOutlookContact {
  const contact = toRecord(value)
  return {
    id: toStringOrNull(contact.id) ?? '',
    displayName: toStringOrNull(contact.displayName),
    givenName: toStringOrNull(contact.givenName),
    surname: toStringOrNull(contact.surname),
    emailAddresses: toArray(contact.emailAddresses).map((entry) => {
      const email = toRecord(entry)
      return { address: toStringOrNull(email.address), name: toStringOrNull(email.name) }
    }),
    businessPhones: toArray(contact.businessPhones).flatMap((phone) =>
      typeof phone === 'string' ? [phone] : []
    ),
    mobilePhone: toStringOrNull(contact.mobilePhone),
    companyName: toStringOrNull(contact.companyName),
    jobTitle: toStringOrNull(contact.jobTitle),
  }
}

/**
 * Params shared by the create and update rule tools. Conditions, actions, and exceptions take the
 * Graph `messageRulePredicates` / `messageRuleActions` JSON as-is.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/resources/messagerulepredicates
 * @see https://learn.microsoft.com/en-us/graph/api/resources/messageruleactions
 */
export const OUTLOOK_RULE_WRITE_PARAMS = {
  displayName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Name of the rule',
  },
  sequence: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Order the rule runs in among the other rules (1 runs first)',
  },
  isEnabled: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the rule is enabled (default: true when creating)',
  },
  conditions: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'messageRulePredicates JSON, e.g. {"senderContains": ["billing@"], "subjectContains": ["invoice"]}',
  },
  actions: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'messageRuleActions JSON, e.g. {"moveToFolder": "<folderId>", "markAsRead": true, "stopProcessingRules": true}',
  },
  exceptions: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'messageRulePredicates JSON for messages the rule must skip',
  },
} as const satisfies ToolConfig<OutlookRuleWriteParams>['params']

/** Builds a `messageRule` request body from the fields that were provided. */
export function buildOutlookRuleBody(params: OutlookRuleWriteParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const displayName = params.displayName?.trim()
  if (displayName) body.displayName = displayName
  if (params.sequence !== undefined && params.sequence !== null && String(params.sequence) !== '') {
    const sequence = Number(params.sequence)
    if (!Number.isInteger(sequence)) throw new Error('sequence must be a whole number')
    body.sequence = sequence
  }
  const isEnabled = toBooleanFromInput(params.isEnabled)
  if (isEnabled !== undefined) body.isEnabled = isEnabled
  for (const key of ['conditions', 'actions', 'exceptions'] as const) {
    const value = parseOutlookJsonObject(params[key], key)
    if (value) body[key] = value
  }
  return body
}

/**
 * Maps a Graph `outlookCategory` to the shape the category tools return.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/outlookcategory
 */
export function cleanOutlookCategory(value: unknown): CleanedOutlookCategory {
  const category = toRecord(value)
  return {
    id: toStringOrNull(category.id) ?? '',
    displayName: toStringOrNull(category.displayName),
    color: toStringOrNull(category.color),
  }
}

function toDateTimeTimeZone(value: unknown): GraphDateTimeTimeZone | null {
  const record = toRecord(value)
  const dateTime = toStringOrNull(record.dateTime)
  if (!dateTime) return null
  return { dateTime, timeZone: toStringOrNull(record.timeZone) ?? undefined }
}

/**
 * Maps a Graph `automaticRepliesSetting` to the shape the auto-reply tools return.
 * @see https://learn.microsoft.com/en-us/graph/api/resources/automaticrepliessetting
 */
export function cleanOutlookAutoReplies(value: unknown): CleanedOutlookAutoReplies {
  const setting = toRecord(value)
  return {
    status: toStringOrNull(setting.status),
    externalAudience: toStringOrNull(setting.externalAudience),
    internalReplyMessage: toStringOrNull(setting.internalReplyMessage),
    externalReplyMessage: toStringOrNull(setting.externalReplyMessage),
    scheduledStartDateTime: toDateTimeTimeZone(setting.scheduledStartDateTime),
    scheduledEndDateTime: toDateTimeTimeZone(setting.scheduledEndDateTime),
  }
}

/**
 * Checks that a page token continues the same message listing: a folder's messages when `folder`
 * is set, otherwise the whole mailbox, and a search continuation (Graph's links keep `$search`)
 * only for search. Graph may rewrite `/me` in its links, so only the folder segment is compared.
 */
export function assertOutlookMessagesContinuation(
  pageToken: string,
  listing: { folder?: string; search: boolean }
): string {
  const url = assertGraphNextPageUrlForCollection(pageToken, ['messages'])
  const parsed = new URL(url)
  const path = decodeURIComponent(parsed.pathname).toLowerCase()
  const expectedFolder = listing.folder?.trim().toLowerCase()
  const isSearch = parsed.searchParams.has('$search')
  const continuesListing = expectedFolder
    ? path.includes(`/mailfolders/${expectedFolder}/`) ||
      path.includes(`/mailfolders('${expectedFolder}')/`)
    : !path.includes('/mailfolders')
  if (!continuesListing || isSearch !== listing.search) {
    throw new Error(
      'This page token belongs to a different listing. Clear the page token when changing the folder or operation.'
    )
  }
  return url
}
