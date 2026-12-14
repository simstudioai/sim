/**
 * Hosts, regions, request helpers, and error formatting shared by every Autodesk Platform
 * Services (APS) tool, the OAuth connector, and the app-only credential minter.
 *
 * APS serves every region from one host: the data center is picked by a request header, never by
 * the URL, so a region value can only ever select one of {@link AUTODESK_REGIONS} and can never
 * steer a request (or its token) to another server. Client-safe: no server-only imports.
 *
 * @see https://aps.autodesk.com/en/docs/oauth/v2/developers_guide/overview/
 */

import { isRecordLike } from '@sim/utils/object'
import type { OAuthConfig, ToolConfig } from '@/tools/types'

/**
 * The APS deployments a connection can live in. Only the commercial cloud exists today; a
 * separate deployment (a government cloud) would be one more row here, never a user-typed host.
 */
const AUTODESK_CLOUDS = {
  commercial: {
    label: 'Autodesk Platform Services',
    apiOrigin: 'https://developer.api.autodesk.com',
  },
} as const

type AutodeskCloudId = keyof typeof AUTODESK_CLOUDS

const DEFAULT_AUTODESK_CLOUD: AutodeskCloudId = 'commercial'

/** The OAuth 2.0 authorization endpoint for 3-legged (user) connections. */
export const AUTODESK_AUTHORIZE_URL = `${AUTODESK_CLOUDS.commercial.apiOrigin}/authentication/v2/authorize`

/** The token endpoint for every grant: authorization code, refresh token, and client credentials. */
export const AUTODESK_TOKEN_URL = `${AUTODESK_CLOUDS.commercial.apiOrigin}/authentication/v2/token`

/**
 * The OIDC user-info endpoint, as advertised by APS OIDC discovery
 * (`/.well-known/openid-configuration` → `userinfo_endpoint`). Needs a 3-legged token with
 * `openid`; without it APS answers 403 `invalid_scope`.
 * @see https://aps.autodesk.com/en/docs/profile/v2/developers_guide/custom_scopes/
 */
export const AUTODESK_USERINFO_URL = 'https://api.userprofile.autodesk.com/userinfo'

/**
 * Data centers APS stores project and object data in, as enumerated by the OSS, Model Derivative,
 * and ACC Admin `region` parameters. A runtime array so a stored or model-supplied value can be
 * checked against it before it reaches a header.
 */
export const AUTODESK_REGIONS = ['US', 'EMEA', 'AUS', 'CAN', 'DEU', 'IND', 'JPN', 'GBR'] as const

export type AutodeskRegion = (typeof AUTODESK_REGIONS)[number]

export const DEFAULT_AUTODESK_REGION: AutodeskRegion = 'US'

export const AUTODESK_REGION_LABELS: Record<AutodeskRegion, string> = {
  US: 'United States',
  EMEA: 'Europe, Middle East, and Africa',
  AUS: 'Australia',
  CAN: 'Canada',
  DEU: 'Germany',
  IND: 'India',
  JPN: 'Japan',
  GBR: 'United Kingdom',
}

/**
 * Dropdown options for a block's `region` subblock. The empty first option leaves the region to
 * the connection: an app-only credential's saved default region, otherwise US.
 */
export const AUTODESK_REGION_DROPDOWN_OPTIONS: Array<{ label: string; id: string }> = [
  { label: 'Connection default', id: '' },
  ...AUTODESK_REGIONS.map((region) => ({
    label: `${AUTODESK_REGION_LABELS[region]} (${region})`,
    id: region,
  })),
]

/** Region dropdown options for the Revit (AEC Data Model) operations: the blank option sends US. */
export const AEC_REGION_DROPDOWN_OPTIONS = AUTODESK_REGION_DROPDOWN_OPTIONS.map((option) =>
  option.id === '' ? { ...option, label: 'Default (US)' } : option
)

/** The regions Design Automation runs in. Engines other than Fusion exist in US only. */
export const DESIGN_AUTOMATION_REGIONS = [
  'US',
  'IND',
  'DEU',
] as const satisfies readonly AutodeskRegion[]

/** Region dropdown options for the Design Automation operations: the connection default plus their three regions. */
export const DESIGN_AUTOMATION_REGION_DROPDOWN_OPTIONS = AUTODESK_REGION_DROPDOWN_OPTIONS.filter(
  (option) =>
    option.id === '' || (DESIGN_AUTOMATION_REGIONS as readonly string[]).includes(option.id)
)

/**
 * The regions the Manufacturing Data Model `region` header is documented for: US (the default),
 * India, and Germany (developers_guide/support-for-regionalization). Other APS regions are refused
 * before the request rather than sent to an undocumented route.
 */
export const MFG_REGIONS = ['US', 'IND', 'DEU'] as const satisfies readonly AutodeskRegion[]

/** Region dropdown options for the Fusion (Manufacturing Data Model) operations: blank (US) plus {@link MFG_REGIONS}. */
export const MFG_REGION_DROPDOWN_OPTIONS = AUTODESK_REGION_DROPDOWN_OPTIONS.filter(
  (option) => option.id === '' || (MFG_REGIONS as readonly string[]).includes(option.id)
).map((option) => (option.id === '' ? { ...option, label: 'Default (US)' } : option))

export function isAutodeskRegion(value: unknown): value is AutodeskRegion {
  return typeof value === 'string' && (AUTODESK_REGIONS as readonly string[]).includes(value)
}

/**
 * The region a request is sent to: an explicit `region` param, else the saved credential's
 * default region, else US. A blank value counts as unset; any other value outside
 * {@link AUTODESK_REGIONS} throws rather than silently falling back to another data center.
 */
export function resolveAutodeskRegion(
  region?: string | null,
  credentialRegion?: string | null
): AutodeskRegion {
  for (const candidate of [region, credentialRegion]) {
    const value = candidate?.trim().toUpperCase()
    if (!value) continue
    if (!isAutodeskRegion(value)) {
      throw new Error(
        `Unknown Autodesk region "${candidate}". Use one of ${AUTODESK_REGIONS.join(', ')}.`
      )
    }
    return value
  }
  return DEFAULT_AUTODESK_REGION
}

/**
 * The full URL for an APS API path such as `/project/v1/hubs`. The path must be absolute and
 * relative to the API origin; callers encode every dynamic segment with `encodeURIComponent`.
 */
export function autodeskApiUrl(
  path: string,
  cloud: AutodeskCloudId = DEFAULT_AUTODESK_CLOUD
): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error('Autodesk API path must start with a single "/"')
  }
  return `${AUTODESK_CLOUDS[cloud].apiOrigin}${path}`
}

/**
 * Which header carries the region. Model Derivative and ACC Admin read `region`; OSS and ACC
 * Issues read `x-ads-region`; `false` sends none (Data Management routes by hub).
 */
type AutodeskRegionHeader = 'region' | 'x-ads-region' | false

interface AutodeskHeadersOptions {
  accessToken: string
  /** Already resolved with {@link resolveAutodeskRegion}. */
  region?: AutodeskRegion
  /** Defaults to `region`. */
  regionHeader?: AutodeskRegionHeader
  /** Sets `Content-Type`, e.g. `application/json` or `application/vnd.api+json`. */
  contentType?: string
  /**
   * The ACC user a 2-legged (app-only) call acts for, sent as `x-user-id`. Several ACC write
   * endpoints require it with an app-only token; 3-legged calls never need it.
   */
  userId?: string
}

/** Request headers for an APS call: bearer auth, JSON accept, and the region header. */
export function autodeskHeaders(options: AutodeskHeadersOptions): Record<string, string> {
  const token = options.accessToken?.trim()
  if (!token) throw new Error('Autodesk access token is required')
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  }
  if (options.contentType) headers['Content-Type'] = options.contentType
  const regionHeader = options.regionHeader ?? 'region'
  if (regionHeader && options.region) {
    if (!isAutodeskRegion(options.region)) throw new Error('Unknown Autodesk region')
    headers[regionHeader] = options.region
  }
  const userId = options.userId?.trim()
  if (userId) headers['x-user-id'] = userId
  return headers
}

const DATA_MANAGEMENT_PREFIX = 'b.'

function requireId(value: string, label: string): string {
  const id = value?.trim()
  if (!id) throw new Error(`${label} is required`)
  if (/[/?#\\]/.test(id)) throw new Error(`${label} must not contain "/", "?", "#", or "\\"`)
  return id
}

/**
 * A Data Management hub or project ID: required, and never a bare dot segment. Unlike
 * {@link requireId} it keeps `/`, because Fusion Team and A360 IDs are `a.` plus standard base64;
 * every caller encodes the result with `encodeURIComponent`.
 */
function requireDataManagementId(value: string, label: string): string {
  const id = value?.trim()
  if (!id) throw new Error(`${label} is required`)
  if (id === '.' || id === '..') throw new Error(`${label} is not a valid ID`)
  return id
}

/** The prefix Fusion Team and A360 hub and project IDs carry in Data Management. */
const PERSONAL_HUB_PREFIX = 'a.'

/**
 * A project or hub ID in the Data Management form. ACC and BIM 360 IDs from the Admin and Forma
 * APIs lack the `b.` prefix and get it; Data Management IDs already carry it, and Fusion Team and
 * A360 IDs keep their own `a.` prefix.
 */
export function ensureDataManagementProjectId(projectId: string): string {
  const id = requireDataManagementId(projectId, 'Project ID')
  return id.startsWith(DATA_MANAGEMENT_PREFIX) || id.startsWith(PERSONAL_HUB_PREFIX)
    ? id
    : `${DATA_MANAGEMENT_PREFIX}${id}`
}

/**
 * A project or account ID in the ACC/Forma form (no `b.` prefix), as the ACC Admin, Issues, RFIs,
 * and other ACC product APIs expect.
 */
export function toFormaProjectId(projectId: string): string {
  const id = requireId(projectId, 'Project ID')
  const bare = id.startsWith(DATA_MANAGEMENT_PREFIX) ? id.slice(DATA_MANAGEMENT_PREFIX.length) : id
  if (!bare) throw new Error('Project ID is required')
  return bare
}

/** Model Derivative webhook workflow IDs (`misc.workflow`, hook scope `workflow`): at most 36 letters, digits, or hyphens. */
export const AUTODESK_DERIVATIVE_WORKFLOW_ID_PATTERN = /^[A-Za-z0-9-]{1,36}$/

/** Field names whose value is a credential wherever it appears. */
const CREDENTIAL_FIELD = /^(?:(?:access|refresh|id)_token|client_secret)$/i

/** Bearer values and JWTs an error body could echo back. */
const TOKEN_PATTERNS: ReadonlyArray<RegExp> = [
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
]

/** Credential fields in form (`access_token=…`) and JSON (`"access_token":"…"`) text. */
const FORM_CREDENTIAL_PATTERN = /((?:access|refresh|id)_token|client_secret)=[^&\s"']+/gi
const JSON_CREDENTIAL_PATTERN =
  /"((?:access|refresh|id)_token|client_secret)"(\s*:\s*)"(?:[^"\\]|\\.)*"/gi

const MAX_ERROR_MESSAGE_LENGTH = 500

/** Removes anything token-shaped from text bound for a user, a log, or the model. */
export function redactAutodeskSecrets(text: string): string {
  return TOKEN_PATTERNS.reduce((current, pattern) => current.replace(pattern, '[redacted]'), text)
    .replace(FORM_CREDENTIAL_PATTERN, '$1=[redacted]')
    .replace(JSON_CREDENTIAL_PATTERN, '"$1"$2"[redacted]"')
}

/**
 * An error body with every string passed through {@link redactAutodeskSecrets} and the whole value
 * of any credential-named field replaced, at any depth. Walks the value rather than its JSON text,
 * so a match never splits an escape sequence.
 */
export function redactAutodeskData(value: unknown): unknown {
  if (typeof value === 'string') return redactAutodeskSecrets(value)
  if (Array.isArray(value)) return value.map(redactAutodeskData)
  if (!isRecordLike(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      CREDENTIAL_FIELD.test(key) ? '[redacted]' : redactAutodeskData(entry),
    ])
  )
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * The message from an APS error body. APS services use several shapes: Data Management's
 * `meta.warnings[].Detail`/`Title` and JSON:API `errors[].detail`/`title`, Model Derivative's
 * `diagnostics`, OSS's `reason`, the API gateway's `developerMessage`, and ACC's
 * `detail`/`title`/`message`.
 */
function messageFromBody(body: unknown): string | undefined {
  if (typeof body === 'string') return textOf(body)
  if (!isRecordLike(body)) return undefined

  const meta = isRecordLike(body.meta) ? body.meta : undefined
  const warnings = Array.isArray(meta?.warnings) ? meta.warnings : []
  for (const warning of warnings) {
    if (!isRecordLike(warning)) continue
    const text = textOf(warning.Detail) ?? textOf(warning.Title)
    if (text) return text
  }

  const errors = Array.isArray(body.errors) ? body.errors : []
  const details = errors.flatMap((entry) => {
    if (typeof entry === 'string') return textOf(entry) ?? []
    if (!isRecordLike(entry)) return []
    return textOf(entry.detail) ?? textOf(entry.title) ?? textOf(entry.message) ?? []
  })
  if (details.length > 0) return details.slice(0, 3).join('; ')

  return (
    textOf(body.developerMessage) ??
    textOf(body.diagnostics) ??
    textOf(body.diagnostic) ??
    textOf(body.detail) ??
    textOf(body.reason) ??
    textOf(body.message) ??
    textOf(body.errorMessage) ??
    textOf(body.title) ??
    textOf(body.error_description) ??
    textOf(body.error)
  )
}

/**
 * Appended to a 403 that names provisioning or app access: an ACC account admin must add the APS
 * app under Account Admin > Custom Integrations before any ACC or BIM 360 API answers it.
 */
const AUTODESK_PROVISIONING_HINT =
  'An ACC account admin must add this app under Account Admin > Custom Integrations (BIM 360: Apps & Integrations) using its client ID, then retry.'

const PROVISIONING_PATTERN =
  /provision|not (?:been )?(?:allowed|authorized) access|custom integration|client.?id/i

/**
 * A user-facing message for a failed APS response: the body's own message when it has one, else
 * the HTTP status. Token-shaped text is removed and the result is length-capped. A 403 whose
 * message points at app access gets {@link AUTODESK_PROVISIONING_HINT}; a bare 403 gets it as a
 * conditional, since a scope or permission failure can also answer without a message.
 */
export function formatAutodeskError(status: number | undefined, body: unknown): string {
  const raw = messageFromBody(body)
  const base = raw
    ? redactAutodeskSecrets(raw).slice(0, MAX_ERROR_MESSAGE_LENGTH)
    : `Autodesk request failed${status ? ` with HTTP ${status}` : ''}`
  if (status === 403 && raw && PROVISIONING_PATTERN.test(raw)) {
    return `${base}. ${AUTODESK_PROVISIONING_HINT}`
  }
  if (status === 403 && !raw) {
    return `${base}. If this is an ACC or BIM 360 project: ${AUTODESK_PROVISIONING_HINT}`
  }
  return base
}

/**
 * Credential policy for a tool that works with both a user's OAuth connection and an app-only
 * credential. The app-only credential's saved default region fills the hidden `credentialRegion`
 * param; a user connection has none, so the param is cleared instead of failing.
 */
export const AUTODESK_OAUTH = {
  required: true,
  provider: 'autodesk',
  credentialParams: { credentialRegion: 'domain' },
  optionalCredentialParams: ['credentialRegion'],
} as const satisfies OAuthConfig

/** Credential policy for a tool that must act as a signed-in user (3-legged only). */
export const AUTODESK_USER_OAUTH = {
  required: true,
  provider: 'autodesk',
  credentialKind: 'oauth',
} as const satisfies OAuthConfig

/**
 * Credential policy for an endpoint APS documents as app-only (2-legged): only an app-only
 * credential is accepted. Its saved default region fills `credentialRegion`, as in
 * {@link AUTODESK_OAUTH}.
 */
export const AUTODESK_APP_OAUTH = {
  required: true,
  provider: 'autodesk',
  credentialKind: 'service-account',
  credentialParams: { credentialRegion: 'domain' },
  optionalCredentialParams: ['credentialRegion'],
} as const satisfies OAuthConfig

type ToolParam = ToolConfig['params'][string]

/** The hidden param the executor fills with the access token. */
export const AUTODESK_ACCESS_TOKEN_PARAM = {
  type: 'string',
  required: true,
  visibility: 'hidden',
  description: 'Autodesk access token',
} as const satisfies ToolParam

/** The optional region override every Autodesk tool takes. */
export const AUTODESK_REGION_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: `Data center region: ${AUTODESK_REGIONS.join(', ')}. Defaults to the connection's region, else US. For an Autodesk Docs file in a non-US hub, pass the hub's region (List Hubs → region).`,
} as const satisfies ToolParam

/** The hidden param an app-only credential's saved default region arrives in (see {@link AUTODESK_OAUTH}). */
export const AUTODESK_CREDENTIAL_REGION_PARAM = {
  type: 'string',
  required: false,
  visibility: 'hidden',
  description: 'Default region saved on the selected Autodesk app credential',
} as const satisfies ToolParam
