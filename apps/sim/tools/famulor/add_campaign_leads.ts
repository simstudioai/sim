import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  FamulorAddCampaignLeadsParams,
  FamulorAddCampaignLeadsResponse,
} from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_LEAD_OUTPUT_PROPERTIES,
  FAMULOR_OAUTH,
  famulorJsonHeaders,
  famulorUrl,
  mapFamulorLead,
  optionalText,
  parseFamulorJsonObject,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Normalizes one lead of a bulk list to the API's {phone, email, name, custom_fields}. */
function bulkLead(value: unknown, index: number): Record<string, unknown> {
  const lead = toRecord(value)
  const phone = optionalText(lead.phone)
  if (!phone) throw new Error(`Leads[${index}] needs a phone number`)
  const out: Record<string, unknown> = { phone }
  const email = optionalText(lead.email)
  if (email) out.email = email
  const name = optionalText(lead.name)
  if (name) out.name = name
  const custom = lead.custom_fields ?? lead.customFields
  if (custom !== undefined && custom !== null) {
    out.custom_fields = parseFamulorJsonObject(custom, `Leads[${index}] custom fields`)
  }
  return out
}

function parseBulkLeads(value: unknown): Record<string, unknown>[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    if (!value.trim()) return undefined
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error('Leads must be a JSON array of lead objects')
    }
  }
  const leads = Array.isArray(parsed) ? parsed : toRecord(parsed).leads
  if (!Array.isArray(leads)) throw new Error('Leads must be a JSON array of lead objects')
  if (leads.length === 0) return undefined
  if (leads.length > 1000) throw new Error('Leads can contain at most 1000 leads')
  return leads.map(bulkLead)
}

export const famulorAddCampaignLeadsTool: ToolConfig<
  FamulorAddCampaignLeadsParams,
  FamulorAddCampaignLeadsResponse
> = {
  id: 'famulor_add_campaign_leads',
  name: 'Famulor Add Campaign Leads',
  description:
    'Add one lead, or up to 1000 leads, to a Famulor campaign. Numbers on the Do-Not-Call list are added with status do_not_call and are never called.',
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
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone number of a single lead, normalized to E.164',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email of the single lead',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name of the single lead',
    },
    customFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom fields of the single lead, available to the assistant during the call',
    },
    leads: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Several leads as a JSON array, e.g. [{"phone": "+4915123456789", "name": "Max"}]. Use instead of the single-lead fields',
    },
  },

  request: {
    url: (params) =>
      famulorUrl(params, `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}/leads`),
    method: 'POST',
    headers: (params) => famulorJsonHeaders(params.accessToken),
    body: (params) => {
      const bulk = parseBulkLeads(params.leads)
      if (bulk) return bulk
      const phone = optionalText(params.phone)
      if (!phone) throw new Error('Provide a phone number, or a list of leads')
      const body: Record<string, unknown> = { phone }
      const email = optionalText(params.email)
      if (email) body.email = email
      const name = optionalText(params.name)
      if (name) body.name = name
      const customFields = parseFamulorJsonObject(params.customFields, 'Custom Fields')
      if (customFields) body.custom_fields = customFields
      return body
    },
  },

  transformResponse: async (response) => {
    const body = toRecord(await response.json())
    const meta = toRecord(body.meta)
    const isList = Array.isArray(body.data)
    return {
      success: true,
      output: {
        lead: isList ? null : mapFamulorLead(body.data),
        leads: isList ? toArray(body.data).map(mapFamulorLead) : [],
        created: toNumberOrNull(meta.created),
        dncFlagged: toNumberOrNull(meta.dnc_flagged),
        invalid: toNumberOrNull(meta.invalid),
      },
    }
  },

  outputs: {
    lead: {
      type: 'object',
      description: 'The created lead when one lead was added',
      nullable: true,
      properties: FAMULOR_LEAD_OUTPUT_PROPERTIES,
    },
    leads: {
      type: 'array',
      description: 'The created leads when a list of leads was added',
      items: { type: 'object', properties: FAMULOR_LEAD_OUTPUT_PROPERTIES },
    },
    created: { type: 'number', description: 'Leads created from a list', nullable: true },
    dncFlagged: {
      type: 'number',
      description: 'Leads flagged as Do-Not-Call from a list',
      nullable: true,
    },
    invalid: { type: 'number', description: 'Invalid rows in a list', nullable: true },
  },
}
