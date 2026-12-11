import { duoRequest } from '@/tools/duo/request'
import type { DuoGetAuthStatusParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, DUO_OUTCOME_OUTPUTS, readDuoRecord } from '@/tools/duo/utils'
import { readAuthOutcome } from '@/tools/duo/verification'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoGetAuthStatusTool: ToolConfig<DuoGetAuthStatusParams, ToolResponse> = {
  id: 'duo_get_auth_status',
  name: 'Duo Get Push Status',
  description:
    'Check how a Duo push sent without waiting ended. Waits briefly for the next update, so call it again while the result is waiting.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    txid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Transaction ID from Send Push',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: '/auth/v2/auth_status',
    query: { txid: params.txid.trim() },
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: readAuthOutcome(record) }
  },
  outputs: {
    ...DUO_OUTCOME_OUTPUTS,
    status: {
      type: 'string',
      description: 'Detail from Duo, such as pushed, timeout, or fraud',
      optional: true,
    },
    statusMessage: { type: 'string', description: 'Readable detail from Duo', optional: true },
  },
}
