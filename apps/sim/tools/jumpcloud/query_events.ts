import { isRecordLike, toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudQueryEventsParams,
  JumpCloudQueryEventsResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudDateTime,
  jumpcloudHeaders,
  jumpcloudInsightsEventsUrl,
  jumpcloudInteger,
  parseJumpCloudJson,
} from '@/tools/jumpcloud/utils'
import { splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

/** Sim's page size: Directory Insights allows up to 10,000 rows, which would swamp a workflow. */
const MAX_EVENTS = 1000
const DEFAULT_EVENTS = 100

function eventsLimit(value: unknown): number {
  return jumpcloudInteger(value, 'Limit', 1, MAX_EVENTS) ?? DEFAULT_EVENTS
}

/** A non-negative integer response header, or undefined when it is missing or malformed. */
function headerCount(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name)
  if (raw === null || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

/** Reads the `X-Search_after` header, a JSON array JumpCloud expects back verbatim. */
function readSearchAfter(headers: Headers): unknown[] | null {
  const raw = headers.get('x-search_after')
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

export const jumpcloudQueryEventsTool: ToolConfig<
  JumpCloudQueryEventsParams,
  JumpCloudQueryEventsResponse
> = {
  id: 'jumpcloud_query_events',
  name: 'JumpCloud Query Events',
  description:
    'Query JumpCloud Directory Insights events (directory activity and sign-ins to the console, devices, LDAP, RADIUS, and SSO apps) in a time range. Needs a JumpCloud plan that includes Directory Insights. When hasMore is true, repeat the same query with searchAfter to read the next page.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    services: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Comma-separated services to query, such as all, directory, sso, systems, ldap, radius, or mdm',
    },
    startTime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Start of the range, RFC 3339 in UTC, such as 2026-01-01T00:00:00Z',
    },
    endTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'End of the range, RFC 3339 in UTC. Defaults to now',
    },
    searchTerm: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter as JSON with one of and, or, not, such as {"and":[{"username":"jdoe"},{"client_ip":"1.2.3.4"}]}',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ASC (oldest first, the default) or DESC',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Events per page, 1 to ${MAX_EVENTS}. Defaults to ${DEFAULT_EVENTS}`,
    },
    searchAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The searchAfter value from the previous page, as JSON, to read the next page',
    },
  },
  request: {
    url: (params) => jumpcloudInsightsEventsUrl(params),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => {
      const service = splitList(params.services)
      if (service.length === 0) throw new Error('Give at least one service, such as all')
      const startTime = jumpcloudDateTime(params.startTime, 'Start time')
      if (!startTime) throw new Error('Start time is required')
      const body: Record<string, unknown> = {
        service,
        start_time: startTime,
        limit: eventsLimit(params.limit),
      }
      const endTime = jumpcloudDateTime(params.endTime, 'End time')
      if (endTime) body.end_time = endTime
      const searchTerm = parseJumpCloudJson(params.searchTerm, 'Search term')
      if (searchTerm !== undefined) {
        if (!isRecordLike(searchTerm)) throw new Error('Search term must be a JSON object')
        body.search_term = searchTerm
      }
      const sort = params.sort?.trim().toUpperCase()
      if (sort) {
        if (sort !== 'ASC' && sort !== 'DESC') throw new Error('Sort must be ASC or DESC')
        body.sort = sort
      }
      const searchAfter = parseJumpCloudJson(params.searchAfter, 'Search after')
      if (searchAfter !== undefined) {
        if (!Array.isArray(searchAfter)) throw new Error('Search after must be a JSON array')
        body.search_after = searchAfter
      }
      return body
    },
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response, params) => {
    const events = toArray(await response.json()).filter(isRecordLike)
    const count = headerCount(response.headers, 'x-result-count') ?? events.length
    const limit = headerCount(response.headers, 'x-limit') ?? eventsLimit(params?.limit)
    const searchAfter = readSearchAfter(response.headers)
    const hasMore = limit > 0 && count >= limit
    if (hasMore && !searchAfter) {
      throw new Error('JumpCloud returned a full page of events without a readable paging cursor')
    }
    return {
      success: true,
      output: {
        events,
        count: events.length,
        hasMore,
        searchAfter,
      },
    }
  },
  outputs: {
    events: {
      type: 'array',
      description:
        'Events, newest or oldest first per sort. Fields vary by event type; every event has a timestamp',
      items: { type: 'json', open: true },
    },
    count: { type: 'number', description: 'Events on this page' },
    hasMore: { type: 'boolean', description: 'Whether another page may follow' },
    searchAfter: {
      type: 'array',
      description: 'Pass as searchAfter, with the same query, to read the next page',
      nullable: true,
    },
  },
}
