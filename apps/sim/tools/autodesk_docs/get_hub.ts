import { AUTODESK_OAUTH, ensureDataManagementProjectId } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetHubParams,
  AutodeskDocsGetHubResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  HUB_ID_PARAM,
  HUB_OUTPUT_PROPERTIES,
  mapHub,
  resourceOf,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsGetHubTool: ToolConfig<
  AutodeskDocsGetHubParams,
  AutodeskDocsGetHubResponse
> = {
  id: 'autodesk_docs_get_hub',
  name: 'Autodesk Docs Get Hub',
  description: 'Get one Autodesk hub by ID, including its type and the region it is stored in.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: { ...AUTODESK_DOCS_BASE_PARAMS, hubId: HUB_ID_PARAM },
  request: {
    url: (params) =>
      dataManagementUrl(
        `/project/v1/hubs/${encodeURIComponent(ensureDataManagementProjectId(params.hubId))}`
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { hub: mapHub(resourceOf(body)) } }
  },
  outputs: {
    hub: { type: 'json', description: 'The hub', properties: HUB_OUTPUT_PROPERTIES },
  },
}
