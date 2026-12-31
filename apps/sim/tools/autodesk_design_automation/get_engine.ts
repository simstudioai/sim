import { toRecord } from '@sim/utils/object'
import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationGetEngineParams,
  DesignAutomationGetEngineResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  DESIGN_AUTOMATION_AUTH_PARAMS,
  designAutomationHeaders,
  designAutomationUrl,
  fullyQualifiedIdSegment,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDesignAutomationGetEngineTool: ToolConfig<
  DesignAutomationGetEngineParams,
  DesignAutomationGetEngineResponse
> = {
  id: 'autodesk_design_automation_get_engine',
  name: 'Autodesk Design Automation Get Engine',
  description:
    'Get the product version, description, and version number of a Design Automation engine by its fully qualified ID. Needs an app-only credential with code:all.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    engineId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Fully qualified engine ID (owner.name+version), e.g. Autodesk.AutoCAD+24',
    },
  },
  request: {
    url: (params) =>
      designAutomationUrl(`/engines/${fullyQualifiedIdSegment(params.engineId, 'Engine ID')}`),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        id: typeof data.id === 'string' ? data.id : (params?.engineId.trim() ?? ''),
        productVersion: typeof data.productVersion === 'string' ? data.productVersion : null,
        description: typeof data.description === 'string' ? data.description : null,
        version: typeof data.version === 'number' ? data.version : null,
        priorityPass: data.priorityPass === true,
      },
    }
  },
  outputs: {
    id: { type: 'string', description: 'Fully qualified engine ID' },
    productVersion: {
      type: 'string',
      description: 'Version of the desktop product the engine runs, e.g. 23.00',
      nullable: true,
    },
    description: { type: 'string', description: 'Engine description', nullable: true },
    version: { type: 'number', description: 'Engine version number', nullable: true },
    priorityPass: {
      type: 'boolean',
      description: 'Whether the engine accepts priority (P1) WorkItems (beta)',
    },
  },
}
