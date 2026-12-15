import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfListExtensionAttributesParams,
  JamfListExtensionAttributesResponse,
} from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfIdText,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfRsql,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * The definitions name two types differently from computer inventory; they are read with
 * inventory's names, so a definition matches the values Get Computer returns.
 */
const INVENTORY_NAMES: Record<string, string> = {
  DATE: 'DATE_TIME',
  DIRECTORY_SERVICE_ATTRIBUTE_MAPPING: 'LDAP',
}

function inventoryName(value: unknown): string | null {
  const name = toStringOrNull(value)
  return name === null ? null : (INVENTORY_NAMES[name] ?? name)
}

/** A pop-up attribute's choices: none when Jamf leaves them out, refused when not a list of text. */
function popupChoices(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (
    !Array.isArray(value) ||
    !value.every((choice): choice is string => typeof choice === 'string')
  ) {
    throw new Error('Jamf Pro returned an unexpected response')
  }
  return value
}

export const jamfListExtensionAttributesTool: ToolConfig<
  JamfListExtensionAttributesParams,
  JamfListExtensionAttributesResponse
> = {
  id: 'jamf_list_extension_attributes',
  name: 'Jamf List Extension Attributes',
  description:
    'List the custom inventory fields defined for computers, with their type and pop-up choices. Types use the names computer inventory uses: DATE_TIME and LDAP',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only attributes with this name; use * as a wildcard, such as *Owner*',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v1/computer-extension-attributes', {
        filter: jamfRsql([['name', '==', params.nameFilter]]),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        extensionAttributes: results.map((entry) => ({
          id: jamfIdText(entry.id),
          name: toStringOrNull(entry.name),
          description: toStringOrNull(entry.description),
          dataType: inventoryName(entry.dataType),
          inputType: inventoryName(entry.inputType),
          enabled: toBooleanOrNull(entry.enabled),
          inventoryDisplayType: toStringOrNull(entry.inventoryDisplayType),
          popupMenuChoices: popupChoices(entry.popupMenuChoices),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    extensionAttributes: {
      type: 'array',
      description: 'Extension attributes on this page',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Definition ID, as in a computer record',
            nullable: true,
          },
          name: { type: 'string', description: 'Name', nullable: true },
          description: { type: 'string', description: 'Description', nullable: true },
          dataType: {
            type: 'string',
            description: 'STRING, INTEGER, or DATE_TIME',
            nullable: true,
          },
          inputType: {
            type: 'string',
            description: 'SCRIPT, TEXT, POPUP, or LDAP',
            nullable: true,
          },
          enabled: { type: 'boolean', description: 'Whether it is collected', nullable: true },
          inventoryDisplayType: {
            type: 'string',
            description: 'Inventory section it shows in',
            nullable: true,
          },
          popupMenuChoices: {
            type: 'array',
            description: 'Choices of a pop-up attribute',
            items: { type: 'string', description: 'Choice' },
          },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
