import { toRecord } from '@sim/utils/object'
import type { StaticBoxCheckPageParams, StaticBoxCheckPageResponse } from '@/tools/staticbox/types'
import { STATICBOX_API_ORIGIN, staticBoxHeaders } from '@/tools/staticbox/utils'
import type { ToolConfig } from '@/tools/types'

const MAX_PAGE_CHARACTERS = 50_000
const DNS_HOSTNAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function stagingPage(value: unknown, allowedHost: string): URL {
  const hostname = allowedHost.trim().toLowerCase()
  const url = typeof value === 'string' ? URL.parse(value.trim()) : null
  if (
    !url ||
    !DNS_HOSTNAME.test(hostname) ||
    url.hostname !== hostname ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password
  ) {
    throw new Error('Enter an HTTPS page on the exact allowed hostname.')
  }
  return url
}

export const staticBoxCheckPageTool: ToolConfig<
  StaticBoxCheckPageParams,
  StaticBoxCheckPageResponse
> = {
  id: 'staticbox_check_page',
  name: 'Check Staging Release',
  description: 'Verify visible release text on an authorized staging page in hosted Chrome.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'staticbox', credentialKind: 'service-account' },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'StaticBox project key',
    },
    allowedHost: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Exact hostname of the staging site you are authorized to check',
    },
    pageUrl: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'HTTPS page on the allowed staging hostname',
    },
    expectedText: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Case-sensitive text that the expected release displays',
    },
  },
  request: {
    url: `${STATICBOX_API_ORIGIN}/api/browser/read`,
    method: 'POST',
    headers: ({ accessToken }) => staticBoxHeaders(accessToken),
    body: ({ allowedHost, pageUrl, expectedText }) => {
      if (!expectedText.trim()) throw new Error('Enter the expected release marker.')
      return {
        url: stagingPage(pageUrl, allowedHost).href,
        format: 'text',
        max_chars: MAX_PAGE_CHARACTERS,
      }
    },
  },
  transformResponse: async (response, params) => {
    if (!params) throw new Error('StaticBox staging check requires workflow inputs.')
    if (!response.ok) throw new Error(`StaticBox returned HTTP ${response.status}.`)

    const { url, status, content } = toRecord(await response.json())
    stagingPage(url, params.allowedHost)
    if (typeof status !== 'number' || !Number.isInteger(status)) {
      throw new Error('StaticBox did not return the page HTTP status.')
    }
    if (status < 200 || status >= 300) throw new Error(`The staging page returned HTTP ${status}.`)
    if (typeof content !== 'string' || !content.includes(params.expectedText)) {
      throw new Error('The expected release marker was not visible on the staging page.')
    }
    return { success: true, output: { httpStatus: status } }
  },
  outputs: {
    httpStatus: { type: 'number', description: 'Successful HTTP status of the staging page' },
  },
}
