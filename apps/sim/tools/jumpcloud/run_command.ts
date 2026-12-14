import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  JumpCloudRunCommandParams,
  JumpCloudRunCommandResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudConfirmParam,
  jumpcloudDeviceIds,
  jumpcloudHeaders,
  jumpcloudRequiredId,
  jumpcloudV1Url,
  requireJumpCloudConfirmation,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

export const jumpcloudRunCommandTool: ToolConfig<
  JumpCloudRunCommandParams,
  JumpCloudRunCommandResponse
> = {
  id: 'jumpcloud_run_command',
  name: 'JumpCloud Run Command',
  description:
    'Run a command saved in JumpCloud on the listed devices only, with whatever access the command is set up to use.',
  version: '1.0.0',
  effect: 'write',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    commandId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the saved JumpCloud command',
    },
    deviceIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Comma-separated JumpCloud device (system) IDs to run the command on, as returned by Search Devices',
    },
    confirmRunCommand: jumpcloudConfirmParam('run this command on the listed devices'),
  },
  request: {
    url: (params) => {
      requireJumpCloudConfirmation(params.confirmRunCommand, 'Confirm Run Command')
      return jumpcloudV1Url(params, '/runCommand')
    },
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => ({
      _id: jumpcloudRequiredId(params.commandId, 'Command ID'),
      systemIds: jumpcloudDeviceIds(params.deviceIds),
    }),
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: { enabled: false },
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        deviceIds: jumpcloudDeviceIds(params?.deviceIds),
        queueIds: toArray<string>(data.queueIds),
        workflowInstanceId: toStringOrNull(data.workflowInstanceId),
      },
    }
  },
  outputs: {
    deviceIds: {
      type: 'array',
      description: 'The devices the command was sent to',
      items: { type: 'string' },
    },
    queueIds: {
      type: 'array',
      description: 'IDs of the queued command runs',
      items: { type: 'string' },
    },
    workflowInstanceId: {
      type: 'string',
      description: 'ID JumpCloud gave this run',
      nullable: true,
    },
  },
}
