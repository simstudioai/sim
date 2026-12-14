import type { IruDeviceActionResponse, IruDeviceParams } from '@/tools/iru/types'
import {
  IRU_ACTION_OUTPUTS,
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_OAUTH,
  IRU_REDIRECT_POLICY,
  iruConfirmParam,
  iruDevicePath,
  iruHeaders,
  iruUrl,
  requireIruConfirmation,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

type IruDeviceAction =
  | 'blankpush'
  | 'clearpasscode'
  | 'dailycheckin'
  | 'disablelostmode'
  | 'enablelostmode'
  | 'erase'
  | 'restart'
  | 'setname'
  | 'shutdown'
  | 'unlockaccount'

interface IruDeviceActionDefinition<P extends IruDeviceParams> {
  id: string
  name: string
  description: string
  action: IruDeviceAction
  /** Required of a disruptive action: the field a person turns on, and what doing so agrees to. */
  confirm?: { param: keyof P & string; action: string; description: string }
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
  const { confirm } = definition
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    oauth: IRU_OAUTH,
    params: {
      ...IRU_AUTH_PARAMS,
      ...IRU_DEVICE_ID_PARAM,
      ...(confirm ? { [confirm.param]: iruConfirmParam(confirm.description) } : {}),
      ...definition.params,
    },
    request: {
      url: (params) => {
        if (confirm) requireIruConfirmation(params[confirm.param], confirm.action)
        return iruUrl(params, iruDevicePath(params.deviceId, `action/${definition.action}`))
      },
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
