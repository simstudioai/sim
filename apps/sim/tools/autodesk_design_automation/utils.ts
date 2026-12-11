/**
 * Request helpers shared by the Autodesk Design Automation (Automation API v3) tools.
 *
 * Design Automation runs in three separate regions (US, India, Germany), each with its own
 * engines, Activities, nickname, and WorkItems. Every call goes to the unified
 * `https://developer.api.autodesk.com/da/v3` base and picks the region with the `region` header;
 * the legacy `/da/us-east/v3` base ignores that header, so it is never used here.
 *
 * @see https://aps.autodesk.com/en/docs/design-automation/v3/developers_guide/support-for-regionalization/
 */

import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
  AUTODESK_REGION_DROPDOWN_OPTIONS,
  AUTODESK_REGION_PARAM,
  type AutodeskRegion,
  autodeskApiUrl,
  autodeskHeaders,
  resolveAutodeskRegion,
} from '@/tools/autodesk/shared'
import type {
  DesignAutomationAuthParams,
  DesignAutomationWorkItemOutput,
} from '@/tools/autodesk_design_automation/types'
import type { OAuthConfig, ToolConfig, ToolOutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The regions Design Automation runs in. Engines other than Fusion exist in US only. */
const DESIGN_AUTOMATION_REGIONS = ['US', 'IND', 'DEU'] as const satisfies readonly AutodeskRegion[]

type DesignAutomationRegion = (typeof DESIGN_AUTOMATION_REGIONS)[number]

function isDesignAutomationRegion(value: string): value is DesignAutomationRegion {
  return (DESIGN_AUTOMATION_REGIONS as readonly string[]).includes(value)
}

/** Region dropdown options for the block: the connection default plus the three DA regions. */
export const DESIGN_AUTOMATION_REGION_DROPDOWN_OPTIONS = AUTODESK_REGION_DROPDOWN_OPTIONS.filter(
  (option) => option.id === '' || isDesignAutomationRegion(option.id)
)

/**
 * The region a Design Automation call is sent to: an explicit `region`, else the app credential's
 * saved default region, else US. A region Design Automation does not run in (for example EMEA,
 * which a credential saved for other Autodesk APIs may carry) fails with a message naming the
 * three it does, instead of silently landing in another region's data.
 */
export function resolveDesignAutomationRegion(
  region?: string | null,
  credentialRegion?: string | null
): DesignAutomationRegion {
  const resolved = resolveAutodeskRegion(region, credentialRegion)
  if (isDesignAutomationRegion(resolved)) return resolved
  const source = region?.trim() ? 'Region' : "The credential's default region"
  throw new Error(
    `${source} ${resolved} is not a Design Automation region. Design Automation runs only in ${DESIGN_AUTOMATION_REGIONS.join(', ')}: set Region to one of them.`
  )
}

/**
 * A unified Design Automation v3 URL for a path such as `/engines`. The page token goes back
 * URL-encoded as a whole: the API returns it already percent-encoded (`...%3D`), and the official
 * SDK encodes it again (`%253D`), which is the only form recorded working against the live API.
 */
export function designAutomationUrl(path: string, page?: string | null): string {
  const url = autodeskApiUrl(`/da/v3${path}`)
  const token = page?.trim()
  if (!token) return url
  return `${url}?page=${encodeURIComponent(token)}`
}

/** Headers for a Design Automation call: bearer auth, JSON accept, and the `region` header. */
export function designAutomationHeaders(
  params: DesignAutomationAuthParams,
  contentType?: string
): Record<string, string> {
  return autodeskHeaders({
    accessToken: params.accessToken,
    region: resolveDesignAutomationRegion(params.region, params.credentialRegion),
    regionHeader: 'region',
    contentType,
  })
}

/**
 * A fully qualified engine or Activity ID (`owner.name+alias`, e.g. `Autodesk.Revit+2024`),
 * trimmed. GET engines/:id and activities/:id answer 404 for an unqualified ID, so that case
 * fails here with a clearer message.
 */
export function requireFullyQualifiedId(value: string | undefined, label: string): string {
  const id = value?.trim() ?? ''
  if (!id) throw new Error(`${label} is required`)
  if (!/^[^.+]+\.[^+]+\+.+$/.test(id)) {
    throw new Error(
      `${label} must be fully qualified as owner.name+alias (for example Autodesk.Revit+2024)`
    )
  }
  return id
}

/**
 * A fully qualified engine or Activity ID encoded as one path segment. The `+` before the alias
 * stays literal, as the official SDK sends it (a legal path character, never a space in a path).
 */
export function fullyQualifiedIdSegment(value: string, label: string): string {
  return safeUrlPathSegment(requireFullyQualifiedId(value, label), label).replace(/%2B/g, '+')
}

/** An unqualified Activity name (no owner, no alias), encoded as one path segment. */
export function unqualifiedActivitySegment(value: string): string {
  const name = value?.trim() ?? ''
  if (name.includes('+') || name.includes('.')) {
    throw new Error(
      'Activity name must be unqualified: just the name, without the owner prefix or +alias (for example MyActivity)'
    )
  }
  return safeUrlPathSegment(name, 'Activity name')
}

/**
 * Credential policy for the WorkItem endpoints, which accept a user connection or an app-only
 * credential. `code:all` is optional for user connections, so it is checked per tool. The
 * resolved `credentialType` tells Run WorkItem whether the Activity signature a user connection
 * needs is required.
 */
export const AUTODESK_DESIGN_AUTOMATION_OAUTH = {
  ...AUTODESK_OAUTH,
  requiredScopes: ['code:all'],
  authoritativeParams: ['credentialType'],
} as const satisfies OAuthConfig

/** The auth and region params every Design Automation tool takes. */
export const DESIGN_AUTOMATION_AUTH_PARAMS = {
  accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
  credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
  region: {
    ...AUTODESK_REGION_PARAM,
    description: `Design Automation region: ${DESIGN_AUTOMATION_REGIONS.join(', ')}. Defaults to the connection's region, else US. Each region has its own engines, Activities, and WorkItems.`,
  },
} as const satisfies ToolConfig['params']

/** The page-token param of the list endpoints. */
export const DESIGN_AUTOMATION_PAGE_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: 'Pagination token (nextPageToken from the previous call) to fetch the next page',
} as const satisfies ToolConfig['params'][string]

/** The `paginationToken` of a list page, or null on the last page (empty or missing). */
export function nextPageTokenOf(body: unknown): string | null {
  if (!isRecordLike(body)) return null
  const token = body.paginationToken
  return typeof token === 'string' && token.trim() ? token : null
}

/** The `data` items of a list page. */
export function pageItems(body: unknown): unknown[] {
  return toArray(toRecord(body).data)
}

/** The string items of a list page whose `data` is an array of IDs. */
export function pageIds(body: unknown): string[] {
  return pageItems(body).filter((id): id is string => typeof id === 'string')
}

export const NEXT_PAGE_TOKEN_OUTPUT = {
  type: 'string',
  description: 'Token for the next page, or null on the last page',
  nullable: true,
} as const satisfies ToolOutputProperty

/** WorkItem statuses that will not change again. */
export const TERMINAL_WORK_ITEM_STATUSES = new Set<string>([
  'cancelled',
  'failedLimitProcessingTime',
  'failedDownload',
  'failedInstructions',
  'failedUpload',
  'failedUploadOptional',
  'failedLimitDataSize',
  'success',
])

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Maps a `WorkItemStatus` body (POST workitems, GET workitems/:id, or the onComplete callback). */
export function mapWorkItemStatus(body: unknown): DesignAutomationWorkItemOutput {
  const data = toRecord(body)
  const stats = toRecord(data.stats)
  return {
    id: stringOrNull(data.id) ?? '',
    status: stringOrNull(data.status) ?? 'unknown',
    progress: stringOrNull(data.progress),
    reportUrl: stringOrNull(data.reportUrl),
    debugInfoUrl: stringOrNull(data.debugInfoUrl),
    activityId: stringOrNull(data.activityId),
    stats: {
      timeQueued: stringOrNull(stats.timeQueued),
      timeDownloadStarted: stringOrNull(stats.timeDownloadStarted),
      timeInstructionsStarted: stringOrNull(stats.timeInstructionsStarted),
      timeInstructionsEnded: stringOrNull(stats.timeInstructionsEnded),
      timeUploadEnded: stringOrNull(stats.timeUploadEnded),
      timeFinished: stringOrNull(stats.timeFinished),
      bytesDownloaded: numberOrNull(stats.bytesDownloaded),
      bytesUploaded: numberOrNull(stats.bytesUploaded),
    },
  }
}

/** Outputs of every tool that returns a `WorkItemStatus`. */
export const WORK_ITEM_OUTPUTS = {
  id: { type: 'string', description: 'WorkItem ID' },
  status: {
    type: 'string',
    description:
      'WorkItem status: pending, inprogress, success, cancelled, failedLimitProcessingTime, failedDownload, failedInstructions, failedUpload, failedUploadOptional, or failedLimitDataSize',
  },
  progress: {
    type: 'string',
    description: 'Free-text progress reported while the WorkItem runs',
    nullable: true,
  },
  reportUrl: {
    type: 'string',
    description:
      'Signed URL of the WorkItem report (report.txt), present once processing ends. It expires, and each status check returns a fresh one',
    nullable: true,
  },
  debugInfoUrl: {
    type: 'string',
    description: 'Signed URL of debug information, when Design Automation provides one',
    nullable: true,
  },
  activityId: {
    type: 'string',
    description: 'Fully qualified ID of the Activity the WorkItem runs, when returned',
    nullable: true,
  },
  stats: {
    type: 'object',
    description: 'WorkItem timing and transfer statistics (timestamps are ISO 8601 UTC)',
    properties: {
      timeQueued: { type: 'string', description: 'When the WorkItem was queued', nullable: true },
      timeDownloadStarted: {
        type: 'string',
        description: 'When input downloads started',
        nullable: true,
      },
      timeInstructionsStarted: {
        type: 'string',
        description: 'When the engine started processing',
        nullable: true,
      },
      timeInstructionsEnded: {
        type: 'string',
        description: 'When the engine finished processing',
        nullable: true,
      },
      timeUploadEnded: {
        type: 'string',
        description: 'When output uploads finished',
        nullable: true,
      },
      timeFinished: { type: 'string', description: 'When the WorkItem finished', nullable: true },
      bytesDownloaded: {
        type: 'number',
        description: 'Bytes downloaded for inputs',
        nullable: true,
      },
      bytesUploaded: { type: 'number', description: 'Bytes uploaded for outputs', nullable: true },
    },
  },
} as const satisfies Record<string, ToolOutputProperty>
