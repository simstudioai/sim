import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfListComputerExtensionAttributesParams,
  JamfListComputerExtensionAttributesResponse,
} from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfText,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Lists the extension attribute definitions, whose IDs Update Computer takes as `definitionId`.
 * A definition's script is left out: it can be long and may hold secrets.
 *
 * @see https://developer.jamf.com/jamf-pro/reference/get_v1-computer-extension-attributes
 */
export const jamfListComputerExtensionAttributesTool: ToolConfig<
  JamfListComputerExtensionAttributesParams,
  JamfListComputerExtensionAttributesResponse
> = {
  id: 'jamf_list_computer_extension_attributes',
  name: 'Jamf List Computer Extension Attributes',
  description:
    'List the computer extension attributes in Jamf Pro, to find the definition ID Update Computer takes',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'RSQL filter on id or name, for example name=="*Owner*"',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as field:asc or field:desc on id or name, for example name:asc',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v1/computer-extension-attributes', {
        filter: jamfText(params.filter),
        sort: jamfText(params.sort),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        extensionAttributes: results.map((attribute) => ({
          id: toStringOrNull(attribute.id),
          name: toStringOrNull(attribute.name),
          description: toStringOrNull(attribute.description),
          dataType: toStringOrNull(attribute.dataType),
          inputType: toStringOrNull(attribute.inputType),
          inventoryDisplayType: toStringOrNull(attribute.inventoryDisplayType),
          enabled: toBooleanOrNull(attribute.enabled),
          popupMenuChoices: toArray(attribute.popupMenuChoices).flatMap((choice) =>
            typeof choice === 'string' ? [choice] : []
          ),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    extensionAttributes: {
      type: 'array',
      description: 'Extension attribute definitions on this page',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Definition ID, the definitionId Update Computer takes',
            nullable: true,
          },
          name: { type: 'string', description: 'Display name', nullable: true },
          description: { type: 'string', description: 'Description', nullable: true },
          dataType: { type: 'string', description: 'STRING, INTEGER, or DATE', nullable: true },
          inputType: {
            type: 'string',
            description:
              'How the value is collected: SCRIPT, TEXT, POPUP, or DIRECTORY_SERVICE_ATTRIBUTE_MAPPING. Only TEXT and POPUP values can be set by hand',
            nullable: true,
          },
          inventoryDisplayType: {
            type: 'string',
            description: 'Inventory section the attribute is shown in, such as GENERAL',
            nullable: true,
          },
          enabled: {
            type: 'boolean',
            description: 'Whether the attribute is enabled',
            nullable: true,
          },
          popupMenuChoices: {
            type: 'array',
            description: 'Allowed values of a POPUP attribute',
            items: { type: 'string' },
          },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
