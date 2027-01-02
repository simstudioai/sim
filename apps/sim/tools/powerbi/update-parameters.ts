import { isRecordLike } from '@sim/utils/object'
import type {
  PowerBIParameterUpdate,
  PowerBIUpdateParametersParams,
  PowerBIUpdateResponse,
} from '@/tools/powerbi/types'
import {
  discardPowerBIBody,
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  powerBIHeaders,
  powerBIUrl,
} from '@/tools/powerbi/utils'
import { parseJsonParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

const MAX_PARAMETERS_PER_REQUEST = 100

function updateDetails(
  value: PowerBIUpdateParametersParams['updateDetails']
): PowerBIParameterUpdate[] {
  const parsed = parseJsonParam(value, 'updateDetails')
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('updateDetails must list at least one parameter')
  }
  if (parsed.length > MAX_PARAMETERS_PER_REQUEST) {
    throw new Error(`Power BI accepts at most ${MAX_PARAMETERS_PER_REQUEST} parameters per request`)
  }
  const names = new Set<string>()
  return parsed.map((entry: unknown) => {
    if (!isRecordLike(entry)) throw new Error('Each parameter update needs a name')
    const { name, newValue } = entry
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error('Each parameter update needs a name')
    }
    if (
      typeof newValue !== 'string' &&
      typeof newValue !== 'number' &&
      typeof newValue !== 'boolean'
    ) {
      throw new Error(`Parameter ${name} needs a newValue`)
    }
    if (names.has(name)) throw new Error(`Parameter ${name} is listed twice`)
    names.add(name)
    return { name, newValue: String(newValue) }
  })
}

export const powerbiUpdateParametersTool: ToolConfig<
  PowerBIUpdateParametersParams,
  PowerBIUpdateResponse
> = {
  id: 'powerbi_update_parameters',
  name: 'Power BI Update Parameters',
  description:
    'Set new values for Power Query parameters of a semantic model, up to 100 per request. The caller must own the model; names are case-sensitive and must exist, and Any and Binary parameters cannot be updated. Refresh the model afterwards to apply the values (without enhanced metadata, wait 30 minutes first).',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    datasetId: POWERBI_DATASET_ID_PARAM,
    updateDetails: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Parameters to update, e.g. [{"name":"DatabaseName","newValue":"NewDB"},{"name":"MaxId","newValue":"5678"}]',
    },
  },
  request: {
    url: (params) =>
      powerBIUrl([
        'groups',
        params.groupId,
        'datasets',
        params.datasetId,
        'Default.UpdateParameters',
      ]),
    method: 'POST',
    headers: (params) => powerBIHeaders(params.accessToken),
    body: (params) => ({ updateDetails: updateDetails(params.updateDetails) }),
  },
  transformResponse: (response) => discardPowerBIBody(response, { updated: true }),
  outputs: {
    updated: { type: 'boolean', description: 'Whether Power BI accepted the parameter update' },
  },
}
