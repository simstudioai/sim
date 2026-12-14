import { autodeskGraphQlHeaders, readAutodeskGraphQl } from '@/tools/autodesk/graphql'
import {
  type AutodeskRegion,
  autodeskApiUrl,
  MFG_REGIONS,
  resolveAutodeskRegion,
} from '@/tools/autodesk/shared'
import type { ToolConfig } from '@/tools/types'

/** The Manufacturing Data Model v3 GraphQL endpoint. 3-legged (user) tokens only. */
export const MFG_DATA_MODEL_GRAPHQL_URL = autodeskApiUrl('/mfg/v3/graphql/public')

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

/**
 * The region param, documenting the narrower MFG set. Open to the model because the documented
 * cross-region flow feeds the region List Hubs (All Regions) returns back into later calls; the
 * value is checked against {@link MFG_REGIONS} before it reaches the header.
 */
export const MFG_REGION_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: `Data center region of the hub: ${MFG_REGIONS.join(', ')}. Defaults to US. Hubs in other regions are not supported. For a hub in one of these regions, pass the region List Hubs with All Regions returned; every call about that hub's projects, items, and designs needs it.`,
} as const satisfies ToolConfig['params'][string]
