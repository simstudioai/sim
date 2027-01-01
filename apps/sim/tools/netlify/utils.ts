import {
  toBooleanFromInput,
  toBooleanOrNull,
  toNumberOrNull,
  toStringOrNull,
} from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  NetlifyAccount,
  NetlifyBuild,
  NetlifyBuildHook,
  NetlifyBuildStatus,
  NetlifyDeploy,
  NetlifyDeployKey,
  NetlifyDnsRecord,
  NetlifyDnsZone,
  NetlifyEnvVar,
  NetlifyEnvVarValueInputParams,
  NetlifyForm,
  NetlifyPageParams,
  NetlifySite,
  NetlifySiteSettingsParams,
  NetlifySubmission,
  NetlifySubmissionListParams,
  NetlifyUsageCapability,
  NetlifyUser,
} from '@/tools/netlify/types'
import { readJsonObject } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { OutputProperty, ToolConfig } from '@/tools/types'

const NETLIFY_API_BASE = 'https://api.netlify.com/api/v1'

/** Netlify errors are `{ "code": …, "message": "…" }`. */
export const NETLIFY_ERROR_EXTRACTOR = ErrorExtractorId.STANDARD_MESSAGE

export const NETLIFY_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Netlify personal access token resolved from the selected credential',
  },
} as const satisfies ToolConfig['params']

export const NETLIFY_OAUTH = {
  required: true,
  provider: 'netlify',
  credentialKind: 'service-account',
} as const

export const NETLIFY_SITE_ID_PARAM = {
  siteId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Site (project) ID, or its domain such as mysite.netlify.app',
  },
} as const satisfies ToolConfig['params']

export const NETLIFY_DEPLOY_ID_PARAM = {
  deployId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Deploy ID',
  },
} as const satisfies ToolConfig['params']

export const NETLIFY_PAGE_PARAMS = {
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page number to return, starting at 1',
  },
  perPage: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Items per page, from 1 to 100 (Netlify returns 100 by default)',
  },
} as const satisfies ToolConfig['params']

export const NEXT_PAGE_OUTPUT = {
  type: 'number',
  description: 'Next page number from the Link header; null on the last page',
  nullable: true,
} as const satisfies OutputProperty

type QueryValue = string | number | boolean | null | undefined

/** Builds a Netlify API URL from a provider-owned path and explicit query parameters. */
export function netlifyUrl(path: string, query: Record<string, QueryValue> = {}): string {
  const url = new URL(`${NETLIFY_API_BASE}${path}`)
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    url.searchParams.set(name, String(value))
  }
  return url.toString()
}

/** Netlify takes personal access tokens as bearer tokens and JSON bodies. */
export function netlifyHeaders(accessToken: string, hasBody = false): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
  }
}

/** Reads an optional integer input, refusing values outside the documented range. */
export function optionalInteger(
  value: unknown,
  name: string,
  min: number,
  max?: number
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || (max !== undefined && parsed > max)) {
    throw new Error(
      max === undefined
        ? `${name} must be an integer of at least ${min}`
        : `${name} must be an integer from ${min} to ${max}`
    )
  }
  return parsed
}

/** The documented `page` and `per_page` query parameters. */
export function netlifyPageQuery(params: NetlifyPageParams): Record<string, QueryValue> {
  return {
    page: optionalInteger(params.page, 'page', 1),
    per_page: optionalInteger(params.perPage, 'perPage', 1, 100),
  }
}

/** Filter and paging inputs shared by the two submission list tools. */
export const NETLIFY_SUBMISSION_LIST_PARAMS = {
  spam: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'List submissions marked as spam instead of verified ones',
  },
  ...NETLIFY_PAGE_PARAMS,
} as const satisfies ToolConfig['params']

/** `state=spam` when spam submissions are asked for, plus the page query. */
export function netlifySubmissionListQuery(
  params: NetlifySubmissionListParams
): Record<string, QueryValue> {
  return {
    state: toBooleanFromInput(params.spam) === true ? 'spam' : undefined,
    ...netlifyPageQuery(params),
  }
}

/** The `page` of the `rel="next"` link in Netlify's Link header, or null on the last page. */
export function netlifyNextPage(response: Response): number | null {
  const link = response.headers.get('link')
  if (!link) return null
  for (const part of link.split(',')) {
    if (!part.includes('rel="next"')) continue
    const start = part.indexOf('<')
    const end = part.indexOf('>', start + 1)
    if (start === -1 || end === -1) continue
    try {
      const page = Number(new URL(part.slice(start + 1, end).trim()).searchParams.get('page'))
      return Number.isInteger(page) && page > 0 ? page : null
    } catch {
      return null
    }
  }
  return null
}

/** Accepts a JSON array, a JSON-encoded array, or a comma-separated list of strings. */
export function parseStringList(value: unknown, name: string): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const message = `${name} must be a JSON array of strings or a comma-separated list`
  const entries = readListEntries(value, message)
  if (!Array.isArray(entries) || entries.some((item) => typeof item !== 'string')) {
    throw new Error(message)
  }
  return entries.map((item: string) => item.trim()).filter(Boolean)
}

/** The site settings the create and update site endpoints accept. */
export function buildSiteBody(params: NetlifySiteSettingsParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (params.name?.trim()) body.name = params.name.trim()
  if (params.customDomain?.trim()) body.custom_domain = params.customDomain.trim()
  const aliases = parseStringList(params.domainAliases, 'domainAliases')
  if (aliases) body.domain_aliases = aliases
  if (params.password) body.password = params.password
  const forceSsl = toBooleanFromInput(params.forceSsl)
  if (forceSsl !== undefined) body.force_ssl = forceSsl
  const repo = readJsonObject(params.repo, 'repo must be a JSON object')
  if (repo) body.repo = repo
  return body
}

const ENV_VAR_CONTEXTS = [
  'all',
  'dev',
  'dev-server',
  'branch-deploy',
  'deploy-preview',
  'production',
  'branch',
] as const

const ENV_VAR_SCOPES = ['builds', 'functions', 'runtime', 'post-processing'] as const

function envVarContext(value: unknown, name: string): string {
  const context = typeof value === 'string' && value.trim() ? value.trim() : 'all'
  if (!(ENV_VAR_CONTEXTS as readonly string[]).includes(context)) {
    throw new Error(`${name} must be one of ${ENV_VAR_CONTEXTS.join(', ')}`)
  }
  return context
}

/** One documented value object: `{ value, context, context_parameter? }`. */
export function buildEnvVarValue(
  value: string,
  context: unknown,
  contextParameter: unknown
): Record<string, string> {
  const resolvedContext = envVarContext(context, 'context')
  const item: Record<string, string> = { value, context: resolvedContext }
  if (typeof contextParameter === 'string' && contextParameter.trim()) {
    item.context_parameter = contextParameter.trim()
  }
  if (resolvedContext === 'branch' && !item.context_parameter) {
    throw new Error('contextParameter (the branch name) is required when context is branch')
  }
  return item
}

/** The `values` array: from the JSON `values` input when set, otherwise from one `value`. */
export function buildEnvVarValues(
  params: NetlifyEnvVarValueInputParams
): Record<string, string>[] | undefined {
  if (params.values !== undefined && params.values !== null && params.values !== '') {
    let parsed: unknown = params.values
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed)
      } catch {
        throw new Error('values must be a JSON array of { value, context, context_parameter }')
      }
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error(
        'values must be a non-empty JSON array of { value, context, context_parameter }'
      )
    }
    return parsed.map((entry: unknown) => {
      const value =
        typeof entry === 'object' && entry !== null
          ? (entry as { value?: unknown }).value
          : undefined
      if (typeof value !== 'string') {
        throw new Error('Each entry in values needs a string value')
      }
      const item = entry as { value: string; context?: unknown; context_parameter?: unknown }
      return buildEnvVarValue(item.value, item.context, item.context_parameter)
    })
  }
  if (typeof params.value === 'string' && params.value !== '') {
    return [buildEnvVarValue(params.value, params.context, params.contextParameter)]
  }
  return undefined
}

/** The optional `scopes` array, limited to Netlify's documented scopes. */
export function buildEnvVarScopes(value: unknown): string[] | undefined {
  const scopes = parseStringList(value, 'scopes')
  if (!scopes) return undefined
  const invalid = scopes.filter((scope) => !(ENV_VAR_SCOPES as readonly string[]).includes(scope))
  if (invalid.length > 0) {
    throw new Error(`scopes must be among ${ENV_VAR_SCOPES.join(', ')}`)
  }
  return scopes
}

/** String entries of an untyped array field. */
function stringList(value: unknown): string[] {
  return toArray(value).filter((entry): entry is string => typeof entry === 'string')
}

export function mapDeploy(value: unknown): NetlifyDeploy {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    siteId: toStringOrNull(raw.site_id),
    buildId: toStringOrNull(raw.build_id),
    state: toStringOrNull(raw.state),
    name: toStringOrNull(raw.name),
    url: toStringOrNull(raw.url),
    sslUrl: toStringOrNull(raw.ssl_url),
    adminUrl: toStringOrNull(raw.admin_url),
    deployUrl: toStringOrNull(raw.deploy_url),
    deploySslUrl: toStringOrNull(raw.deploy_ssl_url),
    screenshotUrl: toStringOrNull(raw.screenshot_url),
    branch: toStringOrNull(raw.branch),
    commitRef: toStringOrNull(raw.commit_ref),
    commitUrl: toStringOrNull(raw.commit_url),
    context: toStringOrNull(raw.context),
    title: toStringOrNull(raw.title),
    reviewId: toNumberOrNull(raw.review_id),
    reviewUrl: toStringOrNull(raw.review_url),
    draft: toBooleanOrNull(raw.draft),
    locked: toBooleanOrNull(raw.locked),
    skipped: toBooleanOrNull(raw.skipped),
    errorMessage: toStringOrNull(raw.error_message),
    framework: toStringOrNull(raw.framework),
    createdAt: toStringOrNull(raw.created_at),
    updatedAt: toStringOrNull(raw.updated_at),
    publishedAt: toStringOrNull(raw.published_at),
  }
}

export function mapSite(value: unknown): NetlifySite {
  const raw = toRecord(value)
  const published = toRecordOrNull(raw.published_deploy)
  const build = toRecordOrNull(raw.build_settings)
  return {
    id: toStringOrNull(raw.id),
    name: toStringOrNull(raw.name),
    state: toStringOrNull(raw.state),
    plan: toStringOrNull(raw.plan),
    url: toStringOrNull(raw.url),
    sslUrl: toStringOrNull(raw.ssl_url),
    adminUrl: toStringOrNull(raw.admin_url),
    deployUrl: toStringOrNull(raw.deploy_url),
    screenshotUrl: toStringOrNull(raw.screenshot_url),
    customDomain: toStringOrNull(raw.custom_domain),
    domainAliases: stringList(raw.domain_aliases),
    ssl: toBooleanOrNull(raw.ssl),
    forceSsl: toBooleanOrNull(raw.force_ssl),
    managedDns: toBooleanOrNull(raw.managed_dns),
    accountId: toStringOrNull(raw.account_id),
    accountName: toStringOrNull(raw.account_name),
    accountSlug: toStringOrNull(raw.account_slug),
    gitProvider: toStringOrNull(raw.git_provider),
    buildImage: toStringOrNull(raw.build_image),
    functionsRegion: toStringOrNull(raw.functions_region),
    createdAt: toStringOrNull(raw.created_at),
    updatedAt: toStringOrNull(raw.updated_at),
    publishedDeploy: published
      ? {
          id: toStringOrNull(published.id),
          state: toStringOrNull(published.state),
          branch: toStringOrNull(published.branch),
          commitRef: toStringOrNull(published.commit_ref),
          context: toStringOrNull(published.context),
          title: toStringOrNull(published.title),
          deploySslUrl: toStringOrNull(published.deploy_ssl_url),
          publishedAt: toStringOrNull(published.published_at),
        }
      : null,
    buildSettings: build
      ? {
          provider: toStringOrNull(build.provider),
          repoUrl: toStringOrNull(build.repo_url),
          repoPath: toStringOrNull(build.repo_path),
          repoBranch: toStringOrNull(build.repo_branch),
          cmd: toStringOrNull(build.cmd),
          dir: toStringOrNull(build.dir),
          functionsDir: toStringOrNull(build.functions_dir),
          stopBuilds: toBooleanOrNull(build.stop_builds),
        }
      : null,
  }
}

export function mapBuild(value: unknown): NetlifyBuild {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    deployId: toStringOrNull(raw.deploy_id),
    sha: toStringOrNull(raw.sha),
    done: toBooleanOrNull(raw.done),
    error: toStringOrNull(raw.error),
    createdAt: toStringOrNull(raw.created_at),
  }
}

export function mapBuildStatus(value: unknown): NetlifyBuildStatus {
  const raw = toRecord(value)
  const minutes = toRecordOrNull(raw.minutes)
  return {
    active: toNumberOrNull(raw.active),
    pendingConcurrency: toNumberOrNull(raw.pending_concurrency),
    enqueued: toNumberOrNull(raw.enqueued),
    buildCount: toNumberOrNull(raw.build_count),
    minutes: minutes
      ? {
          current: toNumberOrNull(minutes.current),
          currentAverageSec: toNumberOrNull(minutes.current_average_sec),
          previous: toNumberOrNull(minutes.previous),
          periodStartDate: toStringOrNull(minutes.period_start_date),
          periodEndDate: toStringOrNull(minutes.period_end_date),
          lastUpdatedAt: toStringOrNull(minutes.last_updated_at),
          includedMinutes: toStringOrNull(minutes.included_minutes),
          includedMinutesWithPacks: toStringOrNull(minutes.included_minutes_with_packs),
        }
      : null,
  }
}

export function mapBuildHook(value: unknown): NetlifyBuildHook {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    title: toStringOrNull(raw.title),
    branch: toStringOrNull(raw.branch),
    url: toStringOrNull(raw.url),
    siteId: toStringOrNull(raw.site_id),
    createdAt: toStringOrNull(raw.created_at),
  }
}

export function mapEnvVar(value: unknown): NetlifyEnvVar {
  const raw = toRecord(value)
  const updatedBy = toRecordOrNull(raw.updated_by)
  return {
    key: toStringOrNull(raw.key),
    scopes: stringList(raw.scopes),
    values: toArray(raw.values).map((entry) => {
      const item = toRecord(entry)
      return {
        id: toStringOrNull(item.id),
        value: toStringOrNull(item.value),
        context: toStringOrNull(item.context),
        contextParameter: toStringOrNull(item.context_parameter),
      }
    }),
    isSecret: toBooleanOrNull(raw.is_secret),
    updatedAt: toStringOrNull(raw.updated_at),
    updatedBy: updatedBy
      ? {
          id: toStringOrNull(updatedBy.id),
          fullName: toStringOrNull(updatedBy.full_name),
          email: toStringOrNull(updatedBy.email),
          avatarUrl: toStringOrNull(updatedBy.avatar_url),
        }
      : null,
  }
}

export function mapForm(value: unknown): NetlifyForm {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    siteId: toStringOrNull(raw.site_id),
    name: toStringOrNull(raw.name),
    paths: stringList(raw.paths),
    submissionCount: toNumberOrNull(raw.submission_count),
    fields: toArray(raw.fields).filter(isRecordLike),
    createdAt: toStringOrNull(raw.created_at),
  }
}

export function mapSubmission(value: unknown): NetlifySubmission {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    number: toNumberOrNull(raw.number),
    email: toStringOrNull(raw.email),
    name: toStringOrNull(raw.name),
    firstName: toStringOrNull(raw.first_name),
    lastName: toStringOrNull(raw.last_name),
    company: toStringOrNull(raw.company),
    summary: toStringOrNull(raw.summary),
    body: toStringOrNull(raw.body),
    data: toRecordOrNull(raw.data),
    createdAt: toStringOrNull(raw.created_at),
    siteUrl: toStringOrNull(raw.site_url),
  }
}

export function mapDnsRecord(value: unknown): NetlifyDnsRecord {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    hostname: toStringOrNull(raw.hostname),
    type: toStringOrNull(raw.type),
    value: toStringOrNull(raw.value),
    ttl: toNumberOrNull(raw.ttl),
    priority: toNumberOrNull(raw.priority),
    dnsZoneId: toStringOrNull(raw.dns_zone_id),
    siteId: toStringOrNull(raw.site_id),
    flag: toNumberOrNull(raw.flag),
    tag: toStringOrNull(raw.tag),
    managed: toBooleanOrNull(raw.managed),
  }
}

export function mapDnsZone(value: unknown): NetlifyDnsZone {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    name: toStringOrNull(raw.name),
    domain: toStringOrNull(raw.domain),
    accountId: toStringOrNull(raw.account_id),
    accountSlug: toStringOrNull(raw.account_slug),
    accountName: toStringOrNull(raw.account_name),
    siteId: toStringOrNull(raw.site_id),
    userId: toStringOrNull(raw.user_id),
    dnsServers: stringList(raw.dns_servers),
    supportedRecordTypes: stringList(raw.supported_record_types),
    errors: stringList(raw.errors),
    ipv6Enabled: toBooleanOrNull(raw.ipv6_enabled),
    dedicated: toBooleanOrNull(raw.dedicated),
    records: toArray(raw.records).map(mapDnsRecord),
    createdAt: toStringOrNull(raw.created_at),
    updatedAt: toStringOrNull(raw.updated_at),
  }
}

export function mapDeployKey(value: unknown): NetlifyDeployKey {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    publicKey: toStringOrNull(raw.public_key),
    createdAt: toStringOrNull(raw.created_at),
  }
}

export function mapUser(value: unknown): NetlifyUser {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id),
    uid: toStringOrNull(raw.uid),
    fullName: toStringOrNull(raw.full_name),
    email: toStringOrNull(raw.email),
    avatarUrl: toStringOrNull(raw.avatar_url),
    siteCount: toNumberOrNull(raw.site_count),
    createdAt: toStringOrNull(raw.created_at),
    lastLogin: toStringOrNull(raw.last_login),
    loginProviders: stringList(raw.login_providers),
  }
}

function mapUsage(value: unknown): NetlifyUsageCapability | null {
  const raw = toRecordOrNull(value)
  return raw ? { included: toNumberOrNull(raw.included), used: toNumberOrNull(raw.used) } : null
}

export function mapAccount(value: unknown): NetlifyAccount {
  const raw = toRecord(value)
  const capabilities = toRecordOrNull(raw.capabilities)
  return {
    id: toStringOrNull(raw.id),
    name: toStringOrNull(raw.name),
    slug: toStringOrNull(raw.slug),
    type: toStringOrNull(raw.type),
    typeName: toStringOrNull(raw.type_name),
    typeId: toStringOrNull(raw.type_id),
    billingName: toStringOrNull(raw.billing_name),
    billingEmail: toStringOrNull(raw.billing_email),
    billingPeriod: toStringOrNull(raw.billing_period),
    ownerIds: stringList(raw.owner_ids),
    rolesAllowed: stringList(raw.roles_allowed),
    capabilities: capabilities
      ? { sites: mapUsage(capabilities.sites), collaborators: mapUsage(capabilities.collaborators) }
      : null,
    createdAt: toStringOrNull(raw.created_at),
    updatedAt: toStringOrNull(raw.updated_at),
  }
}

const str = (description: string) =>
  ({ type: 'string', description, nullable: true }) as const satisfies OutputProperty
const num = (description: string) =>
  ({ type: 'number', description, nullable: true }) as const satisfies OutputProperty
const bool = (description: string) =>
  ({ type: 'boolean', description, nullable: true }) as const satisfies OutputProperty
const strings = (description: string) =>
  ({ type: 'array', items: { type: 'string' }, description }) as const satisfies OutputProperty

export const DEPLOY_PROPERTIES = {
  id: str('Deploy ID'),
  siteId: str('Site ID'),
  buildId: str('Build ID'),
  state: str('Deploy state, such as building, ready or error'),
  name: str('Site name'),
  url: str('Site URL'),
  sslUrl: str('Site HTTPS URL'),
  adminUrl: str('Netlify dashboard URL for the site'),
  deployUrl: str('Unique URL of this deploy'),
  deploySslUrl: str('Unique HTTPS URL of this deploy'),
  screenshotUrl: str('Screenshot URL'),
  branch: str('Git branch'),
  commitRef: str('Git commit SHA'),
  commitUrl: str('Git commit URL'),
  context: str('Deploy context, such as production, deploy-preview or branch-deploy'),
  title: str('Deploy title'),
  reviewId: num('Pull or merge request number for a deploy preview'),
  reviewUrl: str('Pull or merge request URL'),
  draft: bool('Whether this is a draft deploy'),
  locked: bool('Whether the deploy is locked'),
  skipped: bool('Whether the deploy was skipped'),
  errorMessage: str('Error message when the deploy failed'),
  framework: str('Detected framework'),
  createdAt: str('Creation time'),
  updatedAt: str('Last update time'),
  publishedAt: str('Publish time'),
} as const satisfies Record<string, OutputProperty>

export const SITE_PROPERTIES = {
  id: str('Site ID'),
  name: str('Site name (slug)'),
  state: str('Site state'),
  plan: str('Site plan'),
  url: str('Site URL'),
  sslUrl: str('Site HTTPS URL'),
  adminUrl: str('Netlify dashboard URL for the site'),
  deployUrl: str('URL of the current deploy'),
  screenshotUrl: str('Screenshot URL'),
  customDomain: str('Custom domain'),
  domainAliases: strings('Domain aliases'),
  ssl: bool('Whether HTTPS is enabled'),
  forceSsl: bool('Whether HTTP requests redirect to HTTPS'),
  managedDns: bool('Whether Netlify manages the DNS'),
  accountId: str('Team ID'),
  accountName: str('Team name'),
  accountSlug: str('Team slug'),
  gitProvider: str('Connected Git provider'),
  buildImage: str('Build image'),
  functionsRegion: str('Functions region'),
  createdAt: str('Creation time'),
  updatedAt: str('Last update time'),
  publishedDeploy: {
    type: 'json',
    description: 'Currently published deploy',
    nullable: true,
    properties: {
      id: str('Deploy ID'),
      state: str('Deploy state'),
      branch: str('Git branch'),
      commitRef: str('Git commit SHA'),
      context: str('Deploy context'),
      title: str('Deploy title'),
      deploySslUrl: str('Unique HTTPS URL of the deploy'),
      publishedAt: str('Publish time'),
    },
  },
  buildSettings: {
    type: 'json',
    description: 'Linked repository and build settings',
    nullable: true,
    properties: {
      provider: str('Git provider'),
      repoUrl: str('Repository URL'),
      repoPath: str('Repository path'),
      repoBranch: str('Production branch'),
      cmd: str('Build command'),
      dir: str('Publish directory'),
      functionsDir: str('Functions directory'),
      stopBuilds: bool('Whether automatic builds are stopped'),
    },
  },
} as const satisfies Record<string, OutputProperty>

export const BUILD_PROPERTIES = {
  id: str('Build ID'),
  deployId: str('Deploy ID the build produces'),
  sha: str('Git commit SHA'),
  done: bool('Whether the build finished'),
  error: str('Build error, if any'),
  createdAt: str('Creation time'),
} as const satisfies Record<string, OutputProperty>

export const BUILD_STATUS_PROPERTIES = {
  active: num('Builds running now'),
  pendingConcurrency: num('Builds waiting for a free build slot'),
  enqueued: num('Builds in the queue'),
  buildCount: num('Build count'),
  minutes: {
    type: 'json',
    description: 'Build minutes usage',
    nullable: true,
    properties: {
      current: num('Build minutes used this period'),
      currentAverageSec: num('Average build time in seconds this period'),
      previous: num('Build minutes used last period'),
      periodStartDate: str('Billing period start'),
      periodEndDate: str('Billing period end'),
      lastUpdatedAt: str('When usage was last updated'),
      includedMinutes: str('Build minutes included in the plan'),
      includedMinutesWithPacks: str('Build minutes included with add-on packs'),
    },
  },
} as const satisfies Record<string, OutputProperty>

export const BUILD_HOOK_PROPERTIES = {
  id: str('Build hook ID'),
  title: str('Build hook title'),
  branch: str('Branch the hook builds'),
  url: str('URL that triggers a build when it receives a POST request'),
  siteId: str('Site ID'),
  createdAt: str('Creation time'),
} as const satisfies Record<string, OutputProperty>

export const ENV_VAR_PROPERTIES = {
  key: str('Variable name'),
  scopes: strings('Scopes the variable applies to: builds, functions, runtime, post-processing'),
  values: {
    type: 'array',
    description:
      'Values by deploy context. A secret variable returns only its local development values',
    items: {
      type: 'object',
      properties: {
        id: str('Value ID'),
        value: str('Value'),
        context: str('Deploy context'),
        contextParameter: str('Branch name when the context is branch'),
      },
    },
  },
  isSecret: bool('Whether the variable is secret'),
  updatedAt: str('Last update time'),
  updatedBy: {
    type: 'json',
    description: 'User who last updated the variable',
    nullable: true,
    properties: {
      id: str('User ID'),
      fullName: str('Full name'),
      email: str('Email'),
      avatarUrl: str('Avatar URL'),
    },
  },
} as const satisfies Record<string, OutputProperty>

export const FORM_PROPERTIES = {
  id: str('Form ID'),
  siteId: str('Site ID'),
  name: str('Form name'),
  paths: strings('Paths the form appears on'),
  submissionCount: num('Number of submissions'),
  fields: { type: 'array', items: { type: 'json' }, description: 'Form fields' },
  createdAt: str('Creation time'),
} as const satisfies Record<string, OutputProperty>

export const SUBMISSION_PROPERTIES = {
  id: str('Submission ID'),
  number: num('Submission number'),
  email: str('Email field'),
  name: str('Name field'),
  firstName: str('First name field'),
  lastName: str('Last name field'),
  company: str('Company field'),
  summary: str('Summary'),
  body: str('Message body'),
  data: { type: 'json', description: 'All submitted fields', nullable: true },
  createdAt: str('Submission time'),
  siteUrl: str('URL of the site the form is on'),
} as const satisfies Record<string, OutputProperty>

export const DNS_RECORD_PROPERTIES = {
  id: str('Record ID'),
  hostname: str('Hostname'),
  type: str('Record type'),
  value: str('Record value'),
  ttl: num('Time to live in seconds'),
  priority: num('Priority (MX and SRV records)'),
  dnsZoneId: str('DNS zone ID'),
  siteId: str('Site ID'),
  flag: num('Flag (CAA records)'),
  tag: str('Tag (CAA records)'),
  managed: bool('Whether Netlify manages the record'),
} as const satisfies Record<string, OutputProperty>

export const DNS_ZONE_PROPERTIES = {
  id: str('DNS zone ID'),
  name: str('Zone name'),
  domain: str('Domain'),
  accountId: str('Team ID'),
  accountSlug: str('Team slug'),
  accountName: str('Team name'),
  siteId: str('Site ID'),
  userId: str('User ID'),
  dnsServers: strings('Netlify name servers for the zone'),
  supportedRecordTypes: strings('Supported record types'),
  errors: strings('Zone errors'),
  ipv6Enabled: bool('Whether IPv6 is enabled'),
  dedicated: bool('Whether the zone uses dedicated name servers'),
  records: {
    type: 'array',
    description: 'DNS records in the zone',
    items: { type: 'object', properties: DNS_RECORD_PROPERTIES },
  },
  createdAt: str('Creation time'),
  updatedAt: str('Last update time'),
} as const satisfies Record<string, OutputProperty>

export const DEPLOY_KEY_PROPERTIES = {
  id: str('Deploy key ID'),
  publicKey: str('Public SSH key to add to the Git repository'),
  createdAt: str('Creation time'),
} as const satisfies Record<string, OutputProperty>

export const USER_PROPERTIES = {
  id: str('User ID'),
  uid: str('User UID'),
  fullName: str('Full name'),
  email: str('Email'),
  avatarUrl: str('Avatar URL'),
  siteCount: num('Number of sites'),
  createdAt: str('Account creation time'),
  lastLogin: str('Last sign-in time'),
  loginProviders: strings('Sign-in providers'),
} as const satisfies Record<string, OutputProperty>

const USAGE_PROPERTIES = {
  included: num('Included in the plan'),
  used: num('Used'),
} as const satisfies Record<string, OutputProperty>

export const ACCOUNT_PROPERTIES = {
  id: str('Team ID'),
  name: str('Team name'),
  slug: str('Team slug'),
  type: str('Team type'),
  typeName: str('Plan name'),
  typeId: str('Plan ID'),
  billingName: str('Billing name'),
  billingEmail: str('Billing email'),
  billingPeriod: str('Billing period'),
  ownerIds: strings('Owner user IDs'),
  rolesAllowed: strings('Roles available in the team'),
  capabilities: {
    type: 'json',
    description: 'Plan usage',
    nullable: true,
    properties: {
      sites: { type: 'json', description: 'Sites', nullable: true, properties: USAGE_PROPERTIES },
      collaborators: {
        type: 'json',
        description: 'Team members',
        nullable: true,
        properties: USAGE_PROPERTIES,
      },
    },
  },
  createdAt: str('Creation time'),
  updatedAt: str('Last update time'),
} as const satisfies Record<string, OutputProperty>

/** Site settings shared by the create and update site tools. */
export const NETLIFY_SITE_SETTINGS_PARAMS = {
  name: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Site name, used in the site’s netlify.app subdomain',
  },
  customDomain: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom domain, such as www.example.com',
  },
  domainAliases: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Domain aliases, as a JSON array or comma-separated list',
  },
  password: {
    type: 'string',
    required: false,
    visibility: 'user-only',
    description: 'Password visitors must enter to view the site',
  },
  forceSsl: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Redirect HTTP requests to HTTPS',
  },
  repo: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Repository and build settings as a JSON object, such as {"provider":"github","repo_path":"owner/repo","repo_branch":"main","cmd":"npm run build","dir":"dist"}',
  },
} as const satisfies ToolConfig['params']

export const NETLIFY_ENV_ACCOUNT_PARAMS = {
  accountId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Team (account) ID that owns the environment variables',
  },
  siteId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Site ID; when set, acts on the variable set on this site instead of the team',
  },
} as const satisfies ToolConfig['params']

export const NETLIFY_ENV_KEY_PARAM = {
  key: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Environment variable name (case-sensitive), such as API_URL',
  },
} as const satisfies ToolConfig['params']

/** Value inputs shared by the create and update environment variable tools. */
export const NETLIFY_ENV_VALUE_PARAMS = {
  value: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Value to set for the chosen context. Ignored when values is set',
  },
  context: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Deploy context of the value: all, dev, dev-server, branch-deploy, deploy-preview, production or branch. Defaults to all',
  },
  contextParameter: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Branch name, required when the context is branch',
  },
  values: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Several values at once, as a JSON array such as [{"value":"a","context":"production"},{"value":"b","context":"branch","context_parameter":"staging"}]',
  },
  scopes: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Scopes as a JSON array or comma-separated list: builds, functions, runtime, post-processing (Pro plans and above)',
  },
  isSecret: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Make the variable secret, so only code running on Netlify can read its values',
  },
} as const satisfies ToolConfig['params']

/** The site_id query parameter the environment variable endpoints take. */
export function envSiteQuery(siteId: string | undefined): Record<string, QueryValue> {
  return { site_id: siteId?.trim() }
}

export const NETLIFY_ZONE_ID_PARAM = {
  zoneId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'DNS zone ID',
  },
} as const satisfies ToolConfig['params']

export const NETLIFY_DEPLOY_KEY_ID_PARAM = {
  deployKeyId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Deploy key ID',
  },
} as const satisfies ToolConfig['params']

export const NETLIFY_DNS_RECORD_ID_PARAM = {
  dnsRecordId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'DNS record ID',
  },
} as const satisfies ToolConfig['params']
