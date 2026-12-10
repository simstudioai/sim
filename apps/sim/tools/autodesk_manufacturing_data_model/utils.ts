import { autodeskGraphQlHeaders, readAutodeskGraphQl } from '@/tools/autodesk/graphql'
import {
  AUTODESK_REGION_DROPDOWN_OPTIONS,
  type AutodeskRegion,
  autodeskApiUrl,
  resolveAutodeskRegion,
} from '@/tools/autodesk/shared'
import type { ToolConfig } from '@/tools/types'

/** The Manufacturing Data Model v3 GraphQL endpoint. 3-legged (user) tokens only. */
export const MFG_DATA_MODEL_GRAPHQL_URL = autodeskApiUrl('/mfg/v3/graphql/public')

/**
 * The regions the Manufacturing Data Model `region` header is documented for: US (the default),
 * India, and Germany (developers_guide/support-for-regionalization). Other APS regions are refused
 * before the request rather than sent to an undocumented route.
 */
const MFG_REGIONS = ['US', 'IND', 'DEU'] as const satisfies readonly AutodeskRegion[]

/** Region dropdown options for the Manufacturing Data Model block: blank (US) plus MFG_REGIONS. */
export const MFG_REGION_DROPDOWN_OPTIONS = AUTODESK_REGION_DROPDOWN_OPTIONS.filter(
  (option) => option.id === '' || (MFG_REGIONS as readonly string[]).includes(option.id)
).map((option) => (option.id === '' ? { ...option, label: 'Default (US)' } : option))

/** The validated region for a Manufacturing Data Model call; blank means US. */
function resolveMfgRegion(region?: string | null): AutodeskRegion {
  const resolved = resolveAutodeskRegion(region)
  if (!(MFG_REGIONS as readonly string[]).includes(resolved)) {
    throw new Error(
      `The Manufacturing Data Model supports only the ${MFG_REGIONS.join(', ')} regions; got "${resolved}".`
    )
  }
  return resolved
}

/** Headers for a Manufacturing Data Model call. */
export function mfgHeaders(params: { accessToken: string; region?: string }) {
  return autodeskGraphQlHeaders(params.accessToken, resolveMfgRegion(params.region))
}

/** Reads a Manufacturing Data Model GraphQL response, surfacing `errors[]` as a failure. */
export function readMfgGraphQl(response: Response) {
  return readAutodeskGraphQl(response)
}

/** The region param, documenting the narrower MFG set. */
export const MFG_REGION_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-only',
  description: `Data center region of the hub: ${MFG_REGIONS.join(', ')}. Defaults to US. Use List Hubs with All Regions to find a hub's region.`,
} as const satisfies ToolConfig['params'][string]
