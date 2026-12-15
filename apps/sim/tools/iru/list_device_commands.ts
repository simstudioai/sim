import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruDevicePageParams, IruListDeviceCommandsResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
  iruWholeNumber,
  readIruPage,
  textOrNull,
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
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    ...IRU_DEVICE_ID_PARAM,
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
        limit: iruWholeNumber(params.limit, 'Limit', 1, MAX_COMMANDS_PER_PAGE),
        offset: iruWholeNumber(params.offset, 'Offset', 0),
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
            uuid: textOrNull(command.uuid),
            commandType: textOrNull(command.command_type),
            requestType: textOrNull(command.request_type),
            status: toNumberOrNull(command.status),
            attempts: toNumberOrNull(command.attempts),
            dateRequested: textOrNull(command.date_requested),
            dateCompleted: textOrNull(command.date_completed),
            lastPushed: textOrNull(command.last_pushed),
            errorChain: toArray(command.error_chain),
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
          errorChain: {
            type: 'array',
            description: 'Errors the device reported for a failed command, as Iru returns them',
            items: { type: 'json' },
          },
        },
      },
    },
    count: { type: 'number', description: 'Total commands', nullable: true },
    hasMore: { type: 'boolean', description: 'Whether more commands follow this page' },
  },
}
