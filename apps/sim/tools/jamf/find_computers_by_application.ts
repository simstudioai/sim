import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfFindComputersByApplicationParams,
  JamfFindComputersByApplicationResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfClassicArray,
  jamfClassicEntries,
  jamfClassicRecord,
  jamfOAuth,
  jamfReadRequest,
  jamfRecords,
  jamfText,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { OutputProperty, ToolConfig } from '@/tools/types'

type ComputerRef = JamfFindComputersByApplicationResponse['output']['uniqueComputers'][number]
type UnparsedVersion = NonNullable<
  JamfFindComputersByApplicationResponse['output']['unparsedVersions']
>[number]

/** The Classic endpoint has no paging, so each list of Macs returned is cut at this length. */
const MAX_COMPUTERS = 500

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

/** A path segment the URL parser would read as a directory step rather than a name. */
function pathSegment(value: string, name: string): string {
  if (value === '.' || value === '..') throw new Error(`${name} cannot be . or ..`)
  return encodeURIComponent(value)
}

function computers(value: unknown): ComputerRef[] {
  return jamfClassicEntries(value, 'computer').map((computer) => ({
    id: toNumberOrNull(computer.id),
    name: toStringOrNull(computer.name),
    udid: toStringOrNull(computer.udid),
    serialNumber: toStringOrNull(computer.serial_number),
  }))
}

const COMPUTER_ITEM = {
  type: 'object',
  properties: {
    id: { type: 'number', description: 'Jamf Pro computer ID', nullable: true },
    name: { type: 'string', description: 'Computer name', nullable: true },
    udid: { type: 'string', description: 'UDID', nullable: true },
    serialNumber: { type: 'string', description: 'Serial number', nullable: true },
  },
} as const satisfies NonNullable<OutputProperty['items']>

/** @see https://developer.jamf.com/jamf-pro/reference/findcomputerapplicationsbyname */
export const jamfFindComputersByApplicationTool: ToolConfig<
  JamfFindComputersByApplicationParams,
  JamfFindComputersByApplicationResponse
> = {
  id: 'jamf_find_computers_by_application',
  name: 'Jamf Find Computers by Application',
  description: `Find the Macs with an app installed, grouped by version. Enter a below version to list the Macs on an older version; versions it cannot compare are listed separately rather than guessed. Compare on the short version string, such as 12.4.1. For a widely installed app, enter a version or below version: each list stops at ${MAX_COMPUTERS} Macs. Needs the Classic privilege Read - Advanced Computer Searches`,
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
      const path = `/computerapplications/application/${pathSegment(name, 'Application name')}`
      return jamfUrl(
        params.instanceUrl,
        'JSSResource',
        version ? `${path}/version/${pathSegment(version, 'Version')}` : path
      )
    },
  },
  transformResponse: async (response, params) => {
    const record = jamfClassicRecord(await readJamfRecord(response), 'computer_applications')
    if (record.versions === undefined && record.unique_computers === undefined) {
      throw new Error('Jamf Pro returned an unexpected response')
    }
    const versions = jamfRecords(jamfClassicArray(record.versions, 'version')).map((item) => {
      const version = 'version' in item ? item.version : item
      if (!isRecordLike(version)) throw new Error('Jamf Pro returned an unexpected response')
      const { number } = version
      if ((number === undefined || number === null) && version.computers === undefined) {
        throw new Error('Jamf Pro returned an unexpected response')
      }
      return {
        number: typeof number === 'number' ? String(number) : toStringOrNull(number),
        computers: computers(version.computers),
      }
    })
    const limit = params ? belowLimit(params) : null
    let matchingComputers: ComputerRef[] | null = null
    let unparsedVersions: UnparsedVersion[] | null = null
    if (limit) {
      const matched = new Map<string, ComputerRef>()
      unparsedVersions = []
      for (const version of versions) {
        const parts = version.number === null ? null : versionParts(version.number)
        if (!parts) {
          unparsedVersions.push({
            version: version.number,
            computerCount: version.computers.length,
          })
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
    let truncated = false
    const capped = (list: ComputerRef[]): ComputerRef[] => {
      if (list.length <= MAX_COMPUTERS) return list
      truncated = true
      return list.slice(0, MAX_COMPUTERS)
    }
    return {
      success: true,
      output: {
        versions: versions.map((version) => ({
          number: version.number,
          computerCount: version.computers.length,
          ...(!limit && { computers: capped(version.computers) }),
        })),
        uniqueComputers: capped(computers(record.unique_computers)),
        matchingComputers: matchingComputers && capped(matchingComputers),
        unparsedVersions,
        truncated,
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
          number: { type: 'string', description: 'Version', nullable: true },
          computerCount: { type: 'number', description: 'How many Macs have this version' },
          computers: {
            type: 'array',
            description: 'Macs on this version; left out when a below version is entered',
            optional: true,
            items: COMPUTER_ITEM,
          },
        },
      },
    },
    uniqueComputers: {
      type: 'array',
      description: 'Every Mac with the app, once each',
      items: COMPUTER_ITEM,
    },
    matchingComputers: {
      type: 'array',
      description: 'With a below version: the Macs on an older version, once each',
      nullable: true,
      items: COMPUTER_ITEM,
    },
    unparsedVersions: {
      type: 'array',
      description: 'With a below version: installed versions that could not be compared',
      nullable: true,
      items: {
        type: 'object',
        properties: {
          version: {
            type: 'string',
            description: 'Version as Jamf Pro reports it, or null when it sent no version number',
            nullable: true,
          },
          computerCount: { type: 'number', description: 'How many Macs have this version' },
        },
      },
    },
    truncated: {
      type: 'boolean',
      description: `Whether a list of Macs was cut at ${MAX_COMPUTERS}`,
    },
  },
}
