import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfFindComputersByApplicationParams,
  JamfFindComputersByApplicationResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfClassicRecord,
  jamfOAuth,
  jamfOptionalClassicList,
  jamfReadRequest,
  jamfText,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

type ComputerRef = JamfFindComputersByApplicationResponse['output']['uniqueComputers'][number]

/** A version's numbers, or null when any dot-separated part is not a plain number. */
function versionParts(version: string): number[] | null {
  const parts = version.trim().split('.')
  return parts.every((part) => /^\d{1,15}$/.test(part)) ? parts.map(Number) : null
}

/** Compares part by part, so 9.10 is above 9.9 and 1.2 equals 1.2.0. */
function isBelow(parts: number[], limit: number[]): boolean {
  for (let index = 0; index < Math.max(parts.length, limit.length); index++) {
    const part = parts[index] ?? 0
    const bound = limit[index] ?? 0
    if (part !== bound) return part < bound
  }
  return false
}

function belowLimit(params: JamfFindComputersByApplicationParams): number[] | null {
  const below = jamfText(params.belowVersion)
  if (!below) return null
  if (jamfText(params.version)) {
    throw new Error('Enter an exact version or a below version, not both')
  }
  const limit = versionParts(below)
  if (!limit) throw new Error('Below version must be numbers separated by dots, such as 12.4.1')
  return limit
}

function computers(value: unknown): ComputerRef[] {
  return jamfOptionalClassicList(value, 'computer').map((computer) => ({
    id: toNumberOrNull(computer.id),
    name: toStringOrNull(computer.name),
    udid: toStringOrNull(computer.udid),
    serialNumber: toStringOrNull(computer.serial_number),
  }))
}

export const jamfFindComputersByApplicationTool: ToolConfig<
  JamfFindComputersByApplicationParams,
  JamfFindComputersByApplicationResponse
> = {
  id: 'jamf_find_computers_by_application',
  name: 'Jamf Find Computers by Application',
  description:
    'Find the Macs with an app installed, grouped by version. Enter a below version to list the Macs on an older version; versions it cannot compare are listed separately rather than guessed. Compare on the short version string, such as 12.4.1',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    applicationName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'App name as Jamf Pro inventory shows it, such as Google Chrome.app',
    },
    version: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only Macs on exactly this version',
    },
    belowVersion: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also list the Macs on any version older than this one, such as 12.4.1',
    },
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) => {
      belowLimit(params)
      const name = jamfText(params.applicationName)
      if (!name) throw new Error('Application name is required')
      const version = jamfText(params.version)
      const path = `/computerapplications/application/${encodeURIComponent(name)}`
      return jamfUrl(
        params.instanceUrl,
        'JSSResource',
        version ? `${path}/version/${encodeURIComponent(version)}` : path
      )
    },
  },
  transformResponse: async (response, params) => {
    const record = jamfClassicRecord(await readJamfRecord(response), 'computer_applications')
    if (!Array.isArray(record.versions)) {
      throw new Error('Jamf Pro returned an unexpected response')
    }
    const versions = record.versions.map((entry) => {
      const item = toRecord(entry)
      const version = isRecordLike(item.version) ? item.version : item
      return { number: toStringOrNull(version.number), computers: computers(version.computers) }
    })
    const limit = params ? belowLimit(params) : null
    let matchingComputers: ComputerRef[] | null = null
    let unparsedVersions: string[] | null = null
    if (limit) {
      const matched = new Map<string, ComputerRef>()
      unparsedVersions = []
      for (const version of versions) {
        const parts = version.number === null ? null : versionParts(version.number)
        if (!parts) {
          unparsedVersions.push(version.number ?? '')
          continue
        }
        if (!isBelow(parts, limit)) continue
        for (const computer of version.computers) {
          const key = String(computer.id ?? computer.udid ?? computer.name)
          if (!matched.has(key)) matched.set(key, computer)
        }
      }
      matchingComputers = [...matched.values()]
    }
    return {
      success: true,
      output: {
        versions,
        uniqueComputers: computers(record.unique_computers),
        matchingComputers,
        unparsedVersions,
      },
    }
  },
  outputs: {
    versions: {
      type: 'array',
      description: 'Installed versions, each with its Macs',
      items: {
        type: 'object',
        properties: {
          number: { type: 'string', description: 'Version' },
          computers: {
            type: 'array',
            description: 'Macs on this version (id, name, udid, serialNumber)',
          },
        },
      },
    },
    uniqueComputers: {
      type: 'array',
      description: 'Every Mac with the app, once each (id, name, udid, serialNumber)',
    },
    matchingComputers: {
      type: 'array',
      description: 'With a below version: the Macs on an older version, once each',
      nullable: true,
    },
    unparsedVersions: {
      type: 'array',
      description: 'With a below version: installed versions that could not be compared',
      nullable: true,
    },
  },
}
