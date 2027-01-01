import type { ToolResponse } from '@/tools/types'

/** Mapped outputs. */
export interface NetlifyDeploy {
  id: string | null
  siteId: string | null
  buildId: string | null
  state: string | null
  name: string | null
  url: string | null
  sslUrl: string | null
  adminUrl: string | null
  deployUrl: string | null
  deploySslUrl: string | null
  screenshotUrl: string | null
  branch: string | null
  commitRef: string | null
  commitUrl: string | null
  context: string | null
  title: string | null
  reviewId: number | null
  reviewUrl: string | null
  draft: boolean | null
  locked: boolean | null
  skipped: boolean | null
  errorMessage: string | null
  framework: string | null
  createdAt: string | null
  updatedAt: string | null
  publishedAt: string | null
}

export interface NetlifySite {
  id: string | null
  name: string | null
  state: string | null
  plan: string | null
  url: string | null
  sslUrl: string | null
  adminUrl: string | null
  deployUrl: string | null
  screenshotUrl: string | null
  customDomain: string | null
  domainAliases: string[]
  ssl: boolean | null
  forceSsl: boolean | null
  managedDns: boolean | null
  accountId: string | null
  accountName: string | null
  accountSlug: string | null
  gitProvider: string | null
  buildImage: string | null
  functionsRegion: string | null
  createdAt: string | null
  updatedAt: string | null
  publishedDeploy: {
    id: string | null
    state: string | null
    branch: string | null
    commitRef: string | null
    context: string | null
    title: string | null
    deploySslUrl: string | null
    publishedAt: string | null
  } | null
  buildSettings: {
    provider: string | null
    repoUrl: string | null
    repoPath: string | null
    repoBranch: string | null
    cmd: string | null
    dir: string | null
    functionsDir: string | null
    stopBuilds: boolean | null
  } | null
}

export interface NetlifyBuild {
  id: string | null
  deployId: string | null
  sha: string | null
  done: boolean | null
  error: string | null
  createdAt: string | null
}

export interface NetlifyBuildStatus {
  active: number | null
  pendingConcurrency: number | null
  enqueued: number | null
  buildCount: number | null
  minutes: {
    current: number | null
    currentAverageSec: number | null
    previous: number | null
    periodStartDate: string | null
    periodEndDate: string | null
    lastUpdatedAt: string | null
    includedMinutes: string | null
    includedMinutesWithPacks: string | null
  } | null
}

export interface NetlifyBuildHook {
  id: string | null
  title: string | null
  branch: string | null
  url: string | null
  siteId: string | null
  createdAt: string | null
}

export interface NetlifyEnvVar {
  key: string | null
  scopes: string[]
  values: {
    id: string | null
    value: string | null
    context: string | null
    contextParameter: string | null
  }[]
  isSecret: boolean | null
  updatedAt: string | null
  updatedBy: {
    id: string | null
    fullName: string | null
    email: string | null
    avatarUrl: string | null
  } | null
}

export interface NetlifyForm {
  id: string | null
  siteId: string | null
  name: string | null
  paths: string[]
  submissionCount: number | null
  fields: Record<string, unknown>[]
  createdAt: string | null
}

export interface NetlifySubmission {
  id: string | null
  number: number | null
  email: string | null
  name: string | null
  firstName: string | null
  lastName: string | null
  company: string | null
  summary: string | null
  body: string | null
  data: Record<string, unknown> | null
  createdAt: string | null
  siteUrl: string | null
}

export interface NetlifyDnsRecord {
  id: string | null
  hostname: string | null
  type: string | null
  value: string | null
  ttl: number | null
  priority: number | null
  dnsZoneId: string | null
  siteId: string | null
  flag: number | null
  tag: string | null
  managed: boolean | null
}

export interface NetlifyDnsZone {
  id: string | null
  name: string | null
  domain: string | null
  accountId: string | null
  accountSlug: string | null
  accountName: string | null
  siteId: string | null
  userId: string | null
  dnsServers: string[]
  supportedRecordTypes: string[]
  errors: string[]
  ipv6Enabled: boolean | null
  dedicated: boolean | null
  records: NetlifyDnsRecord[]
  createdAt: string | null
  updatedAt: string | null
}

export interface NetlifyDeployKey {
  id: string | null
  publicKey: string | null
  createdAt: string | null
}

export interface NetlifyUser {
  id: string | null
  uid: string | null
  fullName: string | null
  email: string | null
  avatarUrl: string | null
  siteCount: number | null
  createdAt: string | null
  lastLogin: string | null
  loginProviders: string[]
}

export interface NetlifyUsageCapability {
  included: number | null
  used: number | null
}

export interface NetlifyAccount {
  id: string | null
  name: string | null
  slug: string | null
  type: string | null
  typeName: string | null
  typeId: string | null
  billingName: string | null
  billingEmail: string | null
  billingPeriod: string | null
  ownerIds: string[]
  rolesAllowed: string[]
  capabilities: {
    sites: NetlifyUsageCapability | null
    collaborators: NetlifyUsageCapability | null
  } | null
  createdAt: string | null
  updatedAt: string | null
}

/** Tool params. */
export interface NetlifyAuthParams {
  accessToken: string
}

export interface NetlifyPageParams {
  page?: number
  perPage?: number
}

export interface NetlifySiteIdParams extends NetlifyAuthParams {
  siteId: string
}

export interface NetlifyDeployIdParams extends NetlifyAuthParams {
  deployId: string
}

export interface NetlifyListSitesParams extends NetlifyAuthParams, NetlifyPageParams {
  accountSlug?: string
  name?: string
  filter?: string
}

export interface NetlifySiteSettingsParams {
  name?: string
  customDomain?: string
  domainAliases?: string | string[]
  password?: string
  forceSsl?: boolean
  repo?: string | Record<string, unknown>
}

export interface NetlifyCreateSiteParams extends NetlifyAuthParams, NetlifySiteSettingsParams {
  accountSlug?: string
  configureDns?: boolean
}

export interface NetlifyUpdateSiteParams extends NetlifySiteIdParams, NetlifySiteSettingsParams {}

export interface NetlifyPurgeCacheParams extends NetlifySiteIdParams {
  cacheTags?: string | string[]
}

export interface NetlifyListDeploysParams extends NetlifySiteIdParams, NetlifyPageParams {
  state?: string
  branch?: string
  production?: boolean
  deployPreviews?: boolean
  latestPublished?: boolean
}

export interface NetlifyRestoreDeployParams extends NetlifySiteIdParams {
  deployId: string
}

export interface NetlifyListBuildsParams extends NetlifySiteIdParams, NetlifyPageParams {
  sha?: string
}

export interface NetlifyGetBuildParams extends NetlifyAuthParams {
  buildId: string
}

export interface NetlifyStartBuildParams extends NetlifySiteIdParams {
  branch?: string
  clearCache?: boolean
  commitSha?: string
  draft?: boolean
  image?: string
  reviewId?: number
  templateId?: string
  title?: string
}

export interface NetlifyAccountIdParams extends NetlifyAuthParams {
  accountId: string
}

export interface NetlifyCreateBuildHookParams extends NetlifySiteIdParams {
  title: string
  branch?: string
}

export interface NetlifyBuildHookIdParams extends NetlifySiteIdParams {
  buildHookId: string
}

export interface NetlifyListEnvVarsParams extends NetlifyAccountIdParams {
  siteId?: string
  contextName?: string
  scope?: string
}

export interface NetlifyEnvVarKeyParams extends NetlifyAccountIdParams {
  key: string
  siteId?: string
}

export interface NetlifyEnvVarValueInputParams {
  value?: string
  context?: string
  contextParameter?: string
  values?: string | Record<string, unknown>[]
  scopes?: string | string[]
  isSecret?: boolean
}

export interface NetlifyCreateEnvVarParams
  extends NetlifyEnvVarKeyParams, NetlifyEnvVarValueInputParams {}

export interface NetlifyUpdateEnvVarParams
  extends NetlifyEnvVarKeyParams, NetlifyEnvVarValueInputParams {
  newKey?: string
}

export interface NetlifySetEnvVarValueParams extends NetlifyEnvVarKeyParams {
  value: string
  context?: string
  contextParameter?: string
}

export interface NetlifyDeleteEnvVarValueParams extends NetlifyEnvVarKeyParams {
  valueId: string
}

export interface NetlifyFormIdParams extends NetlifySiteIdParams {
  formId: string
}

export interface NetlifySubmissionListParams extends NetlifyPageParams {
  spam?: boolean
}

export interface NetlifyListFormSubmissionsParams
  extends NetlifyAuthParams, NetlifySubmissionListParams {
  formId: string
}

export interface NetlifyListSiteSubmissionsParams
  extends NetlifySiteIdParams, NetlifySubmissionListParams {}

export interface NetlifySubmissionIdParams extends NetlifyAuthParams {
  submissionId: string
}

export interface NetlifyListDnsZonesParams extends NetlifyAuthParams {
  accountSlug?: string
}

export interface NetlifyZoneIdParams extends NetlifyAuthParams {
  zoneId: string
}

export interface NetlifyCreateDnsZoneParams extends NetlifyAuthParams {
  name: string
  accountSlug?: string
  siteId?: string
}

export interface NetlifyDnsRecordIdParams extends NetlifyZoneIdParams {
  dnsRecordId: string
}

export interface NetlifyCreateDnsRecordParams extends NetlifyZoneIdParams {
  type: string
  hostname: string
  value: string
  ttl?: number
  priority?: number
  weight?: number
  port?: number
  flag?: number
  tag?: string
}

export interface NetlifyDeployKeyIdParams extends NetlifyAuthParams {
  deployKeyId: string
}

/** Tool responses. */
export interface NetlifyUserResponse extends ToolResponse {
  output: { user: NetlifyUser }
}

export interface NetlifyAccountsResponse extends ToolResponse {
  output: { accounts: NetlifyAccount[] }
}

export interface NetlifyAccountResponse extends ToolResponse {
  output: { account: NetlifyAccount }
}

export interface NetlifySitesResponse extends ToolResponse {
  output: { sites: NetlifySite[]; nextPage: number | null }
}

export interface NetlifySiteResponse extends ToolResponse {
  output: { site: NetlifySite }
}

export interface NetlifyDeletedResponse extends ToolResponse {
  output: { deleted: boolean }
}

export interface NetlifyPurgeCacheResponse extends ToolResponse {
  output: { purged: boolean }
}

export interface NetlifyDeploysResponse extends ToolResponse {
  output: { deploys: NetlifyDeploy[]; nextPage: number | null }
}

export interface NetlifyDeployResponse extends ToolResponse {
  output: { deploy: NetlifyDeploy }
}

export interface NetlifyRollbackResponse extends ToolResponse {
  output: { rolledBack: boolean }
}

export interface NetlifyBuildsResponse extends ToolResponse {
  output: { builds: NetlifyBuild[]; nextPage: number | null }
}

export interface NetlifyBuildResponse extends ToolResponse {
  output: { build: NetlifyBuild }
}

export interface NetlifyBuildStatusResponse extends ToolResponse {
  output: { buildStatus: NetlifyBuildStatus[] }
}

export interface NetlifyBuildHooksResponse extends ToolResponse {
  output: { buildHooks: NetlifyBuildHook[] }
}

export interface NetlifyBuildHookResponse extends ToolResponse {
  output: { buildHook: NetlifyBuildHook }
}

export interface NetlifyEnvVarsResponse extends ToolResponse {
  output: { envVars: NetlifyEnvVar[] }
}

export interface NetlifyEnvVarResponse extends ToolResponse {
  output: { envVar: NetlifyEnvVar }
}

export interface NetlifyFormsResponse extends ToolResponse {
  output: { forms: NetlifyForm[] }
}

export interface NetlifySubmissionsResponse extends ToolResponse {
  output: { submissions: NetlifySubmission[]; nextPage: number | null }
}

export interface NetlifyDnsZonesResponse extends ToolResponse {
  output: { dnsZones: NetlifyDnsZone[] }
}

export interface NetlifyDnsZoneResponse extends ToolResponse {
  output: { dnsZone: NetlifyDnsZone }
}

export interface NetlifyDnsRecordsResponse extends ToolResponse {
  output: { dnsRecords: NetlifyDnsRecord[] }
}

export interface NetlifyDnsRecordResponse extends ToolResponse {
  output: { dnsRecord: NetlifyDnsRecord }
}

export interface NetlifyDeployKeysResponse extends ToolResponse {
  output: { deployKeys: NetlifyDeployKey[] }
}

export interface NetlifyDeployKeyResponse extends ToolResponse {
  output: { deployKey: NetlifyDeployKey }
}
