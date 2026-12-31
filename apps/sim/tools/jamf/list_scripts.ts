import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListScriptsParams, JamfListScriptsResponse, JamfScript } from '@/tools/jamf/types'
import {
  JAMF_SCRIPT_PARAMETERS,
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

/** Script bodies can be long and can hold secrets an admin pasted in, so they are capped. */
const MAX_SCRIPT_CONTENTS = 10_000

function readScript(entry: Record<string, unknown>, includeContents: boolean): JamfScript {
  const script: JamfScript = {
    id: jamfIdText(entry.id),
    name: toStringOrNull(entry.name),
    info: toStringOrNull(entry.info),
    notes: toStringOrNull(entry.notes),
    priority: toStringOrNull(entry.priority),
    categoryName: toStringOrNull(entry.categoryName),
    ...Object.fromEntries(
      JAMF_SCRIPT_PARAMETERS.map((label) => [label, toStringOrNull(entry[label])])
    ),
    osRequirements: toStringOrNull(entry.osRequirements),
  }
  if (!includeContents) return script
  const contents = toStringOrNull(entry.scriptContents)
  return {
    ...script,
    scriptContents: contents?.slice(0, MAX_SCRIPT_CONTENTS) ?? null,
    scriptContentsTruncated: (contents?.length ?? 0) > MAX_SCRIPT_CONTENTS,
  }
}

/** @see https://developer.jamf.com/jamf-pro/reference/get_v1-scripts */
export const jamfListScriptsTool: ToolConfig<JamfListScriptsParams, JamfListScriptsResponse> = {
  id: 'jamf_list_scripts',
  name: 'Jamf List Scripts',
  description:
    'List the scripts in Jamf Pro with their parameter labels. Script contents are left out unless asked for. No API runs a script on a Mac; a policy runs it',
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
      description: 'Only scripts with this name; use * as a wildcard, such as *update*',
    },
    categoryName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only scripts in this category',
    },
    includeContents: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: `Also return each script's contents, cut at ${MAX_SCRIPT_CONTENTS.toLocaleString('en-US')} characters`,
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(params.instanceUrl, 'api', '/v1/scripts', {
        filter: jamfRsql([
          ['name', '==', params.nameFilter],
          ['categoryName', '==', params.categoryName],
        ]),
        ...jamfPage(params),
      }),
  },
  transformResponse: async (response, params) => {
    const { results, totalCount } = await readJamfPage(response)
    const includeContents = params?.includeContents === true
    return {
      success: true,
      output: { scripts: results.map((entry) => readScript(entry, includeContents)), totalCount },
    }
  },
  outputs: {
    scripts: {
      type: 'array',
      description: 'Scripts on this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Script ID', nullable: true },
          name: { type: 'string', description: 'Name', nullable: true },
          info: {
            type: 'string',
            description: 'Information shown with the script',
            nullable: true,
          },
          notes: { type: 'string', description: 'Notes', nullable: true },
          priority: {
            type: 'string',
            description: 'When it runs in a policy: BEFORE, AFTER, or AT_REBOOT',
            nullable: true,
          },
          categoryName: { type: 'string', description: 'Category', nullable: true },
          ...Object.fromEntries(
            JAMF_SCRIPT_PARAMETERS.map((label) => [
              label,
              { type: 'string', description: `Label of script ${label}`, nullable: true },
            ])
          ),
          osRequirements: {
            type: 'string',
            description: 'macOS versions it runs on',
            nullable: true,
          },
          scriptContents: {
            type: 'string',
            description: 'Script body, only when Include Contents is on',
            optional: true,
            nullable: true,
          },
          scriptContentsTruncated: {
            type: 'boolean',
            description: 'Whether the script body was cut short',
            optional: true,
          },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
