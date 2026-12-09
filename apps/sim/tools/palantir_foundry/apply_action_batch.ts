import { EDITS_OUTPUT } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryApplyActionBatchParams,
  FoundryApplyActionBatchResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryUrl,
  foundryWritePost,
  mapEdits,
  ontologyParam,
  ontologyPath,
  readRecord,
  requiredJsonObjects,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryApplyActionBatchTool: ToolConfig<
  FoundryApplyActionBatchParams,
  FoundryApplyActionBatchResponse
> = {
  id: 'palantir_foundry_apply_action_batch',
  name: 'Palantir Foundry Apply Action Batch',
  description: 'Apply the same Foundry action many times in one call, up to 20 for most actions.',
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
    requests: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Array of parameter objects, one per action, e.g. [{"workOrder":"WO-1042"},{"workOrder":"WO-1043"}]',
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
        `${ontologyPath(params)}/actions/${segment(params.actionType, 'actionType')}/applyBatch`
      ),
    body: (params) => ({
      requests: requiredJsonObjects(params.requests, 'requests').map((parameters) => ({
        parameters,
      })),
      options: { returnEdits: params.returnEdits === false ? 'NONE' : 'ALL' },
    }),
  },
  transformResponse: async (response) => {
    return { success: true, output: { edits: mapEdits((await readRecord(response)).edits) } }
  },
  outputs: {
    edits: EDITS_OUTPUT,
  },
}
