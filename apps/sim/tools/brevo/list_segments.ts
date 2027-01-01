import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_PAGE_COUNT_OUTPUT, BREVO_SEGMENT_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoPageParams, BrevoSegmentsPageResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-segments */
export const brevoListSegmentsTool: ToolConfig<BrevoPageParams, BrevoSegmentsPageResponse> = {
  id: 'brevo_list_segments',
  name: 'Brevo List Segments',
  description: 'List contact segments, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: { ...BREVO_AUTH_PARAMS, ...brevoPageParams(10, 50) },
  request: {
    ...BREVO_READ,
    url: (params) => brevoUrl('/contacts/segments', brevoPageQuery(params, 50)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        segments: toArray(data.segments).map((segment) =>
          pickBrevo(segment, BREVO_SEGMENT_PROPERTIES)
        ),
        count: toNumberOrNull(data.count),
      },
    }
  },
  outputs: {
    segments: {
      type: 'array',
      description: 'Segments on this page',
      items: { type: 'object', properties: BREVO_SEGMENT_PROPERTIES },
    },
    count: BREVO_PAGE_COUNT_OUTPUT,
  },
}
