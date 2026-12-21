import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { parseRetryAfter } from '@sim/utils/retry'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import type {
  SlackAgentSessionStatus,
  SlackCanvasFile,
  SlackSuggestedPrompt,
} from '@/tools/slack/types'

const SLACK_AGENT_SESSION_STATUSES = new Set<SlackAgentSessionStatus>([
  'active',
  'processing',
  'suspended',
  'closed',
])

export const mapCanvasFile = (file: SlackCanvasFile): SlackCanvasFile => ({
  id: file.id,
  created: file.created ?? null,
  timestamp: file.timestamp ?? null,
  name: file.name ?? null,
  title: file.title ?? null,
  mimetype: file.mimetype ?? null,
  filetype: file.filetype ?? null,
  pretty_type: file.pretty_type ?? null,
  user: file.user ?? null,
  editable: file.editable ?? null,
  size: file.size ?? null,
  mode: file.mode ?? null,
  is_external: file.is_external ?? null,
  is_public: file.is_public ?? null,
  url_private: file.url_private ?? null,
  url_private_download: file.url_private_download ?? null,
  permalink: file.permalink ?? null,
  channels: file.channels ?? [],
  groups: file.groups ?? [],
  ims: file.ims ?? [],
  canvas_readtime: file.canvas_readtime ?? null,
  is_channel_space: file.is_channel_space ?? null,
  linked_channel_id: file.linked_channel_id ?? null,
  canvas_creator_id: file.canvas_creator_id ?? null,
})

/** Returns the configured Slack bearer token or fails before making a request. */
export function resolveSlackAccessToken(params: {
  accessToken?: string
  botToken?: string
}): string {
  const token = params.accessToken?.trim() || params.botToken?.trim()
  if (!token) {
    throw new Error('Slack authentication token is required')
  }
  return token
}

/** Trims a required Slack identifier and rejects empty workflow values. */
export function requireSlackString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required`)
  }
  return value.trim()
}

/**
 * The `thread_ts` body field for Agent Sessions methods, which Slack requires for thread-based
 * sessions and rejects for session channels; omitted when no timestamp is supplied.
 */
export function optionalSlackThreadTs(value: unknown): { thread_ts?: string } {
  if (value === undefined || value === null || value === '') return {}
  if (typeof value !== 'string') throw new Error('Thread Timestamp must be a string')
  const trimmed = value.trim()
  return trimmed ? { thread_ts: trimmed } : {}
}

/** Validates an Agent Sessions status after workflow variables have resolved. */
export function requireSlackAgentSessionStatus(value: unknown): SlackAgentSessionStatus {
  if (
    typeof value !== 'string' ||
    !SLACK_AGENT_SESSION_STATUSES.has(value as SlackAgentSessionStatus)
  ) {
    throw new Error('Session Status must be active, processing, suspended, or closed')
  }
  return value as SlackAgentSessionStatus
}

/** Parses an optional JSON value while preserving already-resolved workflow values. */
function parseSlackJson(value: unknown, label: string): unknown | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') return value

  const trimmed = value.trim()
  if (!trimmed) return undefined
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    throw new Error(`${label} must be valid JSON`)
  }
}

/** Parses the prompt chips accepted by Slack Agent View and enforces its four-prompt limit. */
export function parseSlackSuggestedPrompts(value: unknown): SlackSuggestedPrompt[] {
  const parsed = parseSlackJson(value, 'Suggested Prompts')
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 4) {
    throw new Error('Suggested Prompts must contain between 1 and 4 prompt objects')
  }

  return parsed.map((entry) => {
    if (!isRecordLike(entry)) {
      throw new Error('Each suggested prompt must be an object')
    }
    return {
      title: requireSlackString(entry.title, 'Suggested prompt title'),
      message: requireSlackString(entry.message, 'Suggested prompt message'),
    }
  })
}

interface SlackApiResponse {
  ok?: boolean
  error?: string
}

/** Slack answers most refusals with a 200, so these are the statuses its error codes stand for. */
const SLACK_ERROR_STATUS: Readonly<Record<string, number>> = {
  ratelimited: 429,
  invalid_auth: 401,
  not_authed: 401,
  token_expired: 401,
  token_revoked: 401,
  /** The connection lacks the permission, which authorizing it again is what adds. */
  missing_scope: 401,
}

/** A refusal from Slack, with a status that says what its code means to whoever handles it. */
export function slackApiError(
  code: string | undefined,
  message: string,
  retryAfterMs?: number | null
): Error {
  const status = SLACK_ERROR_STATUS[code ?? '']
  return Object.assign(new Error(message), {
    ...(status !== undefined && { status }),
    ...(retryAfterMs != null && { retryAfterMs }),
  })
}

/** Throws a consistent error for Slack Web API responses whose `ok` flag is false. */
export function assertSlackApiSuccess<T extends SlackApiResponse>(
  data: T,
  fallbackMessage: string
): asserts data is T & { ok: true } {
  if (data.ok) return

  switch (data.error) {
    case 'invalid_auth':
    case 'not_authed':
    case 'token_expired':
    case 'token_revoked':
      throw slackApiError(
        data.error,
        'Invalid authentication. Please check your Slack credentials.'
      )
    case 'missing_scope':
      throw slackApiError(
        data.error,
        'Missing a required Slack permission. Reconnect the selected credential with the permissions required by this operation.'
      )
    case 'channel_not_found':
      throw new Error('Channel not found. Please check the channel ID.')
    case 'thread_ts_required':
    case 'invalid_thread_ts':
      throw new Error('A valid Slack thread timestamp is required.')
    case 'message_not_found':
      throw new Error('Streaming message not found. Check the channel and stream timestamp.')
    case 'message_not_in_streaming_state':
      throw new Error('The Slack message is no longer in a streaming state.')
    case 'message_not_owned_by_app':
      throw new Error('The streaming message is not owned by this Slack app.')
    case 'streaming_mode_mismatch':
      throw new Error('Use the same content mode that was used to start the Slack stream.')
    default:
      throw new Error(data.error || fallbackMessage)
  }
}

/**
 * Normalizes a raw Slack message object into the shape used by every
 * message-returning Slack tool (history, replies, thread, reader).
 */
export const mapSlackMessage = (msg: any) => ({
  type: msg.type ?? 'message',
  ts: msg.ts,
  text: msg.text ?? '',
  user: msg.user ?? null,
  bot_id: msg.bot_id ?? null,
  username: msg.username ?? null,
  channel: msg.channel ?? null,
  team: msg.team ?? null,
  thread_ts: msg.thread_ts ?? null,
  parent_user_id: msg.parent_user_id ?? null,
  reply_count: msg.reply_count ?? null,
  reply_users_count: msg.reply_users_count ?? null,
  latest_reply: msg.latest_reply ?? null,
  subscribed: msg.subscribed ?? null,
  last_read: msg.last_read ?? null,
  unread_count: msg.unread_count ?? null,
  subtype: msg.subtype ?? null,
  reactions: msg.reactions ?? [],
  is_starred: msg.is_starred ?? false,
  pinned_to: msg.pinned_to ?? [],
  files: (msg.files ?? []).map((f: any) => ({
    id: f.id,
    name: f.name,
    mimetype: f.mimetype,
    size: f.size,
    url_private: f.url_private ?? null,
    permalink: f.permalink ?? null,
    mode: f.mode ?? null,
  })),
  attachments: msg.attachments ?? [],
  blocks: msg.blocks ?? [],
  edited: msg.edited ?? null,
  permalink: msg.permalink ?? null,
})

/** Maximum messages to request per page. Slack caps `conversations.*` at 999. */
const SLACK_PAGE_MAX = 999

/**
 * Ceiling on pages one paginated read follows. Every page is held in memory until the read returns,
 * so a model-chosen page count must not be able to buffer an entire workspace's history.
 */
const SLACK_MAX_PAGES_CEILING = 50

/** Byte cap on one `conversations.*` page (up to 999 messages with blocks and attachments). */
const MAX_SLACK_PAGE_BYTES = 10 * 1024 * 1024
/** Hard ceiling on retries for a single rate-limited page. */
const SLACK_RATE_LIMIT_MAX_RETRIES = 5

/**
 * Parses a positive integer from possibly string/undefined/NaN input (e.g. an
 * LLM-supplied param), falling back to `fallback` when the value is not a finite
 * positive number. Prevents a non-numeric `limit`/`maxPages` from silently
 * disabling pagination.
 */
export function resolvePositiveInt(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

export interface SlackPaginateOptions {
  /** Bot or OAuth bearer token. */
  token: string
  /** Slack Web API method, e.g. `conversations.history`. */
  method: 'conversations.history' | 'conversations.replies'
  /**
   * Query params common to every page (channel, ts, oldest, latest, inclusive).
   * Undefined/empty values are skipped.
   */
  baseParams: Record<string, string | undefined>
  /** Page size (clamped to Slack's 999 max). */
  limit: number
  /** Starting cursor; omit to begin from the first page. */
  cursor?: string
  /** Maximum number of pages to fetch before stopping, clamped to {@link SLACK_MAX_PAGES_CEILING}. */
  maxPages: number
  /** Human-readable scope hint surfaced on `missing_scope`. */
  missingScopeHint: string
  /** Cancels provider requests and rate-limit waits. */
  signal?: AbortSignal
}

interface SlackMessagesPage {
  ok?: boolean
  error?: string
  messages?: unknown[]
  response_metadata?: { next_cursor?: string }
}

export interface SlackPaginateResult {
  messages: any[]
  nextCursor: string | null
  hasMore: boolean
  pages: number
}

/**
 * Fetches messages from a paginated Slack `conversations.*` method, following
 * `response_metadata.next_cursor` up to `maxPages`. Retries rate-limited pages
 * using the `Retry-After` header. Slack returns HTTP 200 for logical errors, so
 * the `ok` field is checked on every page.
 */
export async function fetchSlackMessagesPaginated(
  opts: SlackPaginateOptions
): Promise<SlackPaginateResult> {
  const { token, method, baseParams, limit, maxPages, missingScopeHint } = opts
  const perPage = Math.min(Math.max(Number(limit) || 0, 1), SLACK_PAGE_MAX)
  const pageCeiling = Math.min(maxPages, SLACK_MAX_PAGES_CEILING)

  const messages: any[] = []
  let cursor = opts.cursor?.trim() || undefined
  let nextCursor: string | null = null
  let pages = 0

  while (pages < pageCeiling) {
    const url = new URL(`https://slack.com/api/${method}`)
    for (const [key, value] of Object.entries(baseParams)) {
      const trimmed = typeof value === 'string' ? value.trim() : value
      if (trimmed) url.searchParams.append(key, String(trimmed))
    }
    url.searchParams.append('limit', String(perPage))
    if (cursor) url.searchParams.append('cursor', cursor)

    let response: Response
    let attempt = 0
    while (true) {
      response = await outboundFetch(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: opts.signal,
      })

      if (response.status === 429 && attempt < SLACK_RATE_LIMIT_MAX_RETRIES) {
        attempt += 1
        const retryAfter = parseRetryAfter(response.headers.get('retry-after')) ?? 1000
        await interruptibleSleep(retryAfter, opts.signal)
        opts.signal?.throwIfAborted()
        continue
      }
      break
    }

    const data = await readResponseJsonWithLimit<SlackMessagesPage>(response, {
      maxBytes: MAX_SLACK_PAGE_BYTES,
      label: `Slack ${method} page`,
    })
    opts.signal?.throwIfAborted()

    if (!data.ok) {
      if (data.error === 'missing_scope') {
        throw new Error(
          `Missing required permissions. Please reconnect your Slack account with the necessary scopes (${missingScopeHint}).`
        )
      }
      if (data.error === 'invalid_auth') {
        throw new Error('Invalid authentication. Please check your Slack credentials.')
      }
      if (data.error === 'channel_not_found') {
        throw new Error('Channel not found. Please check the channel ID.')
      }
      if (data.error === 'ratelimited') {
        throw new Error('Slack rate limit exceeded. Please retry in a moment.')
      }
      throw new Error(data.error || `Failed to call ${method}`)
    }

    for (const msg of data.messages ?? []) messages.push(mapSlackMessage(msg))

    pages += 1
    nextCursor = data.response_metadata?.next_cursor || null
    if (!nextCursor) break
    cursor = nextCursor
  }

  return {
    messages,
    nextCursor,
    hasMore: Boolean(nextCursor),
    pages,
  }
}
