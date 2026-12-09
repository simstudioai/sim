import { selectAtlassianCloudId } from '@/lib/atlassian/discovery'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import type { JiraConnectionParams, JiraPage, JiraPageOutput } from '@/tools/jira/types'
import { parseAtlassianErrorMessage } from '@/tools/jira/utils'
import type { HttpMethod, ToolConfig, ToolResponseContext } from '@/tools/types'

export interface JiraCall {
  /** Path on the Jira site, starting with `/rest/`. Dynamic segments must already be encoded. */
  path: string
  method?: HttpMethod
  /** Set on a POST that changes nothing, such as a search. */
  readOnly?: true
  /** Blank and undefined values are left out. */
  query?: Record<string, string | number | undefined>
  body?: Record<string, unknown>
}

/** Atlassian's 401 body for a valid token that lacks a scope the endpoint requires. */
const JIRA_SCOPE_REFUSAL = /scope does not match/i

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

function readJiraText(response: Response, context?: ToolResponseContext): Promise<string> {
  return readResponseTextWithLimit(response, {
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    label: 'Jira response',
    signal: context?.signal,
  })
}

function parseJiraJson(text: string, failureMessage: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(failureMessage)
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

  const call = build(params)
  let result = response
  if (!params.cloudId) {
    const sites = parseJiraJson(
      await readJiraText(response, context),
      'Jira returned an unreadable list of accessible sites'
    )
    const cloudId = selectAtlassianCloudId(sites, params.domain, 'Jira')
    context?.signal?.throwIfAborted()
    result = await outboundFetch(jiraCallUrl(cloudId, call), {
      method: call.method ?? 'GET',
      headers: jiraHeaders(params),
      body: call.body ? JSON.stringify(call.body) : undefined,
      signal: context?.signal,
    })
  }

  const text = await readJiraText(result, context)
  if (result.status === 401 && JIRA_SCOPE_REFUSAL.test(text)) {
    throw new Error(
      'This Jira account was connected without a permission this action needs. Reconnect the Jira account to grant it.'
    )
  }
  if (!result.ok) {
    throw new Error(parseAtlassianErrorMessage(result.status, result.statusText, text))
  }
  if (!text) return undefined
  return parseJiraJson(
    text,
    call.readOnly || !call.method || call.method === 'GET'
      ? 'Jira returned an unreadable response'
      : 'Jira returned an unreadable response, so the outcome of this change is unknown. Check Jira before trying again'
  ) as T
}

export function jiraPageOutput(page: JiraPage<unknown> | undefined): JiraPageOutput {
  return {
    total: page?.total ?? null,
    startAt: page?.startAt ?? 0,
    maxResults: page?.maxResults ?? 0,
    isLast: page?.isLast ?? null,
  }
}
