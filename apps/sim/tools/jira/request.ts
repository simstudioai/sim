import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import type { JiraConnectionParams, JiraPage, JiraPageOutput } from '@/tools/jira/types'
import { getJiraCloudId, parseAtlassianErrorMessage } from '@/tools/jira/utils'
import type { HttpMethod, ToolConfig, ToolResponseContext } from '@/tools/types'

export interface JiraCall {
  /** Path on the Jira site, starting with `/rest/`. Dynamic segments must already be encoded. */
  path: string
  method?: HttpMethod
  /** Blank and undefined values are left out. */
  query?: Record<string, string | number | undefined>
  body?: Record<string, unknown>
}

function jiraCallUrl(cloudId: string, call: JiraCall): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(call.query ?? {})) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
  }
  const queryString = query.toString()
  return `https://api.atlassian.com/ex/jira/${cloudId}${call.path}${queryString ? `?${queryString}` : ''}`
}

function jiraHeaders(params: JiraConnectionParams): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${params.accessToken}`,
  }
}

/**
 * The `request` of a tool that makes one Jira call. A service-account credential supplies the
 * `cloudId`, so the call is sent directly; an OAuth credential first lists its accessible sites,
 * and {@link readJiraResponse} sends the call once the site is known.
 */
export function jiraRequest<P extends JiraConnectionParams>(
  build: (params: P) => JiraCall
): ToolConfig<P>['request'] {
  return {
    url: (params) => {
      const call = build(params)
      return params.cloudId
        ? jiraCallUrl(params.cloudId, call)
        : 'https://api.atlassian.com/oauth/token/accessible-resources'
    },
    method: (params) => (params.cloudId && build(params).method) || 'GET',
    headers: jiraHeaders,
    body: (params) => (params.cloudId ? build(params).body : undefined),
  }
}

/** Reads the JSON result of a {@link jiraRequest} call; `undefined` when Jira returns no body. */
export async function readJiraResponse<T, P extends JiraConnectionParams>(
  response: Response,
  params: P | undefined,
  build: (params: P) => JiraCall,
  context?: ToolResponseContext
): Promise<T | undefined> {
  if (!params) throw new Error('Jira request parameters are missing')

  let result = response
  if (!params.cloudId) {
    const call = build(params)
    const cloudId = await getJiraCloudId(params.domain, params.accessToken)
    context?.signal?.throwIfAborted()
    result = await outboundFetch(jiraCallUrl(cloudId, call), {
      method: call.method ?? 'GET',
      headers: jiraHeaders(params),
      body: call.body ? JSON.stringify(call.body) : undefined,
      signal: context?.signal,
    })
  }

  const text = await readResponseTextWithLimit(result, {
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    label: 'Jira response',
    signal: context?.signal,
  })
  if (!result.ok) {
    throw new Error(parseAtlassianErrorMessage(result.status, result.statusText, text))
  }
  return text ? (JSON.parse(text) as T) : undefined
}

export function jiraPageOutput(page: JiraPage<unknown> | undefined): JiraPageOutput {
  return {
    total: page?.total ?? null,
    startAt: page?.startAt ?? 0,
    maxResults: page?.maxResults ?? 0,
    isLast: page?.isLast ?? null,
  }
}
