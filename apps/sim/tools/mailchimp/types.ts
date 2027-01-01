import { createHash } from 'node:crypto'
import { toBooleanFromInput } from '@sim/utils/coerce'
import { filterUndefined } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { parseJsonObjectParam, parseJsonParam } from '@/tools/shared/json-param'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Reads Mailchimp's problem-detail error bodies; registered in `tools/error-extractors.ts`. */
export const MAILCHIMP_ERROR_EXTRACTOR = ErrorExtractorId.MAILCHIMP_ERRORS

// Member/Subscriber
export interface MailchimpMember {
  id: string
  email_address: string
  unique_email_id?: string
  status: 'subscribed' | 'unsubscribed' | 'cleaned' | 'pending'
  merge_fields?: Record<string, unknown>
  interests?: Record<string, boolean>
  stats?: {
    avg_open_rate?: number
    avg_click_rate?: number
  }
  ip_signup?: string
  timestamp_signup?: string
  ip_opt?: string
  timestamp_opt?: string
  member_rating?: number
  last_changed?: string
  language?: string
  vip?: boolean
  email_client?: string
  location?: {
    latitude?: number
    longitude?: number
    gmtoff?: number
    dstoff?: number
    country_code?: string
    timezone?: string
  }
  tags?: Array<{ id: number; name: string }>
  [key: string]: unknown
}

// Audience/List
export interface MailchimpAudience {
  id: string
  name: string
  contact: {
    company: string
    address1: string
    address2?: string
    city: string
    state: string
    zip: string
    country: string
    phone?: string
  }
  permission_reminder: string
  campaign_defaults: {
    from_name: string
    from_email: string
    subject: string
    language: string
  }
  email_type_option: boolean
  stats?: {
    member_count?: number
    unsubscribe_count?: number
    cleaned_count?: number
    member_count_since_send?: number
    unsubscribe_count_since_send?: number
    cleaned_count_since_send?: number
    campaign_count?: number
    campaign_last_sent?: string
    merge_field_count?: number
    avg_sub_rate?: number
    avg_unsub_rate?: number
    target_sub_rate?: number
    open_rate?: number
    click_rate?: number
    last_sub_date?: string
    last_unsub_date?: string
  }
  date_created?: string
  list_rating?: number
  subscribe_url_short?: string
  subscribe_url_long?: string
  visibility?: string
  [key: string]: unknown
}

// Campaign
export interface MailchimpCampaign {
  id: string
  type: 'regular' | 'plaintext' | 'absplit' | 'rss' | 'variate'
  create_time?: string
  archive_url?: string
  long_archive_url?: string
  status: 'save' | 'paused' | 'schedule' | 'sending' | 'sent'
  emails_sent?: number
  send_time?: string
  content_type?: string
  recipients?: {
    list_id: string
    list_name?: string
    segment_text?: string
    recipient_count?: number
  }
  settings?: {
    subject_line?: string
    preview_text?: string
    title?: string
    from_name?: string
    reply_to?: string
    use_conversation?: boolean
    to_name?: string
    folder_id?: string
    authenticate?: boolean
    auto_footer?: boolean
    inline_css?: boolean
    auto_tweet?: boolean
    fb_comments?: boolean
    timewarp?: boolean
    template_id?: number
    drag_and_drop?: boolean
  }
  tracking?: {
    opens?: boolean
    html_clicks?: boolean
    text_clicks?: boolean
    goal_tracking?: boolean
    ecomm360?: boolean
    google_analytics?: string
    clicktale?: string
  }
  [key: string]: unknown
}

// Campaign Content
export interface MailchimpCampaignContent {
  html?: string
  plain_text?: string
  archive_html?: string
  [key: string]: unknown
}

// Campaign Report
export interface MailchimpCampaignReport {
  id: string
  campaign_title?: string
  type?: string
  emails_sent?: number
  abuse_reports?: number
  unsubscribed?: number
  send_time?: string
  bounces?: {
    hard_bounces?: number
    soft_bounces?: number
    syntax_errors?: number
  }
  forwards?: {
    forwards_count?: number
    forwards_opens?: number
  }
  opens?: {
    opens_total?: number
    unique_opens?: number
    open_rate?: number
    last_open?: string
  }
  clicks?: {
    clicks_total?: number
    unique_clicks?: number
    unique_subscriber_clicks?: number
    click_rate?: number
    last_click?: string
  }
  list_stats?: {
    sub_rate?: number
    unsub_rate?: number
    open_rate?: number
    click_rate?: number
  }
  [key: string]: unknown
}

// Automation
export interface MailchimpAutomation {
  id: string
  create_time?: string
  start_time?: string
  status: 'save' | 'paused' | 'sending'
  emails_sent?: number
  recipients?: {
    list_id: string
    list_name?: string
    segment_opts?: unknown
  }
  settings?: {
    title?: string
    from_name?: string
    reply_to?: string
    use_conversation?: boolean
    to_name?: string
    authenticate?: boolean
    auto_footer?: boolean
    inline_css?: boolean
  }
  tracking?: {
    opens?: boolean
    html_clicks?: boolean
    text_clicks?: boolean
    goal_tracking?: boolean
    ecomm360?: boolean
    google_analytics?: string
    clicktale?: string
  }
  [key: string]: unknown
}

// Segment
export interface MailchimpSegment {
  id: number
  name: string
  member_count?: number
  type: 'saved' | 'static' | 'fuzzy'
  created_at?: string
  updated_at?: string
  options?: {
    match?: 'any' | 'all'
    conditions?: Array<{
      condition_type?: string
      field?: string
      op?: string
      value?: unknown
    }>
  }
  list_id?: string
  [key: string]: unknown
}

// Template
export interface MailchimpTemplate {
  id: number
  type: string
  name: string
  drag_and_drop?: boolean
  responsive?: boolean
  category?: string
  date_created?: string
  date_edited?: string
  created_by?: string
  edited_by?: string
  active?: boolean
  folder_id?: string
  thumbnail?: string
  share_url?: string
  [key: string]: unknown
}

// Landing Page
export interface MailchimpLandingPage {
  id: string
  name: string
  title?: string
  description?: string
  template_id?: number
  status: 'draft' | 'published' | 'unpublished'
  list_id?: string
  store_id?: string
  web_id?: number
  created_at?: string
  published_at?: string
  unpublished_at?: string
  updated_at?: string
  url?: string
  tracking?: {
    opens?: boolean
    html_clicks?: boolean
    text_clicks?: boolean
    goal_tracking?: boolean
    ecomm360?: boolean
    google_analytics?: string
    clicktale?: string
  }
  [key: string]: unknown
}

// Interest Category
export interface MailchimpInterestCategory {
  list_id?: string
  id: string
  title: string
  display_order?: number
  type: 'checkboxes' | 'dropdown' | 'radio' | 'hidden'
  [key: string]: unknown
}

// Interest
export interface MailchimpInterest {
  category_id?: string
  list_id?: string
  id: string
  name: string
  subscriber_count?: string
  display_order?: number
  [key: string]: unknown
}

// Merge Field
export interface MailchimpMergeField {
  merge_id?: number
  tag: string
  name: string
  type:
    | 'text'
    | 'number'
    | 'address'
    | 'phone'
    | 'date'
    | 'url'
    | 'imageurl'
    | 'radio'
    | 'dropdown'
    | 'birthday'
    | 'zip'
  required?: boolean
  default_value?: string
  public?: boolean
  display_order?: number
  options?: {
    default_country?: number
    phone_format?: string
    date_format?: string
    choices?: string[]
    size?: number
  }
  help_text?: string
  list_id?: string
  [key: string]: unknown
}

// Batch Operation
export interface MailchimpBatchOperation {
  id: string
  status: 'pending' | 'preprocessing' | 'started' | 'finalizing' | 'finished'
  total_operations?: number
  finished_operations?: number
  errored_operations?: number
  submitted_at?: string
  completed_at?: string
  response_body_url?: string
  [key: string]: unknown
}

// Tag
export interface MailchimpTag {
  id: number
  name: string
  [key: string]: unknown
}

/** A data center like `us21`; anything else could point a request at another host. */
const DATA_CENTER = /^[a-z]+\d+$/

/**
 * The data center an API key belongs to, from its `-us21` suffix. The suffix names the API host,
 * so it must look like a data center before any URL is built from it.
 */
function extractServerPrefix(apiKey: string): string {
  const dashIndex = apiKey.lastIndexOf('-')
  const dataCenter = dashIndex > 0 ? apiKey.slice(dashIndex + 1).trim() : ''
  if (!DATA_CENTER.test(dataCenter)) {
    throw new Error(
      'Invalid Mailchimp API key format. Expected the key followed by its data center (e.g., abc123-us19)'
    )
  }
  return dataCenter
}

export function buildMailchimpUrl(apiKey: string, path: string): string {
  return `https://${extractServerPrefix(apiKey)}.api.mailchimp.com/3.0${path}`
}

/**
 * Path segment for a list member. Mailchimp identifies a member by the MD5 hash of the
 * lowercase email address, so an email is hashed; a hash or contact ID passes through encoded.
 */
export function mailchimpMemberSegment(value: string): string {
  const trimmed = String(value ?? '').trim()
  if (trimmed.includes('@')) {
    return createHash('md5').update(trimmed.toLowerCase()).digest('hex')
  }
  return safeUrlPathSegment(trimmed, 'subscriberEmail')
}

/**
 * Normalizes the tags input for the member tags endpoint, which requires `{ name, status }`
 * objects. Accepts a JSON array (or object) of tag objects or names, or a comma-separated list of
 * names kept as text; a tag without a status gets `defaultStatus`.
 */
export function buildMemberTags(
  raw: unknown,
  defaultStatus: 'active' | 'inactive'
): Array<{ name: string; status: string }> {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        throw new Error('Tags look like JSON but could not be parsed')
      }
    } else {
      parsed = trimmed.split(',')
    }
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const tags = items.flatMap((item) => {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      const name = String(item).trim()
      return name ? [{ name, status: defaultStatus }] : []
    }
    if (item && typeof item === 'object' && 'name' in item) {
      const tag = item as { name: unknown; status?: unknown }
      const name =
        typeof tag.name === 'string' || typeof tag.name === 'number' ? String(tag.name).trim() : ''
      if (!name) return []
      const status = tag.status === undefined || tag.status === '' ? defaultStatus : tag.status
      if (status !== 'active' && status !== 'inactive') {
        throw new Error(`Tag status must be "active" or "inactive", got ${JSON.stringify(status)}`)
      }
      return [{ name, status }]
    }
    return []
  })
  if (tags.length === 0) {
    throw new Error('Tags must include at least one tag name')
  }
  return tags
}

/** Optional profile fields every member write accepts (add, add-or-update, update). */
interface MailchimpMemberProfileParams {
  mergeFields?: unknown
  interests?: unknown
  language?: string
  vip?: boolean | string
  emailType?: string
}

/** The documented member profile fields, set only when given. */
export function buildMemberProfile(params: MailchimpMemberProfileParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const mergeFields = parseJsonObjectParam(params.mergeFields, 'Merge fields')
  if (mergeFields) body.merge_fields = mergeFields
  const interests = parseJsonObjectParam(params.interests, 'Interests')
  if (interests) body.interests = interests
  if (typeof params.language === 'string' && params.language.trim()) {
    body.language = params.language.trim()
  }
  const vip = toBooleanFromInput(params.vip)
  if (vip !== undefined) body.vip = vip
  if (typeof params.emailType === 'string' && params.emailType.trim()) {
    body.email_type = params.emailType.trim()
  }
  return body
}

/** A member write URL, with `skip_merge_validation` when asked for. */
export function withSkipMergeValidation(url: string, skip: boolean | string | undefined): string {
  return toBooleanFromInput(skip) ? `${url}?skip_merge_validation=true` : url
}

/**
 * Tag names for the `tags` array that adding or upserting a member accepts. That array can only
 * apply tags, so a tag marked inactive is refused rather than silently applied.
 */
export function buildMemberTagNames(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
    return undefined
  }
  const tags = buildMemberTags(raw, 'active')
  if (tags.some((tag) => tag.status === 'inactive')) {
    throw new Error('Adding a member can only apply tags; use Remove Member Tags to remove one')
  }
  return tags.map((tag) => tag.name)
}

/** Appends each set query value to a URL. */
export function withQuery(url: string, query: Record<string, unknown>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    const text = String(value).trim()
    if (text) search.append(key, text)
  }
  const queryString = search.toString()
  return queryString ? `${url}?${queryString}` : url
}

/** Optional JSON sections a campaign create or update accepts. */
interface MailchimpCampaignOptionsParams {
  campaignSettings?: unknown
  recipients?: unknown
  variateSettings?: unknown
  rssOptions?: unknown
  tracking?: unknown
}

/** The documented campaign sections that were given, parsed from JSON. */
export function buildCampaignOptions(
  params: MailchimpCampaignOptionsParams
): Record<string, unknown> {
  return filterUndefined({
    settings: parseJsonObjectParam(params.campaignSettings, 'Campaign settings'),
    recipients: parseJsonObjectParam(params.recipients, 'Recipients'),
    variate_settings: parseJsonObjectParam(params.variateSettings, 'Variate settings'),
    rss_opts: parseJsonObjectParam(params.rssOptions, 'RSS options'),
    tracking: parseJsonObjectParam(params.tracking, 'Tracking'),
  })
}

/** Optional fields a segment create or update accepts. */
interface MailchimpSegmentBodyParams {
  segmentName?: string
  segmentOptions?: unknown
  staticSegment?: unknown
}

/**
 * The segment name, conditions, and static member emails that were given. Mailchimp refuses
 * conditions together with a static list, so asking for both is refused here.
 */
export function buildSegmentBody(params: MailchimpSegmentBodyParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (params.segmentName) body.name = params.segmentName
  const options = parseJsonObjectParam(params.segmentOptions, 'Segment options')
  if (options) body.options = options
  const staticSegment = parseEmailList(params.staticSegment)
  if (staticSegment) {
    if (options) throw new Error('Use either segment options or static segment emails, not both')
    body.static_segment = staticSegment
  }
  return body
}

/**
 * Emails from a comma- or newline-separated list or a JSON array. Only an explicit `[]` is an
 * empty list, which Mailchimp reads as removing every member of a static segment.
 */
function parseEmailList(raw: unknown): string[] | undefined {
  if (typeof raw === 'string' && raw.trim() && !raw.trim().startsWith('[')) {
    const emails = raw
      .split(/[,\n]/)
      .map((email) => email.trim())
      .filter(Boolean)
    return emails.length > 0 ? emails : undefined
  }
  const parsed = parseJsonParam(raw, 'Static segment emails')
  if (parsed === undefined) return undefined
  if (!Array.isArray(parsed)) throw new Error('Static segment emails must be a list of emails')
  return parsed.map((email) => String(email).trim()).filter(Boolean)
}

/** Optional merge field settings shared by create and update. */
interface MailchimpMergeFieldBodyParams {
  mergeName?: string
  mergeTag?: string
  mergeRequired?: boolean | string
  mergePublic?: boolean | string
  defaultValue?: string
  helpText?: string
  displayOrder?: number | string
  mergeOptions?: unknown
}

/** The documented merge field settings that were given. */
export function buildMergeFieldBody(
  params: MailchimpMergeFieldBodyParams
): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (params.mergeName) body.name = params.mergeName
  if (params.mergeTag?.trim()) body.tag = params.mergeTag.trim()
  const required = toBooleanFromInput(params.mergeRequired)
  if (required !== undefined) body.required = required
  const isPublic = toBooleanFromInput(params.mergePublic)
  if (isPublic !== undefined) body.public = isPublic
  if (params.defaultValue) body.default_value = params.defaultValue
  if (params.helpText) body.help_text = params.helpText
  const displayOrder = parseIntegerParam(params.displayOrder, 'Display order')
  if (displayOrder !== undefined) body.display_order = displayOrder
  const options = parseJsonObjectParam(params.mergeOptions, 'Merge field options')
  if (options) body.options = options
  return body
}
