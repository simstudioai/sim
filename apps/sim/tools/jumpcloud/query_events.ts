import { isRecordLike, toArray } from '@sim/utils/object'
import type {
  JumpCloudQueryEventsParams,
  JumpCloudQueryEventsResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudInsightsEventsUrl,
  jumpcloudList,
  parseJumpCloudJson,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

/** Sim's page size: Directory Insights allows up to 10,000 rows, which would swamp a workflow. */
const MAX_EVENTS = 1000
const DEFAULT_EVENTS = 100

function eventsLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_EVENTS
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVENTS) {
    throw new Error(`Limit must be an integer between 1 and ${MAX_EVENTS}`)
  }
  return limit
}

function isoTime(value: string | undefined, name: string): string | undefined {
  const time = value?.trim()
  if (!time) return undefined
  if (Number.isNaN(Date.parse(time))) {
    throw new Error(`${name} must be an RFC 3339 time, such as 2026-01-01T00:00:00Z`)
  }
  return time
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
      const service = jumpcloudList(params.services)
      if (service.length === 0) throw new Error('Give at least one service, such as all')
      const startTime = isoTime(params.startTime, 'Start time')
      if (!startTime) throw new Error('Start time is required')
      const body: Record<string, unknown> = {
        service,
        start_time: startTime,
        limit: eventsLimit(params.limit),
      }
      const endTime = isoTime(params.endTime, 'End time')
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
  },
  transformResponse: async (response, params) => {
    const events = toArray(await response.json()).filter(isRecordLike)
    const count = headerCount(response.headers, 'x-result-count') ?? events.length
    const limit = headerCount(response.headers, 'x-limit') ?? eventsLimit(params?.limit)
    const searchAfter = readSearchAfter(response.headers)
    return {
      success: true,
      output: {
        events,
        count: events.length,
        hasMore: limit > 0 && count >= limit && searchAfter !== null,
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
