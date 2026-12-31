import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { DEFAULT_EXECUTION_TIMEOUT_MS } from '@/lib/core/execution-limits'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { isPayloadSizeLimitError, readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { MAX_TOOL_RESPONSE_BODY_BYTES } from '@/lib/internal/tool-operations/response-limits'
import type { ApifyRun, RunActorParams, RunActorResult } from '@/tools/apify/types'
import { APIFY_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

const POLL_INTERVAL_MS = 5000
const MAX_POLL_TIME_MS = DEFAULT_EXECUTION_TIMEOUT_MS

/**
 * Polls a started actor run until it finishes, then reads its dataset. Throws when the workflow
 * run is cancelled or a request fails; `postProcess` turns that into a failed result, since a
 * thrown error would leave the tool's initial "started" result in place.
 */
async function pollActorRun(
  runId: string,
  params: RunActorParams,
  signal: AbortSignal | undefined
): Promise<RunActorResult> {
  let elapsedTime = 0

  while (elapsedTime < MAX_POLL_TIME_MS) {
    await interruptibleSleep(POLL_INTERVAL_MS, signal)
    signal?.throwIfAborted()
    elapsedTime += POLL_INTERVAL_MS

    const statusResponse = await outboundFetch(
      `https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}`,
      {
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
        },
        signal,
      }
    )

    if (!statusResponse.ok) {
      return {
        success: false,
        output: { success: false, runId, status: 'UNKNOWN' },
        error: 'Failed to fetch run status',
      }
    }

    const statusData = await readResponseJsonWithLimit<{ data: ApifyRun }>(statusResponse, {
      maxBytes: MAX_TOOL_RESPONSE_BODY_BYTES,
      label: 'APIFY run status',
      signal,
    })
    const run = statusData.data

    if (
      run.status === 'SUCCEEDED' ||
      run.status === 'FAILED' ||
      run.status === 'ABORTED' ||
      run.status === 'TIMED-OUT'
    ) {
      if (run.status === 'SUCCEEDED' && run.defaultDatasetId) {
        const limit = Math.max(1, Math.min(params.itemLimit || 100, 250000))
        const itemsResponse = await outboundFetch(
          `https://api.apify.com/v2/datasets/${encodeURIComponent(run.defaultDatasetId)}/items?limit=${limit}`,
          {
            headers: {
              Authorization: `Bearer ${params.apiKey}`,
            },
            signal,
          }
        )

        if (itemsResponse.ok) {
          let items: unknown[]
          try {
            items = await readResponseJsonWithLimit<unknown[]>(itemsResponse, {
              maxBytes: MAX_TOOL_RESPONSE_BODY_BYTES,
              label: 'APIFY dataset items',
              signal,
            })
          } catch (error) {
            if (!isPayloadSizeLimitError(error)) throw error
            return {
              success: false,
              output: {
                success: false,
                runId,
                status: run.status,
                datasetId: run.defaultDatasetId,
              },
              error: `${error.message}. Lower the item limit, or read the dataset in pages with Get Dataset Items.`,
            }
          }
          return {
            success: true,
            output: {
              success: true,
              runId,
              status: run.status,
              datasetId: run.defaultDatasetId,
              items,
            },
          }
        }
      }

      return {
        success: run.status === 'SUCCEEDED',
        output: {
          success: run.status === 'SUCCEEDED',
          runId,
          status: run.status,
          datasetId: run.defaultDatasetId,
        },
        error: run.status !== 'SUCCEEDED' ? `Actor run ${run.status}` : undefined,
      }
    }
  }

  return {
    success: false,
    output: {
      success: false,
      runId,
      status: 'TIMEOUT',
    },
    error: 'Actor run timed out after 5 minutes of polling',
  }
}

export const apifyRunActorAsyncTool: ToolConfig<RunActorParams, RunActorResult> = {
  id: 'apify_run_actor_async',
  name: 'APIFY Run Actor (Async)',
  description:
    'Start an Apify Actor run and wait for it to finish within the same workflow step, for up to five minutes by default',
  version: '1.0.0',
  effect: 'write',
  oauth: APIFY_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'APIFY API token from console.apify.com/account#/integrations',
    },
    actorId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Actor ID or username/actor-name. Examples: "apify/web-scraper", "janedoe/my-actor", "moJRLRc85AitArpNN"',
    },
    input: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Actor input as JSON string. Example: { "startUrls": [ { "url": "https://example.com" } ], "maxPages": 10 }',
    },
    waitForFinish: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Initial wait time in seconds (0-60) before polling starts. Example: 30',
    },
    itemLimit: {
      type: 'number',
      required: false,
      default: 100,
      visibility: 'user-or-llm',
      description: 'Max dataset items to fetch (1-250000). Default: 100. Example: 500',
    },
    memory: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Memory in megabytes allocated for the actor run (128-32768). Example: 1024 for 1GB, 2048 for 2GB',
    },
    timeout: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Timeout in seconds for the actor run. Example: 300 for 5 minutes, 3600 for 1 hour',
    },
    build: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Actor build to run. Examples: "latest", "beta", "1.2.3", "build-tag-name"',
    },
  },

  request: {
    url: (params) => {
      const encodedActorId = encodeURIComponent(params.actorId.trim())
      const baseUrl = `https://api.apify.com/v2/acts/${encodedActorId}/runs`
      const queryParams = new URLSearchParams()

      if (params.waitForFinish !== undefined) {
        const waitTime = Math.max(0, Math.min(params.waitForFinish, 60))
        queryParams.set('waitForFinish', waitTime.toString())
      }
      if (params.memory) {
        queryParams.set('memory', params.memory.toString())
      }
      if (params.timeout) {
        queryParams.set('timeout', params.timeout.toString())
      }
      if (params.build) {
        queryParams.set('build', params.build)
      }

      const query = queryParams.toString()
      return query ? `${baseUrl}?${query}` : baseUrl
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      let inputData = {}
      if (params.input) {
        try {
          inputData = JSON.parse(params.input)
        } catch {
          throw new Error('Invalid JSON in input parameter')
        }
      }
      return inputData
    },
  },

  transformResponse: async (response) => {
    if (!response.ok) {
      const errorText = await response.text()
      return {
        success: false,
        output: { success: false, runId: '', status: 'ERROR' },
        error: `APIFY API error: ${errorText}`,
      }
    }

    const data = await response.json()
    const run = data.data as ApifyRun
    return {
      success: true,
      output: {
        success: true,
        runId: run.id,
        status: run.status,
        datasetId: run.defaultDatasetId,
      },
    }
  },

  postProcess: async (result, params, _executeTool, context) => {
    if (!result.success) {
      return result
    }

    const runId = result.output.runId
    try {
      return await pollActorRun(runId, params, context?.signal)
    } catch (error) {
      return {
        success: false,
        output: { success: false, runId, status: 'UNKNOWN' },
        error: `Error polling the actor run: ${getErrorMessage(error)}`,
      }
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the actor run succeeded' },
    runId: { type: 'string', description: 'APIFY run ID' },
    status: { type: 'string', description: 'Run status (SUCCEEDED, FAILED, etc.)' },
    datasetId: { type: 'string', description: 'Dataset ID containing results' },
    items: { type: 'array', description: 'Dataset items (if completed)' },
  },
}
