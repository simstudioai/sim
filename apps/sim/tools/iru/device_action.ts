import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruDeviceActionResponse, IruDeviceParams } from '@/tools/iru/types'
import {
  IRU_ACTION_OUTPUTS,
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_OAUTH,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

type IruDeviceAction =
  | 'blankpush'
  | 'clearpasscode'
  | 'dailycheckin'
  | 'disablelostmode'
  | 'enablelostmode'
  | 'erase'
  | 'playlostmodesound'
  | 'reinstallagent'
  | 'renewmdmprofile'
  | 'restart'
  | 'setname'
  | 'shutdown'
  | 'unlockaccount'
  | 'updatelocation'

interface IruDeviceActionDefinition<P extends IruDeviceParams> {
  id: string
  name: string
  description: string
  action: IruDeviceAction
  params?: ToolConfig<P, IruDeviceActionResponse>['params']
  body?: (params: P) => Record<string, unknown>
}

/**
 * Builds a device command tool. Commands are never retried, since a lost reply does not show
 * whether Iru took the command, and a 200 does not confirm the device ran it.
 */
export function createIruDeviceActionTool<P extends IruDeviceParams>(
  definition: IruDeviceActionDefinition<P>
): ToolConfig<P, IruDeviceActionResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.IRU_ERRORS,
    oauth: IRU_OAUTH,
    params: {
      ...IRU_AUTH_PARAMS,
      ...IRU_DEVICE_ID_PARAM,
      ...definition.params,
    },
    request: {
      url: (params) =>
        iruUrl(params, iruDevicePath(params.deviceId, `action/${definition.action}`)),
      method: 'POST',
      headers: iruHeaders,
      body: definition.body,
      redirectPolicy: () => IRU_REDIRECT_POLICY,
      retry: { enabled: false },
    },
    transformResponse: async () => ({ success: true, output: { accepted: true } }),
    outputs: IRU_ACTION_OUTPUTS,
  }
}
