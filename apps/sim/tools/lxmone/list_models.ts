import { toArray, toRecord } from '@sim/utils/object'
import type {
  LxmoneListModelsParams,
  LxmoneListModelsResponse,
  LxmoneModelSummary,
} from '@/tools/lxmone/types'
import { extractLxmoneErrorMessage, LXMONE_BASE_URL } from '@/tools/lxmone/utils'
import type { ToolConfig } from '@/tools/types'

export const lxmoneListModelsTool: ToolConfig<LxmoneListModelsParams, LxmoneListModelsResponse> = {
  id: 'lxmone_list_models',
  name: 'lxmone.xyz List Models',
  description:
    'Fetch the live public lxmone.xyz model catalog with availability, protocol, and USD pricing (no API key required).',
  version: '1.0.0',
  effect: 'read',
  params: {
    purpose: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional purpose filter: image, video, language, or audio',
    },
    availableOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      default: true,
      description: 'When true (default), return only currently available models',
    },
  },
  request: {
    url: `${LXMONE_BASE_URL}/api/v1/docs/model-catalog?lang=en`,
    method: 'GET',
    headers: () => ({
      Accept: 'application/json',
    }),
  },
  transformResponse: async (response, params) => {
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      return {
        success: false,
        output: {
          generatedAt: null,
          total: 0,
          models: [],
        },
        error: extractLxmoneErrorMessage(
          payload,
          `lxmone.xyz model catalog request failed with status ${response.status}`
        ),
      }
    }

    const root = toRecord(payload)
    const data = toRecord(root.data)
    const generatedAt = typeof data.generated_at === 'string' ? data.generated_at : null
    const onlyAvailable = params?.availableOnly !== false
    const purposeFilter = params?.purpose?.trim().toLowerCase() || ''

    const models: LxmoneModelSummary[] = []
    for (const entry of toArray(data.models)) {
      const record = toRecord(entry)
      const name = typeof record.name === 'string' ? record.name.trim() : ''
      if (!name) continue

      const available = record.available === true
      if (onlyAvailable && !available) continue

      const purpose = typeof record.purpose === 'string' ? record.purpose.trim() : null
      if (purposeFilter && (purpose?.toLowerCase() ?? '') !== purposeFilter) continue

      const pricingUsd = toRecord(record.pricing_usd)
      const description =
        (typeof record.description_en === 'string' && record.description_en.trim()) ||
        (typeof record.description === 'string' && record.description.trim()) ||
        null

      models.push({
        name,
        family: typeof record.family === 'string' ? record.family : null,
        purpose,
        protocolId: typeof record.protocol_id === 'string' ? record.protocol_id : null,
        billingMode: typeof record.billing_mode === 'string' ? record.billing_mode : null,
        available,
        description,
        pricingSummary: typeof pricingUsd.summary === 'string' ? pricingUsd.summary : null,
        fromUsd:
          typeof pricingUsd.from_usd === 'number' && Number.isFinite(pricingUsd.from_usd)
            ? pricingUsd.from_usd
            : null,
      })
    }

    return {
      success: true,
      output: {
        generatedAt,
        total: models.length,
        models,
      },
    }
  },
  outputs: {
    generatedAt: {
      type: 'string',
      description: 'Timestamp when the catalog snapshot was generated',
      nullable: true,
    },
    total: {
      type: 'number',
      description: 'Number of matching models returned',
    },
    models: {
      type: 'array',
      description: 'Matching models from the lxmone.xyz catalog',
      items: {
        type: 'json',
        properties: {
          name: { type: 'string', description: 'Model ID' },
          family: { type: 'string', description: 'Model family', nullable: true },
          purpose: { type: 'string', description: 'Model purpose category', nullable: true },
          protocolId: { type: 'string', description: 'API protocol identifier', nullable: true },
          billingMode: { type: 'string', description: 'Billing mode', nullable: true },
          available: { type: 'boolean', description: 'Whether the model is currently available' },
          description: { type: 'string', description: 'English model description', nullable: true },
          pricingSummary: {
            type: 'string',
            description: 'USD pricing summary string',
            nullable: true,
          },
          fromUsd: {
            type: 'number',
            description: 'Starting USD unit price',
            nullable: true,
          },
        },
      },
    },
  },
}
