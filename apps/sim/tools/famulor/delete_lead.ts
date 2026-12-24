import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorDeleteLeadParams, FamulorDeleteLeadResponse } from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_OAUTH,
  famulorHeaders,
  famulorUrl,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const famulorDeleteLeadTool: ToolConfig<FamulorDeleteLeadParams, FamulorDeleteLeadResponse> =
  {
    id: 'famulor_delete_lead',
    name: 'Famulor Remove Campaign Lead',
    description:
      'Remove a lead from a Famulor campaign so it is no longer called. The Audience contact, its calls, and campaign history are kept.',
    version: '1.0.0',
    effect: 'write',
    oauth: FAMULOR_OAUTH,
    errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

    params: {
      ...FAMULOR_AUTH_PARAMS,
      campaignId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the campaign',
      },
      leadId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the lead to remove from the campaign',
      },
    },

    request: {
      url: (params) =>
        famulorUrl(
          params,
          `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}/leads/${safeUrlPathSegment(params.leadId, 'leadId')}`
        ),
      method: 'DELETE',
      headers: (params) => famulorHeaders(params.accessToken),
    },

    transformResponse: async (response) => {
      const data = toRecord(toRecord(await response.json()).data)
      return {
        success: true,
        output: {
          id: toStringOrNull(data.id),
          campaignId: toStringOrNull(data.campaign_id),
          removedFromCampaign: toBooleanOrNull(data.removed_from_campaign),
          deleted: toBooleanOrNull(data.deleted),
        },
      }
    },

    outputs: {
      id: { type: 'string', description: 'Lead ID', nullable: true },
      campaignId: { type: 'string', description: 'Campaign ID', nullable: true },
      removedFromCampaign: {
        type: 'boolean',
        description: 'Whether the lead was removed from the campaign',
        nullable: true,
      },
      deleted: {
        type: 'boolean',
        description: 'Always false: the Audience contact is retained',
        nullable: true,
      },
    },
  }
