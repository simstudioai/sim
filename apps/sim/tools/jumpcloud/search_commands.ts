import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudSearchCommandsResponse,
  JumpCloudSearchParams,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudSearchBody,
  jumpcloudV1Url,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

/** A saved command, without its script text, which can hold credentials. */
function mapJumpCloudCommand(value: unknown) {
  const command = toRecord(value)
  return {
    id: toStringOrNull(command._id),
    name: toStringOrNull(command.name),
    description: toStringOrNull(command.description),
    commandType: toStringOrNull(command.commandType),
    launchType: toStringOrNull(command.launchType),
    trigger: toStringOrNull(command.trigger),
    schedule: toStringOrNull(command.schedule),
    scheduleRepeatType: toStringOrNull(command.scheduleRepeatType),
    managedBy: toStringOrNull(command.managedBy),
    createdAt: toStringOrNull(command.createdAt),
    updatedAt: toStringOrNull(command.updatedAt),
  }
}

export const jumpcloudSearchCommandsTool: ToolConfig<
  JumpCloudSearchParams,
  JumpCloudSearchCommandsResponse
> = {
  id: 'jumpcloud_search_commands',
  name: 'JumpCloud Search Commands',
  description:
    'Find saved JumpCloud commands by partial name and/or an exact-match filter, to get the command ID Run Command needs. The script text is not returned. Returns one page; use skip to read the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    searchTerm: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text to match partially, such as part of a command name',
    },
    searchFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated fields the search term is matched against. Defaults to name',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Exact-match filter as JSON, such as [{"launchType":"repeated"}] or {"or":[{"launchType":"repeated"},{"launchType":"one-time"}]}',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) => jumpcloudV1Url(params, '/search/commands', jumpcloudPageQuery(params)),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => jumpcloudSearchBody(params, ['name']),
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        commands: toArray(data.results).map(mapJumpCloudCommand),
        totalCount: toNumberOrNull(data.totalCount),
      },
    }
  },
  outputs: {
    commands: {
      type: 'array',
      description: 'Saved commands on this page',
      items: {
        type: 'json',
        properties: {
          id: { type: 'string', description: 'Command ID', nullable: true },
          name: { type: 'string', description: 'Command name', nullable: true },
          description: { type: 'string', description: 'Command description', nullable: true },
          commandType: {
            type: 'string',
            description: 'Operating system the command is for',
            nullable: true,
          },
          launchType: { type: 'string', description: 'How the command runs', nullable: true },
          trigger: { type: 'string', description: 'Trigger that runs the command', nullable: true },
          schedule: { type: 'string', description: 'Crontab schedule', nullable: true },
          scheduleRepeatType: {
            type: 'string',
            description: 'When the command repeats',
            nullable: true,
          },
          managedBy: {
            type: 'string',
            description: 'Owner type: enterprise or organization',
            nullable: true,
          },
          createdAt: { type: 'string', description: 'When it was created', nullable: true },
          updatedAt: { type: 'string', description: 'When it was last updated', nullable: true },
        },
      },
    },
    totalCount: {
      type: 'number',
      description: 'Total commands matching the search',
      nullable: true,
    },
  },
}
