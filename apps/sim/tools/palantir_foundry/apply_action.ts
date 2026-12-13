import { toStringOrNull } from '@sim/utils/coerce'
import { EDITS_OUTPUT, VALIDATION_OUTPUT } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryApplyActionParams,
  FoundryApplyActionResponse,
} from '@/tools/palantir_foundry/types'
import {
  describeInvalid,
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryUrl,
  foundryWritePost,
  mapEdits,
  mapValidation,
  ontologyParam,
  ontologyPath,
  optionalJsonObject,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryApplyActionTool: ToolConfig<
  FoundryApplyActionParams,
  FoundryApplyActionResponse
> = {
  id: 'palantir_foundry_apply_action',
  name: 'Palantir Foundry Apply Action',
  description: 'Apply a Foundry action to create, change, or delete objects.',
  version: '1.0.0',
  effect: 'write',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    actionType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Action type API name, from List Action Types',
    },
    parameters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Action parameters keyed by parameter ID, e.g. {"workOrder":"WO-1042","priority":"HIGH"}',
    },
    returnEdits: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return the objects and links the action changed (default true)',
    },
  },
  request: {
    ...foundryWritePost,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${ontologyPath(params)}/actions/${segment(params.actionType, 'actionType')}/apply`
      ),
    body: (params) => ({
      parameters: optionalJsonObject(params.parameters, 'parameters') ?? {},
      options: {
        mode: 'VALIDATE_AND_EXECUTE',
        returnEdits: params.returnEdits === false ? 'NONE' : 'ALL',
      },
    }),
  },
  transformResponse: async (response) => {
    const body = await readRecord(response)
    const validation = mapValidation(body.validation)
    const output = {
      operationId: toStringOrNull(body.operationId),
      validation,
      edits: mapEdits(body.edits),
      returnValue: body.returnValue ?? null,
    }
    // Foundry answers 200 even when it refuses the action; only the validation result says so.
    if (validation?.result === 'INVALID') {
      return { success: false, output, error: describeInvalid(validation) }
    }
    return { success: true, output }
  },
  outputs: {
    operationId: { type: 'string', description: 'RID of the operation', nullable: true },
    validation: VALIDATION_OUTPUT,
    edits: EDITS_OUTPUT,
    returnValue: { type: 'json', description: 'Value the action returned, if any', nullable: true },
  },
}
