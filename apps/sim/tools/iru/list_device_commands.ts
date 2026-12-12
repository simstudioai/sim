import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type { IruDevicePageParams, IruListDeviceCommandsResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruLimit,
  iruOffset,
  iruUrl,
  readIruPage,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

const MAX_COMMANDS_PER_PAGE = 300

export const iruListDeviceCommandsTool: ToolConfig<
  IruDevicePageParams,
  IruListDeviceCommandsResponse
> = {
  id: 'iru_list_device_commands',
  name: 'Iru List Device Commands',
  description:
    'List the MDM commands sent to one Apple device in Iru and whether each is pending, running, done, or failed.',
  version: '1.0.0',
  effect: 'read',
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    deviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Iru device ID, as returned by List Devices',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Commands per page, 1 to ${MAX_COMMANDS_PER_PAGE}`,
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of commands to skip, for paging',
    },
  },
  request: {
    url: (params) =>
      iruUrl(params, iruDevicePath(params.deviceId, 'commands'), {
        limit: iruLimit(params.limit, MAX_COMMANDS_PER_PAGE),
        offset: iruOffset(params.offset),
      }),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response) => {
    const page = readIruPage(toRecord(await response.json()).commands)
    return {
      success: true,
      output: {
        commands: page.results.map((value) => {
          const command = toRecord(value)
          return {
            uuid: toStringOrNull(command.uuid),
            commandType: toStringOrNull(command.command_type),
            requestType: toStringOrNull(command.request_type),
            status: toNumberOrNull(command.status),
            attempts: toNumberOrNull(command.attempts),
            dateRequested: toStringOrNull(command.date_requested),
            dateCompleted: toStringOrNull(command.date_completed),
            lastPushed: toStringOrNull(command.last_pushed),
          }
        }),
        count: page.count,
        hasMore: page.hasMore,
      },
    }
  },
  outputs: {
    commands: {
      type: 'array',
      description: 'MDM commands on this page',
      items: {
        type: 'json',
        properties: {
          uuid: { type: 'string', description: 'Command ID', nullable: true },
          commandType: {
            type: 'string',
            description: 'Command type, such as DeviceLock',
            nullable: true,
          },
          requestType: { type: 'string', description: 'MDM request type', nullable: true },
          status: {
            type: 'number',
            description: '1 pending, 2 running, 3 completed, 4 failed, 5 "Not Now" from the device',
            nullable: true,
          },
          attempts: { type: 'number', description: 'Delivery attempts', nullable: true },
          dateRequested: { type: 'string', description: 'When it was requested', nullable: true },
          dateCompleted: { type: 'string', description: 'When it completed', nullable: true },
          lastPushed: { type: 'string', description: 'When it was last pushed', nullable: true },
        },
      },
    },
    count: { type: 'number', description: 'Total commands', nullable: true },
    hasMore: { type: 'boolean', description: 'Whether more commands follow this page' },
  },
}
