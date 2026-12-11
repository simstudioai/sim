import { isRecordLike } from '@sim/utils/object'
import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationAlias,
  DesignAutomationListActivityAliasesParams,
  DesignAutomationListActivityAliasesResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  DESIGN_AUTOMATION_AUTH_PARAMS,
  DESIGN_AUTOMATION_PAGE_PARAM,
  designAutomationHeaders,
  designAutomationUrl,
  NEXT_PAGE_TOKEN_OUTPUT,
  nextPageTokenOf,
  pageItems,
  unqualifiedActivitySegment,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** `receiver` is one ID or a list of IDs the alias is shared with. */
function receiversOf(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : []
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function mapAlias(item: unknown): DesignAutomationAlias | null {
  if (!isRecordLike(item) || typeof item.id !== 'string') return null
  return {
    id: item.id,
    version: typeof item.version === 'number' ? item.version : null,
    receiver: receiversOf(item.receiver),
  }
}

export const autodeskDesignAutomationListActivityAliasesTool: ToolConfig<
  DesignAutomationListActivityAliasesParams,
  DesignAutomationListActivityAliasesResponse
> = {
  id: 'autodesk_design_automation_list_activity_aliases',
  name: 'Autodesk Design Automation List Activity Aliases',
  description:
    "List the aliases (such as prod or dev) of one of the app's own Design Automation Activities, with the Activity version each alias points to and who it is shared with. Needs an app-only credential with code:all.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: {
    ...DESIGN_AUTOMATION_AUTH_PARAMS,
    activityName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        "Unqualified name of one of the app's own Activities, without owner or alias, e.g. MyActivity",
    },
    page: DESIGN_AUTOMATION_PAGE_PARAM,
  },
  request: {
    url: (params) =>
      designAutomationUrl(
        `/activities/${unqualifiedActivitySegment(params.activityName)}/aliases`,
        params.page
      ),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return {
      success: true,
      output: {
        aliases: pageItems(data)
          .map(mapAlias)
          .filter((alias): alias is DesignAutomationAlias => alias !== null),
        nextPageToken: nextPageTokenOf(data),
      },
    }
  },
  outputs: {
    aliases: {
      type: 'array',
      description: 'Aliases of the Activity',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Alias name, e.g. prod' },
          version: {
            type: 'number',
            description: 'Activity version the alias points to',
            nullable: true,
          },
          receiver: {
            type: 'array',
            description: 'Nicknames or client IDs the alias is shared with (empty when private)',
            items: { type: 'string', description: 'Nickname or client ID' },
          },
        },
      },
    },
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
