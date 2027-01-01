import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { normalizeHttpBaseUrl, refuseUnsafeTypedUrl } from '@/lib/core/security/input-validation'
import { readJsonObject } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'

/** Default Famulor Platform API v1 base URL (white-label tenants use their own domain + /api/v1). */
const FAMULOR_DEFAULT_BASE_URL = 'https://app.famulor.io/api/v1'

/** Hidden params the executor fills from the selected Famulor credential. */
export const FAMULOR_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Famulor API key resolved from the saved Famulor credential',
  },
  domain: {
    type: 'string',
    required: false,
    visibility: 'hidden',
    description: 'Famulor API base URL bound to the selected Famulor credential',
  },
} as const satisfies ToolConfig['params']

/** The base URL picks the host the API key is sent to, so only the credential may supply it. */
export const FAMULOR_OAUTH = {
  required: true,
  provider: 'famulor',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
} as const

/** Only reads are sent again when Famulor throttles or is briefly unavailable. */
export const FAMULOR_READ_RETRY: ToolRetryConfig = {
  enabled: true,
  maxRetries: 2,
  initialDelayMs: 1000,
  maxDelayMs: 10_000,
  retryIdempotentOnly: true,
}

export const FAMULOR_PAGINATION_OUTPUT = {
  type: 'object',
  description: 'Page position',
  properties: {
    limit: { type: 'number', description: 'Page size', nullable: true },
    offset: { type: 'number', description: 'Number of items skipped', nullable: true },
    total: { type: 'number', description: 'Total number of matching items', nullable: true },
  },
} as const satisfies OutputProperty

/**
 * Normalizes a Famulor API base URL to `https://<host>/api/v1`. Blank means the hosted platform.
 * Accepts a bare domain, an origin, or a URL that already ends in `/api/v1`.
 */
export function normalizeFamulorBaseUrl(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return FAMULOR_DEFAULT_BASE_URL
  const base = normalizeHttpBaseUrl(refuseUnsafeTypedUrl(trimmed))
  const url = new URL(base)
  if (url.protocol !== 'https:') throw new Error('Famulor API base URL must use HTTPS')
  if (url.hostname === 'famulor.de' || url.hostname.endsWith('.famulor.de')) {
    throw new Error(
      'app.famulor.de is the legacy Famulor 1.0 API. Use https://app.famulor.io/api/v1 or your white-label domain.'
    )
  }
  const path = url.pathname.replace(/\/+$/, '')
  return path.endsWith('/api/v1') ? `${url.origin}${path}` : `${url.origin}${path}/api/v1`
}

type QueryValue = string | number | boolean | undefined | null

/** Builds a URL on the credential's Famulor API base, skipping blank query values. */
export function famulorUrl(
  params: { domain?: string | null },
  path: string,
  query: Record<string, QueryValue> = {}
): string {
  const url = new URL(`${normalizeFamulorBaseUrl(params.domain)}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    url.searchParams.set(key, String(value))
  }
  return url.toString()
}

export function famulorHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  }
}

export function famulorJsonHeaders(accessToken: string): Record<string, string> {
  return { ...famulorHeaders(accessToken), 'Content-Type': 'application/json' }
}

/** Reads an optional boolean that may arrive as a dropdown string. Blank means unset. */
export function parseFamulorBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'true') return true
    if (text === 'false') return false
  }
  throw new Error(`${label} must be true or false`)
}

/** Reads an optional integer within bounds. Blank means unset. */
export function parseFamulorInteger(
  value: unknown,
  label: string,
  bounds: { min?: number; max?: number } = {}
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(parsed)) throw new Error(`${label} must be a whole number`)
  if (bounds.min !== undefined && parsed < bounds.min) {
    throw new Error(`${label} must be at least ${bounds.min}`)
  }
  if (bounds.max !== undefined && parsed > bounds.max) {
    throw new Error(`${label} must be at most ${bounds.max}`)
  }
  return parsed
}

/** Reads an optional non-blank string. */
export function optionalText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  return text === '' ? undefined : text
}

/** Reads a JSON object param (object or JSON text). Blank is undefined. */
export function parseFamulorJsonObject(value: unknown, label: string) {
  return readJsonObject(value, `${label} must be a JSON object`)
}

/** Reads a list of strings from an array, a JSON array, or comma-separated text. */
export function parseFamulorStringList(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const entries = toArray(
    readListEntries(value, `${label} must be a comma-separated list or JSON array`)
  )
  const list = entries.map((entry) => String(entry).trim()).filter(Boolean)
  return list.length > 0 ? list : undefined
}

/** Reads the `meta.pagination` of a Famulor list response. */
export function mapFamulorPagination(body: Record<string, unknown>) {
  const pagination = toRecord(toRecord(body.meta).pagination)
  return {
    limit: toNumberOrNull(pagination.limit),
    offset: toNumberOrNull(pagination.offset),
    total: toNumberOrNull(pagination.total),
  }
}

const strings = (value: unknown): string[] => toArray(value).map(String)

/** Useful fields of a Famulor assistant configuration. */
export function mapFamulorAssistant(value: unknown) {
  const a = toRecord(value)
  return {
    id: toStringOrNull(a.id),
    name: toStringOrNull(a.name),
    tags: strings(a.tags),
    isActive: toBooleanOrNull(a.is_active),
    mode: toStringOrNull(a.mode),
    systemPrompt: toStringOrNull(a.system_prompt),
    firstMessage: toStringOrNull(a.first_message),
    primaryLanguage: toStringOrNull(a.primary_language),
    timezone: toStringOrNull(a.timezone),
    outboundPhoneNumberId: toStringOrNull(a.outbound_phone_number_id),
    knowledgebaseId: toStringOrNull(a.knowledgebase_id),
    recordingEnabled: toBooleanOrNull(a.recording_enabled),
    maxCallDurationSec: toNumberOrNull(a.max_call_duration_sec),
    complianceStatus: toStringOrNull(a.compliance_status),
    variables: toArray(a.variables),
    createdAt: toStringOrNull(a.created_at),
    updatedAt: toStringOrNull(a.updated_at),
  }
}

export const FAMULOR_ASSISTANT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Assistant ID', nullable: true },
  name: { type: 'string', description: 'Assistant name', nullable: true },
  tags: { type: 'array', description: 'Workspace tags', items: { type: 'string' } },
  isActive: {
    type: 'boolean',
    description: 'Whether the assistant can receive or place calls',
    nullable: true,
  },
  mode: {
    type: 'string',
    description: 'Assistant engine: pipeline, realtime, half_cascade, or translation',
    nullable: true,
  },
  systemPrompt: { type: 'string', description: 'System prompt', nullable: true },
  firstMessage: { type: 'string', description: 'Greeting message', nullable: true },
  primaryLanguage: { type: 'string', description: 'Primary language', nullable: true },
  timezone: { type: 'string', description: 'Assistant time zone', nullable: true },
  outboundPhoneNumberId: {
    type: 'string',
    description: 'Phone number assigned for outbound calls',
    nullable: true,
  },
  knowledgebaseId: { type: 'string', description: 'Attached knowledge base', nullable: true },
  recordingEnabled: { type: 'boolean', description: 'Whether calls are recorded', nullable: true },
  maxCallDurationSec: {
    type: 'number',
    description: 'Maximum call duration in seconds, null when unlimited',
    nullable: true,
  },
  complianceStatus: { type: 'string', description: 'Latest compliance status', nullable: true },
  variables: { type: 'array', description: 'Assistant variables', items: { type: 'json' } },
  createdAt: { type: 'string', description: 'Creation time', nullable: true },
  updatedAt: { type: 'string', description: 'Last update time', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** Fields shared by call list items, call details, and a newly started call. */
export function mapFamulorCall(value: unknown) {
  const c = toRecord(value)
  return {
    id: toStringOrNull(c.id),
    assistantId: toStringOrNull(c.assistant_id),
    phoneNumberId: toStringOrNull(c.phone_number_id),
    direction: toStringOrNull(c.direction),
    fromNumber: toStringOrNull(c.from_number),
    toNumber: toStringOrNull(c.to_number),
    status: toStringOrNull(c.status),
    failure: c.failure ? toRecord(c.failure) : null,
    startedAt: toStringOrNull(c.started_at),
    answeredAt: toStringOrNull(c.answered_at),
    endedAt: toStringOrNull(c.ended_at),
    durationSec: toNumberOrNull(c.duration_sec),
    summary: toStringOrNull(c.summary),
    sentiment: toStringOrNull(c.sentiment),
    success: toBooleanOrNull(c.success),
    analysis: c.analysis ? toRecord(c.analysis) : null,
    amdResult: toStringOrNull(c.amd_result),
    leadId: toStringOrNull(c.lead_id),
    qaScore: toNumberOrNull(c.qa_score),
    qaPassed: toBooleanOrNull(c.qa_passed),
    metadata: toRecord(c.metadata),
    createdAt: toStringOrNull(c.created_at),
    updatedAt: toStringOrNull(c.updated_at),
  }
}

export const FAMULOR_CALL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Call ID', nullable: true },
  assistantId: { type: 'string', description: 'Assistant that handled the call', nullable: true },
  phoneNumberId: { type: 'string', description: 'Phone number used', nullable: true },
  direction: { type: 'string', description: 'inbound, outbound, or web', nullable: true },
  fromNumber: { type: 'string', description: 'Caller number', nullable: true },
  toNumber: { type: 'string', description: 'Called number', nullable: true },
  status: {
    type: 'string',
    description: 'queued, ringing, in_progress, completed, failed, no_answer, or busy',
    nullable: true,
  },
  failure: {
    type: 'json',
    description: 'Provider-neutral failure guidance {domain, code, message, retryable, action}',
    nullable: true,
  },
  startedAt: { type: 'string', description: 'Start time', nullable: true },
  answeredAt: { type: 'string', description: 'Answer time', nullable: true },
  endedAt: { type: 'string', description: 'End time', nullable: true },
  durationSec: { type: 'number', description: 'Call duration in seconds', nullable: true },
  summary: { type: 'string', description: 'AI post-call summary', nullable: true },
  sentiment: { type: 'string', description: 'positive, neutral, or negative', nullable: true },
  success: { type: 'boolean', description: 'Post-call success verdict', nullable: true },
  analysis: { type: 'json', description: 'Post-call analysis result', nullable: true },
  amdResult: { type: 'string', description: 'Answering-machine detection result', nullable: true },
  leadId: { type: 'string', description: 'Campaign lead of the call', nullable: true },
  qaScore: { type: 'number', description: 'QA score 0-100', nullable: true },
  qaPassed: { type: 'boolean', description: 'Whether the call passed QA', nullable: true },
  metadata: { type: 'json', description: 'Call metadata, such as campaign_id and lead_id' },
  createdAt: { type: 'string', description: 'Creation time', nullable: true },
  updatedAt: { type: 'string', description: 'Last update time', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** Maps a Famulor campaign. */
export function mapFamulorCampaign(value: unknown) {
  const c = toRecord(value)
  return {
    id: toStringOrNull(c.id),
    name: toStringOrNull(c.name),
    status: toStringOrNull(c.status),
    channel: toStringOrNull(c.channel),
    assistantId: toStringOrNull(c.assistant_id),
    scheduledStartAt: toStringOrNull(c.scheduled_start_at),
    concurrency: toNumberOrNull(c.concurrency),
    retryMax: toNumberOrNull(c.retry_max),
    retryDelayMinutes: toNumberOrNull(c.retry_delay_minutes),
    callingWindows: toRecord(c.calling_windows),
    timezone: toStringOrNull(c.timezone),
    startedAt: toStringOrNull(c.started_at),
    completedAt: toStringOrNull(c.completed_at),
    totalLeads: toNumberOrNull(c.total_leads),
    createdAt: toStringOrNull(c.created_at),
    updatedAt: toStringOrNull(c.updated_at),
  }
}

export const FAMULOR_CAMPAIGN_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Campaign ID', nullable: true },
  name: { type: 'string', description: 'Campaign name', nullable: true },
  status: {
    type: 'string',
    description: 'draft, scheduled, running, paused, completed, or archived',
    nullable: true,
  },
  channel: {
    type: 'string',
    description: 'phone_call, whatsapp_template, whatsapp_call, or sms',
    nullable: true,
  },
  assistantId: { type: 'string', description: 'Assistant that runs the calls', nullable: true },
  scheduledStartAt: { type: 'string', description: 'Scheduled start', nullable: true },
  concurrency: { type: 'number', description: 'Maximum parallel calls', nullable: true },
  retryMax: { type: 'number', description: 'Max retry attempts per lead', nullable: true },
  retryDelayMinutes: { type: 'number', description: 'Minutes between retries', nullable: true },
  callingWindows: { type: 'json', description: 'Allowed calling windows per weekday' },
  timezone: { type: 'string', description: 'Campaign time zone', nullable: true },
  startedAt: { type: 'string', description: 'Start time', nullable: true },
  completedAt: { type: 'string', description: 'Completion time', nullable: true },
  totalLeads: {
    type: 'number',
    description: 'Total leads in the campaign (returned by Get Campaign)',
    nullable: true,
  },
  createdAt: { type: 'string', description: 'Creation time', nullable: true },
  updatedAt: { type: 'string', description: 'Last update time', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** Maps an Audience contact or campaign lead. */
export function mapFamulorLead(value: unknown) {
  const l = toRecord(value)
  return {
    id: toStringOrNull(l.id),
    campaignId: toStringOrNull(l.campaign_id),
    phone: toStringOrNull(l.phone),
    name: toStringOrNull(l.name),
    email: toStringOrNull(l.email),
    tags: strings(l.tags),
    customFields: toRecord(l.custom_fields),
    status: toStringOrNull(l.status),
    displayStatus: toStringOrNull(l.display_status),
    attempts: toNumberOrNull(l.attempts),
    nextAttemptAt: toStringOrNull(l.next_attempt_at),
    lastCallId: toStringOrNull(l.last_call_id),
    createdAt: toStringOrNull(l.created_at),
    updatedAt: toStringOrNull(l.updated_at),
  }
}

export const FAMULOR_LEAD_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Lead ID', nullable: true },
  campaignId: { type: 'string', description: 'Campaign the lead belongs to', nullable: true },
  phone: { type: 'string', description: 'Phone number in E.164', nullable: true },
  name: { type: 'string', description: 'Contact name', nullable: true },
  email: { type: 'string', description: 'Contact email', nullable: true },
  tags: { type: 'array', description: 'Contact tags', items: { type: 'string' } },
  customFields: { type: 'json', description: 'Custom contact fields' },
  status: { type: 'string', description: 'Lead status', nullable: true },
  displayStatus: { type: 'string', description: 'Derived display status', nullable: true },
  attempts: { type: 'number', description: 'Call attempts', nullable: true },
  nextAttemptAt: { type: 'string', description: 'Next scheduled attempt', nullable: true },
  lastCallId: { type: 'string', description: 'Last call ID', nullable: true },
  createdAt: { type: 'string', description: 'Creation time', nullable: true },
  updatedAt: { type: 'string', description: 'Last update time', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** Maps a workspace phone number. */
export function mapFamulorPhoneNumber(value: unknown) {
  const p = toRecord(value)
  return {
    id: toStringOrNull(p.id),
    number: toStringOrNull(p.number),
    label: toStringOrNull(p.label),
    assistantId: toStringOrNull(p.assistant_id),
    status: toStringOrNull(p.status),
    source: toStringOrNull(p.source),
    countryIso: toStringOrNull(p.country_iso),
    numberType: toStringOrNull(p.number_type),
    directionInbound: toBooleanOrNull(p.direction_inbound),
    directionOutbound: toBooleanOrNull(p.direction_outbound),
    smsCapable: toBooleanOrNull(p.sms_capable),
    createdAt: toStringOrNull(p.created_at),
    updatedAt: toStringOrNull(p.updated_at),
  }
}

export const FAMULOR_PHONE_NUMBER_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Phone number ID', nullable: true },
  number: { type: 'string', description: 'Phone number in E.164', nullable: true },
  label: { type: 'string', description: 'Display label', nullable: true },
  assistantId: { type: 'string', description: 'Assistant answering inbound calls', nullable: true },
  status: {
    type: 'string',
    description: 'active, pending, released, or suspended',
    nullable: true,
  },
  source: { type: 'string', description: 'platform or byo', nullable: true },
  countryIso: { type: 'string', description: 'ISO-2 country code', nullable: true },
  numberType: {
    type: 'string',
    description: 'local, mobile, national, or toll_free',
    nullable: true,
  },
  directionInbound: { type: 'boolean', description: 'Inbound calls enabled', nullable: true },
  directionOutbound: { type: 'boolean', description: 'Outbound calls enabled', nullable: true },
  smsCapable: { type: 'boolean', description: 'Whether the number supports SMS', nullable: true },
  createdAt: { type: 'string', description: 'Creation time', nullable: true },
  updatedAt: { type: 'string', description: 'Last update time', nullable: true },
} as const satisfies Record<string, OutputProperty>
