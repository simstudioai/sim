import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfListMobileDeviceExtensionAttributesParams,
  JamfListMobileDeviceExtensionAttributesResponse,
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
 * Lists the mobile device extension attribute definitions. Update Mobile Device sets one by its
 * `name`, with the definition's `dataType` as its `type`.
 *
 * @see https://developer.jamf.com/jamf-pro/reference/get_v1-mobile-device-extension-attributes
 */
export const jamfListMobileDeviceExtensionAttributesTool: ToolConfig<
  JamfListMobileDeviceExtensionAttributesParams,
  JamfListMobileDeviceExtensionAttributesResponse
> = {
  id: 'jamf_list_mobile_device_extension_attributes',
  name: 'Jamf List Mobile Device Extension Attributes',
  description:
    'List the mobile device extension attributes in Jamf Pro, to find the name and type Update Mobile Device takes',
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
      jamfUrl(params.instanceUrl, 'api', '/v1/mobile-device-extension-attributes', {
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
          id: { type: 'string', description: 'Definition ID', nullable: true },
          name: {
            type: 'string',
            description: 'Display name, the name Update Mobile Device takes',
            nullable: true,
          },
          description: { type: 'string', description: 'Description', nullable: true },
          dataType: {
            type: 'string',
            description: 'STRING, INTEGER, or DATE, the type Update Mobile Device takes',
            nullable: true,
          },
          inputType: {
            type: 'string',
            description:
              'How the value is collected: TEXT, POPUP, or DIRECTORY_SERVICE_ATTRIBUTE_MAPPING. Only TEXT and POPUP values can be set by hand',
            nullable: true,
          },
          inventoryDisplayType: {
            type: 'string',
            description: 'Inventory section the attribute is shown in, such as GENERAL',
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
