import type {
  FreshserviceRecordActionParams,
  FreshserviceRecordIdResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceRecordKind,
  freshserviceRecordPath,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceRestoreRecordTool: ToolConfig<
  FreshserviceRecordActionParams,
  FreshserviceRecordIdResponse
> = {
  id: 'freshservice_restore_record',
  name: 'Freshservice Restore Problem, Change or Release',
  description:
    'Restore a deleted problem, change or release from the trash. Links removed when a problem was deleted are not restored.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    recordType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Record type: problem, change or release',
    },
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the problem, change or release, such as 12 or PRB-12',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, `${freshserviceRecordPath(params)}/restore`),
    method: 'PUT',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      recordType: freshserviceRecordKind(params?.recordType),
      recordId: parseFreshserviceId(params?.recordId) ?? '',
    },
  }),
  outputs: {
    recordType: { type: 'string', description: 'problem, change or release' },
    recordId: { type: 'string', description: 'ID of the restored record' },
  },
}
