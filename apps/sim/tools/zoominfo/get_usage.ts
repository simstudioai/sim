import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { USAGE_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type { ZoomInfoBaseParams, ZoomInfoGetUsageResponse } from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoGetUsageTool: InternalToolConfig<
  ZoomInfoBaseParams,
  ZoomInfoGetUsageResponse
> = {
  id: 'zoominfo_get_usage',
  name: 'ZoomInfo Get Usage',
  description: 'Get the API usage and limits of the connected ZoomInfo user.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    const usage = extractDataArray(data).flatMap((record) => {
      const attributes = record.attributes as { usage?: Array<Record<string, unknown>> } | undefined
      return attributes?.usage ?? []
    })
    return { success: true, output: { usage } }
  },

  outputs: {
    usage: USAGE_OUTPUT,
  },
}
