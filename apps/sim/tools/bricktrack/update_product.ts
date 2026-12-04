import { toRecord } from '@sim/utils/object'
import type {
  BrickTrackUpdateProductParams,
  BrickTrackUpdateProductResponse,
} from '@/tools/bricktrack/types'
import { BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/bricktrack/types'
import { mapBrickTrackProduct } from '@/tools/bricktrack/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const bricktrackUpdateProductTool: ToolConfig<
  BrickTrackUpdateProductParams,
  BrickTrackUpdateProductResponse
> = {
  id: 'bricktrack_update_product',
  name: 'BrickTrack Update Tracked Product',
  description:
    "Change a tracked product's target price, check interval, drop alerts, or pause and resume its checks.",
  version: '1.0.0',
  effect: 'write',

  params: {
    productId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Id of the tracked product, returned when it was added',
    },
    targetPrice: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Email the owner when the price goes at or below this amount; leave empty to keep the current one',
    },
    intervalMinutes: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Minutes between two checks: 5, 30, 60, 360, 720, 1440 (1440 = daily); leave empty to keep the current one',
    },
    alertOnDrop: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email the owner when the price drops or the product is back in stock',
    },
    paused: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'true stops checking (and charging) for now; false resumes',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'BrickTrack API key',
    },
  },

  request: {
    url: (params) =>
      `https://www.bricktrack.dev/api/v1/products/${safeUrlPathSegment(params.productId, 'productId')}`,
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      ...(params.targetPrice != null && { target_price: params.targetPrice }),
      ...(params.intervalMinutes != null && { interval_minutes: params.intervalMinutes }),
      ...(params.alertOnDrop != null && { alert_on_drop: params.alertOnDrop }),
      ...(params.paused != null && { paused: params.paused }),
    }),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        ...mapBrickTrackProduct(data),
      },
    }
  },

  outputs: {
    ...BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES,
  },
}
