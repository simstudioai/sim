import { toArray, toRecord } from '@sim/utils/object'
import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationGetActivityParams,
  DesignAutomationGetActivityResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  DESIGN_AUTOMATION_AUTH_PARAMS,
  designAutomationHeaders,
  designAutomationUrl,
  fullyQualifiedIdSegment,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

function strings(value: unknown): string[] {
  return toArray(value).filter((item): item is string => typeof item === 'string')
}

export const autodeskDesignAutomationGetActivityTool: ToolConfig<
  DesignAutomationGetActivityParams,
  DesignAutomationGetActivityResponse
> = {
  id: 'autodesk_design_automation_get_activity',
  name: 'Autodesk Design Automation Get Activity',
  description:
    'Get a Design Automation Activity by its fully qualified ID: its engine, command line, AppBundles, and the parameters a WorkItem must supply as arguments. Needs an app-only credential with code:all.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    activityId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fully qualified Activity ID (owner.name+alias), e.g. AutoCAD.PlotToPDF+prod or MyNickname.MyActivity+prod',
    },
  },
  request: {
    url: (params) =>
      designAutomationUrl(
        `/activities/${fullyQualifiedIdSegment(params.activityId, 'Activity ID')}`
      ),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        id: typeof data.id === 'string' ? data.id : (params?.activityId.trim() ?? ''),
        engine: typeof data.engine === 'string' ? data.engine : null,
        description: typeof data.description === 'string' ? data.description : null,
        version: typeof data.version === 'number' ? data.version : null,
        commandLine: strings(data.commandLine),
        appbundles: strings(data.appbundles),
        parameters: toRecord(data.parameters),
        settings: toRecord(data.settings),
      },
    }
  },
  outputs: {
    id: { type: 'string', description: 'Activity ID' },
    engine: {
      type: 'string',
      description: 'Fully qualified ID of the engine the Activity runs on',
      nullable: true,
    },
    description: { type: 'string', description: 'Activity description', nullable: true },
    version: { type: 'number', description: 'Activity version number', nullable: true },
    commandLine: {
      type: 'array',
      description: 'Command lines the engine runs',
      items: { type: 'string', description: 'Command line' },
    },
    appbundles: {
      type: 'array',
      description: 'Fully qualified IDs of the AppBundles the Activity loads',
      items: { type: 'string', description: 'Fully qualified AppBundle ID' },
    },
    parameters: {
      type: 'json',
      description:
        'Map of parameter name to definition: verb (get, head, put, post, patch, read), localName, zip, ondemand, description, required. Each name is a key for the WorkItem arguments',
    },
    settings: {
      type: 'json',
      description:
        'Map of setting name to either a string setting (value, isEnvironmentVariable) or a URL setting (url, headers, verb)',
    },
  },
}
