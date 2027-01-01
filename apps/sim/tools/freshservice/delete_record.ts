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

export const freshserviceDeleteRecordTool: ToolConfig<
  FreshserviceRecordActionParams,
  FreshserviceRecordIdResponse
> = {
  id: 'freshservice_delete_record',
  name: 'Freshservice Delete Problem, Change or Release',
  description:
    'Move a problem, change or release to the trash; Restore Problem, Change or Release brings it back. Deleting a problem unlinks its incidents, changes and assets.',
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
    url: (params) => freshserviceUrl(params.domain, freshserviceRecordPath(params)),
    method: 'DELETE',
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
    recordId: { type: 'string', description: 'ID of the deleted record' },
  },
}
