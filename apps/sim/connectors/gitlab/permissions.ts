import { createLogger } from '@sim/logger'
import { interruptibleSleep } from '@sim/utils/helpers'
import { normalizeEmail } from '@sim/utils/string'
import {
  createPinnedConnectionPool,
  type PinnedConnectionPool,
} from '@/lib/core/security/input-validation.server'
import { groupToken, sortAccessTokens, userToken } from '@/lib/knowledge/access/tokens'
import { secureFetchWithRetry } from '@/lib/knowledge/documents/secure-fetch.server'
import { VALIDATE_RETRY_OPTIONS } from '@/lib/knowledge/documents/utils'
import {
  GITLAB_GROUP_MAX_PROJECTS,
  type GitLabGroupScope,
  gitLabProjectInGroup,
} from '@/connectors/gitlab/group'
import {
  getGitLabCsvContext,
  gitLabCsvGroupToken,
} from '@/connectors/gitlab/permission-config/types'
import {
  discoverGitLabPermissionPolicy,
  type GitLabSourcePolicy,
} from '@/connectors/gitlab/permission-policy'
import type { ConnectorDirectory, ExternalDocument } from '@/connectors/types'
import { encodeGitLabResourceId, normalizeGitLabHost } from '@/tools/gitlab/utils'

const logger = createLogger('GitLabPermissions')

const MAX_DIRECTORY_PAGES = 500
const PAGE_SIZE = 100
const GROUP_PAGE_INTERVAL_MS = 125
const GROUP_RETRY_AFTER_MS = 60_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024
const FEATURES = ['repository', 'wiki', 'issues', 'confidential_issues', 'merge_requests'] as const
type Feature = (typeof FEATURES)[number]

export interface GitLabPermissionProject {
  id: number
  path_with_namespace?: string
  visibility: 'private' | 'internal' | 'public'
  repository_access_level?: string
  merge_requests_access_level?: string
  wiki_access_level?: string
  issues_access_level?: string
  namespace?: { id: number; kind: 'user' | 'group' }
  shared_with_groups?: Array<{ group_id: number }>
}

/** CSV access is managed by Sim administrators, so only identity and project reads are needed. */
export async function validateGitLabCsvToken(
  token: string,
  sourceConfig: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ host: string; projectId: number; projectPath: string }> {
  const { base, project } = sourceAddress(sourceConfig)
  const viewer = await read<GitLabPermissionUser>(`${base}/user`, token, 'account', true, signal)
  if (viewer.state !== 'active' || viewer.locked === true || !Number.isSafeInteger(viewer.id)) {
    throw new Error('An active GitLab identity with read_api access is required')
  }
  const record = await read<GitLabPermissionProject>(
    `${base}/projects/${project}`,
    token,
    'project',
    true,
    signal
  )
  if (!Number.isSafeInteger(record.id) || record.id <= 0 || !record.path_with_namespace) {
    throw new Error('GitLab did not return the project identity')
  }
  return {
    host: normalizeGitLabHost(sourceConfig.host),
    projectId: record.id,
    projectPath: record.path_with_namespace,
  }
}

/** Validate the current token and resolve the canonical group without enumerating its projects. */
export async function validateGitLabGroupToken(
  token: string,
  config: Record<string, unknown>,
  mode: 'csv' | 'administrator',
  signal?: AbortSignal,
  connectionPool?: PinnedConnectionPool
): Promise<Pick<GitLabGroupScope, 'host' | 'group'>> {
  const host = normalizeGitLabHost(config.host)
  const requested = typeof config.group === 'string' ? config.group.trim() : ''
  if (!requested || (config.project !== undefined && config.project !== ''))
    throw new GitLabDiscoveryError('Provide a GitLab group ID or full path without a project.')
  if (![undefined, '', 'true', 'false'].includes(config.includeSubgroups as string | undefined))
    throw new GitLabDiscoveryError('Invalid GitLab subgroup setting')
  const encodedGroup = encodeGitLabResourceId(requested)
  const base = `https://${host}/api/v4`
  const viewer = await read<GitLabPermissionUser>(
    `${base}/user`,
    token,
    'account',
    true,
    signal,
    connectionPool
  )
  if (
    viewer.state !== 'active' ||
    viewer.locked === true ||
    !Number.isSafeInteger(viewer.id) ||
    (mode === 'administrator' && viewer.is_admin !== true)
  )
    throw new GitLabDiscoveryError(
      mode === 'administrator'
        ? 'Use an active GitLab administrator token, or choose non-admin CSV permissions.'
        : 'An active GitLab identity with read_api access is required'
    )
  const record = await read<{ id: number; full_path: string }>(
    `${base}/groups/${encodedGroup}?with_projects=false`,
    token,
    'group',
    true,
    signal,
    connectionPool
  )
  if (
    !Number.isSafeInteger(record.id) ||
    record.id <= 0 ||
    typeof record.full_path !== 'string' ||
    !record.full_path
  )
    throw new GitLabDiscoveryError('GitLab did not return the group identity')
  const group = {
    id: record.id,
    path: record.full_path,
    includeSubgroups: config.includeSubgroups === 'true',
  }
  return { host, group }
}

/** Only local validation messages may be surfaced by a discovery worker. */
export class GitLabDiscoveryError extends Error {}

export interface GitLabPageCursor {
  page: number
  count: number
  total?: number
  bytes: number
}

interface GroupPage {
  projects: GitLabGroupScope['projects']
  cursor: GitLabPageCursor
  done: boolean
}

/** Rebuild each offset from validated parameters. A checkpoint never contains a provider URL. */
export async function* gitLabGroupPages(
  token: string,
  group: GitLabGroupScope['group'],
  host: string,
  signal: AbortSignal,
  connectionPool: PinnedConnectionPool,
  resume?: GitLabPageCursor
): AsyncGenerator<GroupPage> {
  let bytes = resume?.bytes ?? 0
  for await (const { rows, page, count, total, done } of listPages<GitLabPermissionProject>(
    `https://${host}/api/v4/groups/${group.id}/projects?with_shared=false&include_subgroups=${group.includeSubgroups}&simple=true&order_by=id&sort=asc`,
    token,
    signal,
    GITLAB_GROUP_MAX_PROJECTS,
    connectionPool,
    resume
  )) {
    const projects = rows.map((row) => {
      if (
        !Number.isSafeInteger(row.id) ||
        row.id <= 0 ||
        typeof row.path_with_namespace !== 'string' ||
        row.path_with_namespace.length > 1024 ||
        !gitLabProjectInGroup(row.path_with_namespace, group)
      )
        throw new GitLabDiscoveryError(
          'GitLab returned an inconsistent group project listing. Retry the update.'
        )
      const project = { id: row.id, path: row.path_with_namespace }
      bytes += Buffer.byteLength(JSON.stringify(project), 'utf8') + 1
      if (bytes > 16 * 1024 * 1024)
        throw new GitLabDiscoveryError(
          'GitLab group project paths exceed 16 MiB. Choose a narrower group.'
        )
      return project
    })
    yield { projects, cursor: { page, count, total, bytes }, done }
  }
}

/** Validate uniqueness across all pages, including pages read by previous workers. */
export function completeGitLabListing(projects: GitLabGroupScope['projects']) {
  if (!projects.length)
    throw new GitLabDiscoveryError('The GitLab token cannot read any projects in this group.')
  if (
    new Set(projects.map((p) => p.id)).size !== projects.length ||
    new Set(projects.map((p) => p.path)).size !== projects.length
  )
    throw new GitLabDiscoveryError(
      'GitLab returned an inconsistent group project listing. Retry the update.'
    )
  return projects.sort((a, b) => a.id - b.id)
}

/** Compatibility path for clients that do not submit a completed discovery. */
export async function discoverGitLabGroup(
  token: string,
  config: Record<string, unknown>,
  mode: 'csv' | 'administrator',
  signal?: AbortSignal
): Promise<GitLabGroupScope> {
  const deadline = AbortSignal.timeout(5 * 60 * 1000)
  const discoverySignal = signal ? AbortSignal.any([signal, deadline]) : deadline
  const connectionPool = createPinnedConnectionPool()
  try {
    const { host, group } = await validateGitLabGroupToken(
      token,
      config,
      mode,
      discoverySignal,
      connectionPool
    )
    const projects: GitLabGroupScope['projects'] = []
    for await (const page of gitLabGroupPages(token, group, host, discoverySignal, connectionPool))
      projects.push(...page.projects)
    return { host, group, projects: completeGitLabListing(projects) }
  } catch (error) {
    if (deadline.aborted && !signal?.aborted)
      throw new Error(
        'GitLab group discovery exceeded five minutes. Use background discovery or choose a narrower group.'
      )
    throw error
  } finally {
    connectionPool.destroy()
  }
}

export interface GitLabPermissionUser {
  id: number
  email?: string
  state: string
  locked?: boolean
  external?: boolean
  is_admin?: boolean
  confirmed_at?: string | null
}

export interface GitLabPermissionMember {
  id: number
  access_level: number
  state: string
  expires_at?: string | null
}

interface PermissionSnapshot {
  project: GitLabPermissionProject
  users: GitLabPermissionUser[]
  members: GitLabPermissionMember[]
  policy: GitLabSourcePolicy
}

/** A sync owns this cache; credentials and permission snapshots never survive into another run. */
const snapshots = new WeakMap<
  Record<string, unknown>,
  {
    token: string
    address: string
    value: Promise<PermissionSnapshot>
  }
>()

function sourceAddress(sourceConfig: Record<string, unknown>) {
  const host = normalizeGitLabHost(sourceConfig.host)
  const project = String(sourceConfig.project ?? '').trim()
  if (!project) throw new Error('GitLab project is required')
  let decoded = project
  try {
    decoded = decodeURIComponent(project)
  } catch {
    /** A literal percent sign is encoded with the rest of the project path. */
  }
  return {
    base: `https://${host}/api/v4`,
    tenant: encodeURIComponent(host),
    project: encodeURIComponent(decoded),
  }
}

async function read<T>(
  url: string,
  token: string,
  operation: 'account' | 'project' | 'group',
  validating = false,
  signal?: AbortSignal,
  connectionPool?: PinnedConnectionPool
): Promise<T> {
  const response = await secureFetchWithRetry(
    url,
    {
      profile: 'configuredEndpoint',
      signal,
      connectionPool,
      headers: { 'PRIVATE-TOKEN': token, Accept: 'application/json' },
    },
    {
      ...(validating ? VALIDATE_RETRY_OPTIONS : {}),
      ...(connectionPool ? { maxRetryAfterMs: GROUP_RETRY_AFTER_MS } : {}),
      maxResponseBytes: MAX_RESPONSE_BYTES,
      signal,
    }
  )
  if (!response.ok) {
    const requestId = response.headers.get('x-request-id')
    logger.warn('GitLab permission read failed', {
      operation,
      status: response.status,
      ...(requestId && /^[a-zA-Z0-9_-]{1,128}$/.test(requestId)
        ? { providerRequestId: requestId }
        : {}),
    })
    if (response.status === 401) {
      throw new GitLabDiscoveryError(
        'GitLab did not accept the token. Use a valid token with read_api scope.'
      )
    }
    if (response.status === 403) {
      throw new GitLabDiscoveryError(
        'GitLab denied access. Check read_api scope, token access, and IP restrictions.'
      )
    }
    if (response.status === 404) {
      throw new GitLabDiscoveryError(
        operation === 'group'
          ? 'Could not access this GitLab group. Check the group ID or full path, token access, and IP restrictions.'
          : operation === 'project'
            ? 'Could not access this GitLab project. Check the project ID or full path, token access, and IP restrictions.'
            : 'Could not verify the GitLab account. Check the host and API access.'
      )
    }
    throw new GitLabDiscoveryError(
      `GitLab could not verify ${operation} access (HTTP ${response.status}). Try again.`
    )
  }
  return (await response.json()) as T
}

/** Mirroring requires private, verified user identities; public profile emails are not identity proof. */
export async function validateGitLabPermissionToken(
  token: string,
  sourceConfig: Record<string, unknown>
): Promise<void> {
  await requireAdministrator(token, sourceConfig)
  const { base, project } = sourceAddress(sourceConfig)
  const record = await read<GitLabPermissionProject>(
    `${base}/projects/${project}`,
    token,
    'project',
    true
  )
  await discoverGitLabPermissionPolicy(token, sourceConfig, record, true)
}

async function requireAdministrator(
  token: string,
  sourceConfig: Record<string, unknown>,
  signal?: AbortSignal
): Promise<void> {
  const { base } = sourceAddress(sourceConfig)
  const viewer = await read<GitLabPermissionUser>(`${base}/user`, token, 'account', true, signal)
  if (viewer.is_admin !== true || viewer.state !== 'active' || viewer.locked === true) {
    throw new Error(
      'Mirror source permissions requires an active GitLab instance administrator token with read_api access'
    )
  }
}

/** Bounded complete enumeration. Never accept a partial directory as authoritative membership. */
async function* listPages<T>(
  url: string,
  token: string,
  signal?: AbortSignal,
  maxItems?: number,
  connectionPool?: PinnedConnectionPool,
  resume?: GitLabPageCursor
): AsyncGenerator<{ rows: T[]; page: number; count: number; total?: number; done: boolean }> {
  const initial = new URL(url)
  initial.searchParams.set('per_page', String(PAGE_SIZE))
  let next: URL | null = new URL(initial)
  if (maxItems !== undefined) next.searchParams.set('page', String((resume?.page ?? 0) + 1))
  let lastRequest = 0
  const seen = new Set<string>()
  let itemCount = resume?.count ?? 0
  let retainedBytes = 0
  let expectedTotal = resume?.total
  const maxPages =
    maxItems === undefined ? MAX_DIRECTORY_PAGES : Math.ceil(maxItems / PAGE_SIZE) + 1
  for (let page = resume?.page ?? 0; next && page < maxPages; page += 1) {
    signal?.throwIfAborted()
    if (seen.has(next.href))
      throw new GitLabDiscoveryError('GitLab permission pagination repeated a page')
    seen.add(next.href)
    if (resume) {
      const delay = lastRequest + GROUP_PAGE_INTERVAL_MS - Date.now()
      if (delay > 0) await interruptibleSleep(delay, signal)
      signal?.throwIfAborted()
      lastRequest = Date.now()
    }
    const response = await secureFetchWithRetry(
      next.href,
      {
        profile: 'configuredEndpoint',
        signal,
        connectionPool,
        headers: { 'PRIVATE-TOKEN': token, Accept: 'application/json' },
      },
      {
        maxResponseBytes: MAX_RESPONSE_BYTES,
        signal,
        ...(resume ? { maxRetryAfterMs: GROUP_RETRY_AFTER_MS } : {}),
      }
    )
    if (!response.ok)
      throw new GitLabDiscoveryError(`GitLab permission listing failed (${response.status})`)
    const body = (await response.json()) as T[]
    if (!Array.isArray(body))
      throw new GitLabDiscoveryError('GitLab permission listing was not an array')
    if (maxItems === undefined) retainedBytes += Buffer.byteLength(JSON.stringify(body), 'utf8')
    if (
      body.length > PAGE_SIZE ||
      (maxItems === undefined && retainedBytes > MAX_DIRECTORY_BYTES)
    ) {
      throw new GitLabDiscoveryError('GitLab permission directory exceeded its response budget')
    }
    itemCount += body.length
    if (maxItems !== undefined) {
      const currentPage = response.headers.get('x-page')
      if (currentPage !== null && currentPage !== String(page + 1))
        throw new GitLabDiscoveryError('GitLab returned an unexpected page. Retry the update.')
      const totalHeader = response.headers.get('x-total')
      if (totalHeader !== null) {
        const total = Number(totalHeader)
        if (!/^\d+$/.test(totalHeader) || !Number.isSafeInteger(total))
          throw new GitLabDiscoveryError('GitLab returned an invalid group project total.')
        if (total > maxItems)
          throw new GitLabDiscoveryError(
            'GitLab group exceeds 50,000 projects. Choose a narrower group.'
          )
        if (expectedTotal !== undefined && total !== expectedTotal)
          throw new GitLabDiscoveryError(
            'GitLab group projects changed during discovery. Retry the update.'
          )
        expectedTotal = total
      }
      if (itemCount > maxItems)
        throw new GitLabDiscoveryError(
          'GitLab group exceeds 50,000 projects. Choose a narrower group.'
        )
    }
    const link = response.headers
      .get('link')
      ?.split(',')
      .find((part) => /rel="?next"?/i.test(part))
    const linked = link?.match(/<([^>]+)>/)?.[1]
    const totalPages = response.headers.get('x-total-pages')
    const nextPage = response.headers.get('x-next-page')
    if (
      maxItems !== undefined &&
      ((link && !linked) || (nextPage && nextPage !== String(page + 2)))
    )
      throw new GitLabDiscoveryError('GitLab returned an invalid next page.')
    if (linked) {
      const candidate = new URL(linked, initial)
      if (candidate.origin !== initial.origin || candidate.pathname !== initial.pathname) {
        throw new GitLabDiscoveryError('GitLab permission pagination changed its source')
      }
      if (
        maxItems !== undefined &&
        [...initial.searchParams].some(
          ([key, value]) => key !== 'page' && candidate.searchParams.get(key) !== value
        )
      )
        throw new GitLabDiscoveryError('GitLab group pagination changed its scope')
      if (maxItems !== undefined) {
        if (candidate.searchParams.get('page') !== String(page + 2))
          throw new GitLabDiscoveryError('GitLab returned a non-contiguous group listing.')
        next = new URL(initial)
        next.searchParams.set('page', String(page + 2))
      } else next = candidate
    } else if (nextPage) {
      if (!/^\d+$/.test(nextPage)) throw new GitLabDiscoveryError('Invalid GitLab permission page')
      next = new URL(initial)
      next.searchParams.set('page', nextPage)
    } else if (
      maxItems !== undefined &&
      body.length === PAGE_SIZE &&
      nextPage === null &&
      (totalPages === null || Number(totalPages) > page + 1)
    ) {
      next = new URL(initial)
      next.searchParams.set('page', String(page + 2))
    } else {
      next = null
    }
    if (
      expectedTotal !== undefined &&
      (itemCount > expectedTotal || (!next && itemCount !== expectedTotal))
    )
      throw new GitLabDiscoveryError('GitLab group project listing was incomplete')
    if (maxItems !== undefined && totalPages !== null) {
      const last = Number(totalPages)
      const pastEnd = last === 0 ? itemCount > 0 : page + 1 > last
      if (
        !/^\d+$/.test(totalPages) ||
        !Number.isSafeInteger(last) ||
        pastEnd ||
        Boolean(next) !== page + 1 < last
      )
        throw new GitLabDiscoveryError(
          'GitLab returned inconsistent page counts. Retry the update.'
        )
    }
    if (maxItems !== undefined && next && !body.length)
      throw new GitLabDiscoveryError('GitLab returned an empty page before the end of the listing.')
    if (next && page + 1 >= maxPages)
      throw new GitLabDiscoveryError('GitLab permission directory exceeded its page limit')
    yield { rows: body, page: page + 1, count: itemCount, total: expectedTotal, done: !next }
  }
}

async function listAll<T>(url: string, token: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = []
  for await (const page of listPages<T>(url, token, signal)) items.push(...page.rows)
  return items
}

/**
 * A GitLab user's primary email when it identifies them: an active, unlocked user who confirmed
 * it. An administrator token sees this email; a public profile email proves nothing.
 */
export function verifiedGitLabEmail(person: {
  state?: unknown
  locked?: unknown
  confirmed_at?: unknown
  email?: unknown
}): string | null {
  if (
    person.state !== 'active' ||
    person.locked === true ||
    typeof person.confirmed_at !== 'string' ||
    !Number.isFinite(Date.parse(person.confirmed_at)) ||
    typeof person.email !== 'string'
  )
    return null
  return userToken(person.email) ? normalizeEmail(person.email) : null
}

function activeRole(member: GitLabPermissionMember | undefined, now: Date): number {
  if (!member || member.state !== 'active') return 0
  if (member.expires_at) {
    const expiry = Date.parse(`${member.expires_at}T00:00:00Z`)
    if (!Number.isFinite(expiry) || expiry <= now.getTime()) return 0
  }
  return [10, 15, 20, 25, 30, 40, 50].includes(member.access_level) ? member.access_level : 0
}

function accessLevel(project: GitLabPermissionProject, feature: Feature): string | undefined {
  return feature === 'confidential_issues'
    ? project.issues_access_level
    : project[`${feature}_access_level`]
}

/** Base-role permissions only; custom roles can add access but never widen this conservative mirror. */
export function gitLabFeatureAudience(
  project: GitLabPermissionProject,
  users: readonly GitLabPermissionUser[],
  members: readonly GitLabPermissionMember[],
  feature: Feature,
  now = new Date(),
  policy: Pick<GitLabSourcePolicy, 'implicitAdmin' | 'plannerCanReadCode'> = {
    implicitAdmin: false,
    plannerCanReadCode: false,
  }
): string[] {
  const level = accessLevel(project, feature)
  if (level !== 'enabled' && level !== 'private') return []
  const roles = new Map(members.map((member) => [member.id, activeRole(member, now)]))
  const repositoryAudience =
    feature === 'merge_requests'
      ? new Set(gitLabFeatureAudience(project, users, members, 'repository', now, policy))
      : null
  const emails = new Set<string>()
  for (const person of users) {
    const email = verifiedGitLabEmail(person)
    if (!email) continue
    if (repositoryAudience && !repositoryAudience.has(email)) continue
    const role = roles.get(person.id) ?? 0
    const codeMinimum = policy.plannerCanReadCode ? 15 : 20
    const minimum =
      feature === 'repository'
        ? codeMinimum
        : feature === 'merge_requests'
          ? person.external === true && project.visibility === 'internal'
            ? 20
            : codeMinimum
          : feature === 'confidential_issues'
            ? 15
            : 10
    const broad =
      feature !== 'confidential_issues' &&
      (project.visibility === 'public' ||
        (project.visibility === 'internal' && person.external === false))
    const featureMinimum = feature === 'merge_requests' ? 20 : 10
    const featureAvailable = level === 'enabled' || role >= featureMinimum
    if (
      (person.is_admin === true && policy.implicitAdmin) ||
      (featureAvailable && (role >= minimum || broad))
    )
      emails.add(email)
  }
  return [...emails].sort()
}

function groupId(projectId: number, feature: Feature): string {
  return `project:${projectId}:${feature}`
}

async function loadSnapshot(
  token: string,
  config: Record<string, unknown>,
  signal?: AbortSignal
): Promise<PermissionSnapshot> {
  await requireAdministrator(token, config, signal)
  const { base, project } = sourceAddress(config)
  // Policy discovery runs alongside the listings, whose failures are still the ones reported.
  // Any failure stops the reads still running.
  const stop = new AbortController()
  const reads = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  const recordRead = read<GitLabPermissionProject>(
    `${base}/projects/${project}`,
    token,
    'project',
    false,
    reads
  )
  const policyRead = discoverGitLabPermissionPolicy(token, config, recordRead, false, reads)
  policyRead.catch(() => {})
  try {
    const [record, users, members] = await Promise.all([
      recordRead,
      listAll<GitLabPermissionUser>(
        `${base}/users?pagination=keyset&order_by=id&sort=asc`,
        token,
        reads
      ),
      listAll<GitLabPermissionMember>(`${base}/projects/${project}/members/all`, token, reads),
    ])
    if (
      !Number.isInteger(record.id) ||
      !['private', 'internal', 'public'].includes(record.visibility)
    ) {
      throw new Error('GitLab did not return an authoritative project identity and visibility')
    }
    return { project: record, users, members, policy: await policyRead }
  } finally {
    stop.abort()
  }
}

function snapshot(
  token: string,
  config: Record<string, unknown>,
  context?: Record<string, unknown>,
  refresh = false,
  signal?: AbortSignal
) {
  if (!context) return loadSnapshot(token, config, signal)
  const source = sourceAddress(config)
  const address = `${source.base}/projects/${source.project}`
  const cached = snapshots.get(context)
  if (!refresh && cached?.token === token && cached.address === address) return cached.value
  const value = loadSnapshot(token, config, signal)
  snapshots.set(context, { token, address, value })
  return value
}

/** A project's feature audiences reuse the shared external-directory refresh and expiry path. */
export async function openGitLabDirectory(
  token: string,
  config: Record<string, unknown>,
  context?: Record<string, unknown>,
  signal?: AbortSignal
): Promise<ConnectorDirectory> {
  const csv = getGitLabCsvContext(context)
  if (csv) {
    return {
      providerId: 'gitlab',
      tenantId: `csv-${csv.connectorId}`,
      listGroups: async () => [],
      listGroupMembers: async (group) => ({ group, memberTokens: [], complete: true }),
    }
  }
  const { tenant, base, project } = sourceAddress(config)
  const identity = await read<{ id: number }>(
    `${base}/projects/${project}`,
    token,
    'project',
    false,
    signal
  )
  if (!Number.isInteger(identity.id)) throw new Error('GitLab did not return a project identity')
  const groups = FEATURES.map((feature) => ({ id: groupId(identity.id, feature) }))
  let pending: Promise<PermissionSnapshot> | undefined
  /** A new directory lease must never reuse an earlier content-ACL snapshot. */
  const currentSnapshot = () => {
    pending ??= snapshot(token, config, context, true, signal).then((state) => {
      if (state.project.id !== identity.id)
        throw new Error('GitLab project identity changed during directory sync')
      return state
    })
    return pending
  }
  return {
    providerId: 'gitlab',
    tenantId: `${tenant}/${identity.id}`,
    listGroups: async () => {
      await currentSnapshot()
      return groups
    },
    listGroupMembers: async (group) => {
      const state = await currentSnapshot()
      const feature = FEATURES.find(
        (candidate) => group.id === groupId(state.project.id, candidate)
      )
      if (!feature) throw new Error('Unknown GitLab permission group')
      return {
        group,
        memberTokens: gitLabFeatureAudience(
          state.project,
          state.users,
          state.members,
          feature,
          new Date(),
          state.policy
        ).map((email) => userToken(email)!),
        complete: true,
      }
    },
  }
}

/**
 * The project feature that governs each document ID prefix. Commits are live Search references the
 * crawl never lists; they belong to the repository like files.
 */
const DOCUMENT_FEATURES: Record<string, Feature> = {
  file: 'repository',
  commit: 'repository',
  merge_request: 'merge_requests',
  wiki: 'wiki',
  issue: 'issues',
}

function documentFeature(externalId: string): Feature | null {
  const separator = externalId.indexOf(':')
  const prefix = separator > 0 ? externalId.slice(0, separator) : ''
  return Object.hasOwn(DOCUMENT_FEATURES, prefix) ? (DOCUMENT_FEATURES[prefix] ?? null) : null
}

/** Permissions are fetched independently from content hashes, including unchanged confidential issues. */
export async function getGitLabDocumentAcls(
  token: string,
  config: Record<string, unknown>,
  documents: readonly ExternalDocument[],
  context?: Record<string, unknown>
): Promise<Record<string, string[]>> {
  const csv = getGitLabCsvContext(context)
  if (csv) {
    const result: Record<string, string[]> = {}
    for (const doc of documents) {
      const known = documentFeature(doc.externalId) !== null
      const excluded =
        doc.skippedReason ||
        (doc.externalId.startsWith('issue:') && doc.metadata?.confidential !== false)
      result[doc.externalId] = known && !excluded ? [gitLabCsvGroupToken(csv.connectorId)] : []
    }
    return result
  }
  const state = await snapshot(token, config, context)
  const { tenant } = sourceAddress(config)
  const users = new Map(state.users.map((person) => [person.id, person]))
  const issueAudience = new Set(
    gitLabFeatureAudience(
      state.project,
      state.users,
      state.members,
      'issues',
      new Date(),
      state.policy
    )
  )
  const result: Record<string, string[]> = {}
  for (const doc of documents) {
    const feature = documentFeature(doc.externalId)
    if (
      !feature ||
      !['enabled', 'private'].includes(accessLevel(state.project, feature) ?? '') ||
      (feature === 'merge_requests' &&
        !['enabled', 'private'].includes(state.project.repository_access_level ?? ''))
    ) {
      result[doc.externalId] = []
      continue
    }
    const confidential = feature === 'issues' && doc.metadata?.confidential === true
    if (feature === 'issues' && typeof doc.metadata?.confidential !== 'boolean') {
      result[doc.externalId] = []
      continue
    }
    if (feature === 'issues' || feature === 'merge_requests') {
      const authorId = doc.metadata?.authorId
      const author = typeof authorId === 'number' ? users.get(authorId) : undefined
      if (!author || typeof author.state !== 'string') {
        result[doc.externalId] = []
        continue
      }
      /** GitLab hides work items by banned authors; other inactive authors do not hide content. */
      if (author.state === 'banned') {
        result[doc.externalId] = state.policy.implicitAdmin
          ? sortAccessTokens(
              state.users.flatMap((person) => {
                const grant =
                  person.is_admin === true ? userToken(verifiedGitLabEmail(person)) : null
                return grant ? [grant] : []
              })
            )
          : []
        continue
      }
    }
    const sourceGroup = groupToken({
      providerId: 'gitlab',
      tenantId: `${tenant}/${state.project.id}`,
      groupId: groupId(state.project.id, confidential ? 'confidential_issues' : feature),
    })
    if (!sourceGroup) throw new Error('GitLab returned an invalid permission group identity')
    const acl = [sourceGroup]
    if (confidential) {
      const authorId = doc.metadata?.authorId
      const assignees = doc.metadata?.assigneeIds
      const ids = new Set<number>(
        Array.isArray(assignees)
          ? assignees.filter((id): id is number => typeof id === 'number')
          : []
      )
      if (typeof authorId === 'number') ids.add(authorId)
      for (const id of ids) {
        const person = users.get(id)
        const email = person ? verifiedGitLabEmail(person) : null
        const grant = userToken(email)
        if (grant && email && issueAudience.has(email)) acl.push(grant)
      }
    }
    result[doc.externalId] = sortAccessTokens(acl)
  }
  return result
}
