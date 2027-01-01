import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import type { KlaviyoConsentProfile, KlaviyoProfileWriteParams } from '@/tools/klaviyo/types'
import { parseJsonObjectParam, parseJsonParam } from '@/tools/shared/json-param'
import type { ToolRetryConfig } from '@/tools/types'

/**
 * Host of every private-key Klaviyo endpoint.
 * @see https://developers.klaviyo.com/en/reference/api_overview
 */
const KLAVIYO_API_BASE = 'https://a.klaviyo.com/api'

/**
 * The dated API revision every request pins in its `revision` header, so a later Klaviyo
 * release cannot change a response shape under a saved workflow.
 * @see https://developers.klaviyo.com/en/docs/api_versioning_and_deprecation_policy
 */
const KLAVIYO_API_REVISION = '2026-10-15'

/** Every Klaviyo tool runs on the saved Klaviyo private API key. */
export const KLAVIYO_OAUTH = {
  required: true,
  provider: 'klaviyo',
  credentialKind: 'service-account',
} as const

/**
 * Private-key auth, the pinned revision, and the JSON:API media type Klaviyo requires. An Agent
 * tool with no credential has no key.
 */
export function klaviyoHeaders(accessToken: string | undefined): Record<string, string> {
  const apiKey = accessToken?.trim()
  if (!apiKey) throw new UserFailure('Select a Klaviyo credential to run this tool')
  return {
    Authorization: `Klaviyo-API-Key ${apiKey}`,
    revision: KLAVIYO_API_REVISION,
    Accept: 'application/vnd.api+json',
    'Content-Type': 'application/vnd.api+json',
  }
}

const KLAVIYO_READ_RETRY: ToolRetryConfig = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
}

/** A read, safe to repeat after a 429 (honoring `Retry-After`) or a 5xx. */
export const KLAVIYO_READ = {
  method: 'GET',
  headers: (params: { accessToken?: string }) => klaviyoHeaders(params.accessToken),
  retry: KLAVIYO_READ_RETRY,
} as const

type QueryValue = string | number | boolean | null | undefined

/** Builds a Klaviyo URL from an already-encoded path and optional query values; empty values are left out. */
export function klaviyoUrl(path: string, query: Record<string, QueryValue> = {}): string {
  const url = new URL(`${KLAVIYO_API_BASE}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    const text = typeof value === 'string' ? value.trim() : String(value)
    if (text) url.searchParams.set(key, text)
  }
  return url.toString()
}

/**
 * The `page[cursor]` value of a response's `links.next` URL, or null on the last page.
 * @see https://developers.klaviyo.com/en/reference/api_overview#pagination
 */
function klaviyoNextCursor(body: unknown): string | null {
  const next = toStringOrNull(toRecord(toRecord(body).links).next)
  if (!next) return null
  try {
    return new URL(next).searchParams.get('page[cursor]')
  } catch {
    return null
  }
}

/**
 * Normalizes a list given as an array, a JSON array string, or a comma- or newline-separated
 * string into trimmed, non-empty strings.
 */
export function parseKlaviyoList(value: unknown): string[] {
  if (value === undefined || value === null) return []
  let items: unknown[]
  if (Array.isArray(value)) {
    items = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('[')) {
      try {
        items = toArray(JSON.parse(trimmed))
      } catch {
        throw new Error('Expected a JSON array or a comma-separated list')
      }
    } else {
      items = trimmed.split(/[,\n]/)
    }
  } else {
    items = [value]
  }
  return items
    .map((item) => (typeof item === 'number' ? String(item) : typeof item === 'string' ? item : ''))
    .map((item) => item.trim())
    .filter(Boolean)
}

/** Like {@link parseKlaviyoList}, but throws when no value remains or more than `max` do. */
export function requireKlaviyoList(value: unknown, name: string, max: number): string[] {
  const items = parseKlaviyoList(value)
  if (items.length === 0) throw new Error(`${name} must contain at least one value`)
  if (items.length > max) throw new Error(`${name} accepts at most ${max} values per request`)
  return items
}

/** A trimmed string param, or undefined when it is empty or not text. */
export function klaviyoOptionalText(value: unknown): string | undefined {
  return klaviyoTrimmed(value) || undefined
}

/**
 * The writable profile attributes shared by Create Profile, Update Profile, and Create or Update
 * Profile, with only the values the caller set.
 * @see https://developers.klaviyo.com/en/reference/create_profile
 */
export function buildKlaviyoProfileAttributes(
  params: KlaviyoProfileWriteParams
): Record<string, unknown> {
  const attributes: Record<string, unknown> = {}
  const strings: Array<[keyof KlaviyoProfileWriteParams, string]> = [
    ['email', 'email'],
    ['phoneNumber', 'phone_number'],
    ['externalId', 'external_id'],
    ['firstName', 'first_name'],
    ['lastName', 'last_name'],
    ['organization', 'organization'],
    ['locale', 'locale'],
    ['title', 'title'],
    ['image', 'image'],
  ]
  for (const [param, field] of strings) {
    const value = klaviyoOptionalText(params[param])
    if (value !== undefined) attributes[field] = value
  }
  const location = parseJsonObjectParam(params.location, 'location')
  if (location) attributes.location = location
  const properties = parseJsonObjectParam(params.properties, 'properties')
  if (properties) attributes.properties = properties
  return attributes
}

/** The `additional-fields[profile]` values to request, as a comma-separated list. */
export function klaviyoProfileAdditionalFields(value: unknown): string | undefined {
  const fields = parseKlaviyoList(value)
  return fields.length > 0 ? fields.join(',') : undefined
}

function relatedId(relationships: Record<string, unknown>, name: string): string | null {
  return toStringOrNull(toRecord(toRecord(relationships[name]).data).id)
}

function relatedIds(relationships: Record<string, unknown>, name: string): string[] {
  return toArray(toRecord(relationships[name]).data)
    .map((item) => toStringOrNull(toRecord(item).id))
    .filter((id): id is string => id !== null)
}

/** Maps a Klaviyo `profile` resource. */
export function mapKlaviyoProfile(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    email: toStringOrNull(a.email),
    phoneNumber: toStringOrNull(a.phone_number),
    externalId: toStringOrNull(a.external_id),
    firstName: toStringOrNull(a.first_name),
    lastName: toStringOrNull(a.last_name),
    organization: toStringOrNull(a.organization),
    locale: toStringOrNull(a.locale),
    title: toStringOrNull(a.title),
    image: toStringOrNull(a.image),
    created: toStringOrNull(a.created),
    updated: toStringOrNull(a.updated),
    lastEventDate: toStringOrNull(a.last_event_date),
    location: toRecordOrNull(a.location),
    properties: toRecordOrNull(a.properties),
    subscriptions: toRecordOrNull(a.subscriptions),
    predictiveAnalytics: toRecordOrNull(a.predictive_analytics),
    hashedEmail: toStringOrNull(a.hashed_email),
    hashedPhoneNumber: toStringOrNull(a.hashed_phone_number),
  }
}

/** Maps a profile returned by a list or segment membership endpoint, which adds `joined_group_at`. */
export function mapKlaviyoMemberProfile(resource: unknown) {
  return {
    ...mapKlaviyoProfile(resource),
    joinedGroupAt: toStringOrNull(toRecord(toRecord(resource).attributes).joined_group_at),
  }
}

/** Maps a Klaviyo `list` resource. `profile_count` is present only when requested. */
export function mapKlaviyoList(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    name: toStringOrNull(a.name),
    created: toStringOrNull(a.created),
    updated: toStringOrNull(a.updated),
    optInProcess: toStringOrNull(a.opt_in_process),
    profileCount: toNumberOrNull(a.profile_count),
  }
}

/** Maps a Klaviyo `segment` resource. `profile_count` is present only when requested. */
export function mapKlaviyoSegment(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    name: toStringOrNull(a.name),
    definition: toRecordOrNull(a.definition),
    created: toStringOrNull(a.created),
    updated: toStringOrNull(a.updated),
    isActive: toBooleanOrNull(a.is_active),
    isProcessing: toBooleanOrNull(a.is_processing),
    isStarred: toBooleanOrNull(a.is_starred),
    profileCount: toNumberOrNull(a.profile_count),
  }
}

/** Maps a Klaviyo `event` resource with the IDs of its profile and metric. */
export function mapKlaviyoEvent(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  const relationships = toRecord(record.relationships)
  return {
    id: toStringOrNull(record.id),
    timestamp: toNumberOrNull(a.timestamp),
    datetime: toStringOrNull(a.datetime),
    uuid: toStringOrNull(a.uuid),
    eventProperties: toRecordOrNull(a.event_properties),
    metricId: relatedId(relationships, 'metric'),
    profileId: relatedId(relationships, 'profile'),
  }
}

/** Maps a Klaviyo `metric` resource. */
export function mapKlaviyoMetric(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    name: toStringOrNull(a.name),
    metricType: toStringOrNull(a.metric_type),
    created: toStringOrNull(a.created),
    updated: toStringOrNull(a.updated),
    integration: toRecordOrNull(a.integration),
  }
}

/** Maps a Klaviyo `campaign` resource, whose settings sit under `attributes.definition`. */
export function mapKlaviyoCampaign(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  const definition = toRecord(a.definition)
  const relationships = toRecord(record.relationships)
  return {
    id: toStringOrNull(record.id),
    name: toStringOrNull(definition.name),
    builder: toStringOrNull(definition.builder),
    archived: toBooleanOrNull(definition.archived),
    color: toStringOrNull(definition.color),
    description: toStringOrNull(definition.description),
    sendSettings: toRecordOrNull(definition.send_settings),
    createdAt: toStringOrNull(a.created_at),
    updatedAt: toStringOrNull(a.updated_at),
    messageIds: relatedIds(relationships, 'campaign-messages'),
    audienceIds: relatedIds(relationships, 'campaign-audiences'),
    tagIds: relatedIds(relationships, 'tags'),
  }
}

/** Maps a Klaviyo `flow` resource. `definition` is present only when requested. */
export function mapKlaviyoFlow(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    name: toStringOrNull(a.name),
    status: toStringOrNull(a.status),
    archived: toBooleanOrNull(a.archived),
    created: toStringOrNull(a.created),
    updated: toStringOrNull(a.updated),
    triggerType: toStringOrNull(a.trigger_type),
    definition: toRecordOrNull(a.definition),
  }
}

/** Maps a Klaviyo `template` resource. `definition` is present only when requested. */
export function mapKlaviyoTemplate(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    name: toStringOrNull(a.name),
    editorType: toStringOrNull(a.editor_type),
    html: toStringOrNull(a.html),
    text: toStringOrNull(a.text),
    amp: toStringOrNull(a.amp),
    created: toStringOrNull(a.created),
    updated: toStringOrNull(a.updated),
    screenshotUrl: toStringOrNull(a.screenshot_url),
    definition: toRecordOrNull(a.definition),
  }
}

/** Maps a Klaviyo `catalog-item` resource. */
export function mapKlaviyoCatalogItem(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    externalId: toStringOrNull(a.external_id),
    title: toStringOrNull(a.title),
    description: toStringOrNull(a.description),
    price: toNumberOrNull(a.price),
    url: toStringOrNull(a.url),
    imageFullUrl: toStringOrNull(a.image_full_url),
    imageThumbnailUrl: toStringOrNull(a.image_thumbnail_url),
    images: toArray(a.images).filter((image): image is string => typeof image === 'string'),
    customMetadata: toRecordOrNull(a.custom_metadata),
    published: toBooleanOrNull(a.published),
    created: toStringOrNull(a.created),
    updated: toStringOrNull(a.updated),
  }
}

/** Maps a profile suppression bulk job (`profile-suppression-bulk-create-job` or `-delete-job`). */
export function mapKlaviyoBulkJob(resource: unknown) {
  const record = toRecord(resource)
  const a = toRecord(record.attributes)
  return {
    id: toStringOrNull(record.id),
    status: toStringOrNull(a.status),
    createdAt: toStringOrNull(a.created_at),
    totalCount: toNumberOrNull(a.total_count),
    completedCount: toNumberOrNull(a.completed_count),
    completedAt: toStringOrNull(a.completed_at),
    skippedCount: toNumberOrNull(a.skipped_count),
  }
}

/** Reads the top-level `data` resource of a JSON:API response. */
export async function readKlaviyoData(response: Response): Promise<unknown> {
  return toRecord(await response.json()).data
}

/** Reads a JSON:API collection: its resources and the cursor of the next page. */
export async function readKlaviyoPage(
  response: Response
): Promise<{ items: unknown[]; nextCursor: string | null }> {
  const body = await response.json()
  return { items: toArray(toRecord(body).data), nextCursor: klaviyoNextCursor(body) }
}

/** Consent channels a subscribe or unsubscribe request can change. */
const KLAVIYO_CONSENT_CHANNELS = ['email_marketing', 'sms_marketing', 'sms_transactional'] as const

type KlaviyoConsentChannel = (typeof KLAVIYO_CONSENT_CHANNELS)[number]

/**
 * The profiles a subscribe or unsubscribe request names: the `profiles` array when given,
 * otherwise the single email, phone number, and profile ID.
 */
export function klaviyoConsentProfiles(params: {
  email?: unknown
  phoneNumber?: unknown
  profileId?: unknown
  profiles?: unknown
}): KlaviyoConsentProfile[] {
  const parsed = parseJsonParam(params.profiles, 'profiles') ?? [
    { email: params.email, phoneNumber: params.phoneNumber, id: params.profileId },
  ]
  if (!Array.isArray(parsed)) {
    throw new Error('profiles must be a JSON array of objects with email, phoneNumber, or id')
  }
  const profiles = parsed.map((entry) => {
    const record = toRecord(entry)
    return {
      email: klaviyoOptionalText(record.email),
      phoneNumber: klaviyoOptionalText(record.phoneNumber ?? record.phone_number),
      id: klaviyoOptionalText(record.id),
    }
  })
  if (profiles.length === 0 || profiles.some((p) => !p.email && !p.phoneNumber)) {
    throw new Error(
      'Each profile needs an email or a phone number; a profile ID alone is not enough'
    )
  }
  return profiles
}

/**
 * The channels to change for one profile: the ones named, or by default email marketing when it
 * has an email and SMS marketing when it has a phone number.
 */
function klaviyoConsentChannels(
  value: unknown,
  profile: KlaviyoConsentProfile
): KlaviyoConsentChannel[] {
  const named = parseKlaviyoList(value).map((channel) => channel.toLowerCase())
  if (named.length > 0) {
    const unknown = named.filter(
      (channel) => !(KLAVIYO_CONSENT_CHANNELS as readonly string[]).includes(channel)
    )
    if (unknown.length > 0) {
      throw new Error(
        `Unknown channel ${unknown.join(', ')}; use ${KLAVIYO_CONSENT_CHANNELS.join(', ')}`
      )
    }
    const channels = [...new Set(named)] as KlaviyoConsentChannel[]
    if (channels.includes('email_marketing') && !profile.email) {
      throw new Error('The email_marketing channel needs an email address for every profile')
    }
    if (channels.some((channel) => channel !== 'email_marketing') && !profile.phoneNumber) {
      throw new Error('SMS channels need a phone number for every profile')
    }
    return channels
  }
  const defaults: KlaviyoConsentChannel[] = []
  if (profile.email) defaults.push('email_marketing')
  if (profile.phoneNumber) defaults.push('sms_marketing')
  if (defaults.length === 0) {
    throw new Error('Set channels, or give an email or phone number to choose them by default')
  }
  return defaults
}

/**
 * The `subscriptions` object of one profile in a bulk subscribe or unsubscribe job, setting
 * `consent` on each channel.
 * @see https://developers.klaviyo.com/en/reference/bulk_subscribe_profiles
 */
function klaviyoSubscriptions(
  channels: KlaviyoConsentChannel[],
  consent: Record<string, unknown>
): Record<string, unknown> {
  const subscriptions: Record<string, Record<string, unknown>> = {}
  for (const channel of channels) {
    const [medium, kind] =
      channel === 'email_marketing'
        ? ['email', 'marketing']
        : channel === 'sms_marketing'
          ? ['sms', 'marketing']
          : ['sms', 'transactional']
    subscriptions[medium] = { ...subscriptions[medium], [kind]: { ...consent } }
  }
  return subscriptions
}

/** The optional `relationships.list` of a bulk job. */
export function klaviyoListRelationship(listId: unknown): Record<string, unknown> | undefined {
  const id = klaviyoOptionalText(listId)
  return id ? { list: { data: { type: 'list', id } } } : undefined
}

/**
 * The `profiles.data` entries of a bulk subscribe or unsubscribe job, setting `consent` on each
 * profile's channels, so a profile with only an email is never given an SMS subscription.
 */
export function klaviyoConsentProfileEntries(
  profiles: KlaviyoConsentProfile[],
  channels: unknown,
  consent: Record<string, unknown>
): Record<string, unknown>[] {
  return profiles.map((profile) => ({
    type: 'profile',
    ...(profile.id ? { id: profile.id } : {}),
    attributes: {
      ...(profile.email ? { email: profile.email } : {}),
      ...(profile.phoneNumber ? { phone_number: profile.phoneNumber } : {}),
      subscriptions: klaviyoSubscriptions(klaviyoConsentChannels(channels, profile), consent),
    },
  }))
}

/** Bulk suppress and unsuppress accept at most 100 email addresses per call. */
const MAX_SUPPRESSION_EMAILS = 100

/**
 * The body of a bulk suppress or unsuppress job: email addresses, a list, and/or a segment.
 * @see https://developers.klaviyo.com/en/reference/bulk_suppress_profiles
 */
export function buildKlaviyoSuppressionJob(
  type: 'profile-suppression-bulk-create-job' | 'profile-suppression-bulk-delete-job',
  params: { emails?: unknown; listId?: unknown; segmentId?: unknown }
): Record<string, unknown> {
  const emails = parseKlaviyoList(params.emails)
  if (emails.length > MAX_SUPPRESSION_EMAILS) {
    throw new Error(`emails accepts at most ${MAX_SUPPRESSION_EMAILS} addresses per request`)
  }
  const listId = klaviyoOptionalText(params.listId)
  const segmentId = klaviyoOptionalText(params.segmentId)
  const sources = [emails.length > 0, Boolean(listId), Boolean(segmentId)].filter(Boolean).length
  if (sources !== 1) {
    throw new Error('Give exactly one of: email addresses, a list ID, or a segment ID')
  }
  const relationships: Record<string, unknown> = {}
  if (listId) relationships.list = { data: { type: 'list', id: listId } }
  if (segmentId) relationships.segment = { data: { type: 'segment', id: segmentId } }
  return {
    data: {
      type,
      attributes:
        emails.length > 0
          ? {
              profiles: {
                data: emails.map((email) => ({ type: 'profile', attributes: { email } })),
              },
            }
          : {},
      ...(Object.keys(relationships).length > 0 ? { relationships } : {}),
    },
  }
}

/** A trimmed string param (an ID or name); a number from an agent call becomes its string. */
export function klaviyoTrimmed(value: unknown): string {
  return (typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '').trim()
}

/**
 * The optional `html`, `text`, `amp`, and `definition` attributes of a template create or update.
 * HTML is sent as given, since whitespace can matter in markup.
 * @see https://developers.klaviyo.com/en/reference/create_template
 */
export function buildKlaviyoTemplateAttributes(params: {
  html?: unknown
  text?: unknown
  amp?: unknown
  definition?: unknown
}): Record<string, unknown> {
  const attributes: Record<string, unknown> = {}
  for (const key of ['html', 'text', 'amp'] as const) {
    const value = params[key]
    if (typeof value === 'string' && value.trim()) attributes[key] = value
  }
  const definition = parseJsonObjectParam(params.definition, 'definition')
  if (definition) attributes.definition = definition
  return attributes
}

/**
 * The optional catalog item attributes and category relationship shared by create and update.
 * @see https://developers.klaviyo.com/en/reference/create_catalog_item
 */
export function buildKlaviyoCatalogItem(params: {
  title?: unknown
  description?: unknown
  url?: unknown
  price?: unknown
  imageFullUrl?: unknown
  imageThumbnailUrl?: unknown
  images?: unknown
  customMetadata?: unknown
  published?: unknown
  categoryIds?: unknown
}): { attributes: Record<string, unknown>; relationships?: Record<string, unknown> } {
  const attributes: Record<string, unknown> = {}
  const strings: Array<[keyof typeof params, string]> = [
    ['title', 'title'],
    ['description', 'description'],
    ['url', 'url'],
    ['imageFullUrl', 'image_full_url'],
    ['imageThumbnailUrl', 'image_thumbnail_url'],
  ]
  for (const [param, field] of strings) {
    const value = klaviyoOptionalText(params[param])
    if (value !== undefined) attributes[field] = value
  }
  if (typeof params.price === 'number') attributes.price = params.price
  const images = parseKlaviyoList(params.images)
  const clearsImages =
    Array.isArray(params.images) ||
    (typeof params.images === 'string' && params.images.trim() === '[]')
  if (images.length > 0 || clearsImages) attributes.images = images
  const customMetadata = parseJsonObjectParam(params.customMetadata, 'customMetadata')
  if (customMetadata) attributes.custom_metadata = customMetadata
  if (typeof params.published === 'boolean') attributes.published = params.published
  const categoryIds = parseKlaviyoList(params.categoryIds)
  return categoryIds.length > 0
    ? {
        attributes,
        relationships: {
          categories: { data: categoryIds.map((id) => ({ type: 'catalog-category', id })) },
        },
      }
    : { attributes }
}
