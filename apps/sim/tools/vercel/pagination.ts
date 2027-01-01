import type { OutputProperty, ToolConfig } from '@/tools/types'

/** The `since`/`until` inputs of a Vercel list paged by creation timestamp. */
interface VercelTimestampPageParams {
  since?: number
  until?: number
}

/** `since` and `until` params for a list of `items` (such as "domains") paged by creation time. */
export function vercelTimestampPageParams(items: string) {
  return {
    since: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Only ${items} created after this timestamp, in milliseconds`,
    },
    until: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Only ${items} created before this timestamp, in milliseconds. Pass the previous nextTimestamp output to fetch the next page`,
    },
  } as const satisfies ToolConfig['params']
}

/** Sets the `since` and `until` query parameters that were given. */
export function setTimestampPage(query: URLSearchParams, params: VercelTimestampPageParams): void {
  if (params.since) query.set('since', String(params.since))
  if (params.until) query.set('until', String(params.until))
}

/** The `nextTimestamp` output: Vercel's `pagination.next`, fed back as `until`. */
export function nextTimestampOutput(items: string) {
  return {
    type: 'number',
    description: `Pass as Until to fetch the next page of ${items}`,
    optional: true,
  } as const satisfies OutputProperty
}
