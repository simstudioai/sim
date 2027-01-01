import { filterUndefined, isRecordLike } from '@sim/utils/object'
import { PAYPAL_DISPUTE_WARNING_PROPERTIES, PAYPAL_LINK_PROPERTIES } from '@/tools/paypal/outputs'
import type {
  PaypalDisputeActionResponse,
  PaypalDisputeEvidenceParams,
  PaypalDisputeIdParams,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonArray, readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'

/** The dispute ID every dispute action takes. */
const PAYPAL_DISPUTE_ID_PARAM = {
  disputeId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Dispute ID, such as PP-D-27803',
  },
} as const satisfies ToolConfig['params']

/** The `return_shipping_address_info.address` param of actions that can name a return address. */
export const PAYPAL_RETURN_ADDRESS_PARAM = {
  returnShippingAddress: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Where the buyer returns the item, when a return is needed: {"address_line_1": "173 Drury Lane", "admin_area_2": "San Jose", "admin_area_1": "CA", "postal_code": "95131", "country_code": "US"}',
  },
} as const satisfies ToolConfig['params']

const WARNINGS_OUTPUT = {
  type: 'array',
  description: 'Non-blocking warnings PayPal returned, such as document checks',
  items: { type: 'object', properties: PAYPAL_DISPUTE_WARNING_PROPERTIES },
} as const satisfies ToolOutputProperty

/** The `return_shipping_address_info` of a dispute action, from a JSON address object. */
export function paypalReturnAddress(value: unknown) {
  const address = readJsonObject(value, 'returnShippingAddress must be a JSON object')
  return address ? { address } : undefined
}

/**
 * A POST to `/v1/customer/disputes/{id}/{action}` with a JSON body. Each action answers with the
 * HATEOAS links to the dispute (`subsequent_action`, or `escalate_response` with links only).
 * The actions also take documents as multipart uploads; these tools send JSON only.
 *
 * @see https://developer.paypal.com/docs/api/customer-disputes/v1/
 */
export function paypalDisputeActionTool<P extends PaypalDisputeIdParams>(definition: {
  id: string
  name: string
  description: string
  action: string
  params: ToolConfig<P, PaypalDisputeActionResponse>['params']
  body: (params: P) => Record<string, unknown>
  /** Whether the response is `subsequent_action`, which can carry non-blocking warnings. */
  returnsWarnings: boolean
}): ToolConfig<P, PaypalDisputeActionResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    oauth: PAYPAL_OAUTH,
    errorExtractor: PAYPAL_ERROR_EXTRACTOR,
    params: { ...PAYPAL_AUTH_PARAMS, ...PAYPAL_DISPUTE_ID_PARAM, ...definition.params },
    request: {
      ...PAYPAL_WRITE,
      url: (params) =>
        paypalUrl(
          params.domain,
          `/v1/customer/disputes/${paypalId(params.disputeId, 'disputeId')}/${definition.action}`
        ),
      method: 'POST',
      headers: (params) => paypalHeaders(params),
      body: (params) => filterUndefined(definition.body(params)),
    },
    transformResponse: async (response, params) => {
      const data = await readPaypalJson(response)
      return {
        success: true,
        output: {
          disputeId: String(params?.disputeId ?? '').trim(),
          links: pickPaypalList(data.links, PAYPAL_LINK_PROPERTIES),
          ...(definition.returnsWarnings
            ? { warnings: pickPaypalList(data.warnings, PAYPAL_DISPUTE_WARNING_PROPERTIES) }
            : {}),
        },
      }
    },
    outputs: {
      disputeId: { type: 'string', description: 'ID of the dispute acted on' },
      links: {
        type: 'array',
        description: 'HATEOAS links to the dispute, such as self to read it again',
        items: { type: 'object', properties: PAYPAL_LINK_PROPERTIES },
      },
      ...(definition.returnsWarnings ? { warnings: WARNINGS_OUTPUT } : {}),
    },
  }
}

const MAX_EVIDENCES = 100

/** The `evidences` array of Provide Evidence and Appeal: at least one evidence object. */
function paypalEvidences(value: unknown): Record<string, unknown>[] {
  const evidences = readJsonArray(value, 'evidences must be a JSON array of evidence objects')
  if (!evidences?.length) throw new Error('evidences needs at least one evidence')
  if (evidences.length > MAX_EVIDENCES) {
    throw new Error(`evidences takes at most ${MAX_EVIDENCES} entries`)
  }
  return evidences.map((entry) => {
    if (!isRecordLike(entry)) throw new Error('Each evidence must be a JSON object')
    return entry
  })
}

/**
 * Provide Evidence and Appeal send the same `evidences` body: evidence objects with
 * `evidence_type`, `evidence_info` (tracking_info, refund_ids), `notes` and `item_id`, and an
 * optional return address.
 */
export function paypalDisputeEvidenceTool(definition: {
  id: string
  name: string
  description: string
  action: 'provide-evidence' | 'appeal'
}): ToolConfig<PaypalDisputeEvidenceParams, PaypalDisputeActionResponse> {
  return paypalDisputeActionTool<PaypalDisputeEvidenceParams>({
    ...definition,
    params: {
      evidences: {
        type: 'json',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Evidence objects, at most 100: [{"evidence_type": "PROOF_OF_FULFILLMENT", "evidence_info": {"tracking_info": [{"carrier_name": "UPS", "tracking_number": "1Z999AA10123456784"}]}, "notes": "Delivered on 2025-01-03"}]. Use refund_ids in evidence_info for PROOF_OF_REFUND',
      },
      ...PAYPAL_RETURN_ADDRESS_PARAM,
    },
    body: (params) => ({
      evidences: paypalEvidences(params.evidences),
      return_shipping_address_info: paypalReturnAddress(params.returnShippingAddress),
    }),
    returnsWarnings: true,
  })
}
