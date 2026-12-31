import { db } from '@sim/db'
import { knowledgeBase, knowledgeConnector } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { describeError } from '@sim/utils/errors'
import { canonicalJson, omit } from '@sim/utils/object'
import { compareStrings, stripSurroundingSlashes } from '@sim/utils/string'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import { z } from 'zod'
import { decryptApiKey } from '@/lib/api-key/crypto'
import type { GitLabSearchKind } from '@/lib/api/contracts/mothership-assistant-tools'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { createUserKnowledgeAccessProvider } from '@/lib/knowledge/access/scope'
import { groupToken, userTokenEmail } from '@/lib/knowledge/access/tokens'
import {
  connectorsGrantingSubject,
  countConnectorMetadataItems,
  countGrantedCollections,
  hasConnectorPermissionGrant,
  readConnectorPermissionGrants,
  readConnectorPermissionMetadata,
} from '@/lib/knowledge/connectors/permission-store'
import { dateSortDirection, hasDateBounds, nativeText } from '@/lib/knowledge/live/dates'
import {
  GITLAB_AUTHORED_KINDS,
  GITLAB_NO_DATES,
  GITLAB_OPT_IN_KINDS,
  GITLAB_UNDATED_KINDS,
  type GitLabCodeScope,
  gitLabDocumentUrl,
  type GitLabPerson,
  gitLabProjectPath,
  isGitLabMergedCursor,
  readGitLab,
  resolveGitLabPerson,
  searchGitLab,
} from '@/lib/knowledge/live/gitlab'
import { gitLabActivity } from '@/lib/knowledge/live/gitlab-activity'
import {
  array,
  isCommitSha,
  NativeRefusal,
  NativeSearchError,
  object,
  segment,
  string,
  withRequestSignal,
} from '@/lib/knowledge/live/http'
import { isOnHost } from '@/lib/knowledge/live/links'
import { collectNativePages, interleaveByRank, joinMessages } from '@/lib/knowledge/live/pages'
import {
  addPartialMatches,
  allowsPartialMatches,
  ANY_TERM_BUDGET_MS,
  rankPartialMatches,
} from '@/lib/knowledge/live/term-fallback'
import type {
  LiveAccount,
  NativeActivityInput,
  NativeActivityPage,
  NativeClient,
  NativeDocument,
  NativePage,
  NativeSearchInput,
} from '@/lib/knowledge/live/types'
import { recordSearchProviderSignal } from '@/lib/knowledge/search/diagnostics'
import { searchIntegrationAccessCondition } from '@/lib/knowledge/search/integration-policy'
import {
  gitLabAnyTermQuery,
  holdsHalfTheTerms,
  significantTerms,
} from '@/lib/knowledge/search/text-match'
import {
  GITLAB_GROUP_MAX_PROJECTS,
  gitLabGroupMatchesConfig,
  type GitLabGroupScope,
  gitLabProjectInGroup,
} from '@/connectors/gitlab/group'
import {
  readGitLabPermissionMetadata,
  readGitLabPermissionSummaries,
  seedGitLabPermissionContext,
} from '@/connectors/gitlab/permission-config/repository'
import {
  getGitLabCsvContext,
  gitLabCsvGroupToken,
  type GitLabCsvSyncContext,
  setGitLabCsvContext,
} from '@/connectors/gitlab/permission-config/types'
import { getGitLabDocumentAcls, openGitLabDirectory } from '@/connectors/gitlab/permissions'
import { parseMultiValue } from '@/connectors/utils'
import { normalizeGitLabHost } from '@/tools/gitlab/utils'

const logger = createLogger('SimSearchGitLabSources')
const PREFIX = 'gitlab-source:'

/** Canonical admin-managed sources only. Neither credentials nor indexed documents leave this module. */
async function sources(owner: ResourceOwner, connectorIds?: string[]) {
  return db
    .select({
      id: knowledgeConnector.id,
      config: knowledgeConnector.sourceConfig,
      encryptedApiKey: knowledgeConnector.encryptedApiKey,
    })
    .from(knowledgeConnector)
    .innerJoin(knowledgeBase, eq(knowledgeBase.id, knowledgeConnector.knowledgeBaseId))
    .where(
      and(
        resourceScopeCondition(knowledgeBase, resourceScopeFromOwner(owner)),
        eq(knowledgeBase.isSearchIndex, true),
        eq(knowledgeConnector.connectorType, 'gitlab'),
        eq(knowledgeConnector.accessMode, 'admin'),
        inArray(knowledgeConnector.status, ['active', 'pending', 'syncing', 'error']),
        isNull(knowledgeBase.deletedAt),
        isNull(knowledgeConnector.deletedAt),
        isNull(knowledgeConnector.archivedAt),
        searchIntegrationAccessCondition(),
        connectorIds ? inArray(knowledgeConnector.id, connectorIds) : undefined
      )
    )
}

/** The viewer's own identity token, the subject every GitLab grant is checked against. */
async function viewerToken(owner: ResourceOwner, userId: string): Promise<string | undefined> {
  const access = await createUserKnowledgeAccessProvider(userId, {
    workspaceId: owner.workspaceId ?? undefined,
    organizationId: owner.organizationId ?? undefined,
  }).get()
  return access.kind === 'user' ? access.tokens.find((value) => value.startsWith('u:')) : undefined
}

/** The IDs of CSV-permission sources that grant the viewer no project. */
async function ungrantedSources(csv: string[], own: string): Promise<Set<string>> {
  const granted = await connectorsGrantingSubject(csv, own)
  return new Set(csv.filter((id) => !granted.has(id)))
}

/**
 * A source whose uploaded permissions grant the viewer nothing could never return a result, so it
 * is left out rather than reported unavailable on every search. Sources that check permissions
 * with GitLab, any whose stored permissions cannot be read, and every source when this check
 * itself fails stay listed: their session decides.
 */
export async function listAdminGitLabAccounts(
  owner: ResourceOwner,
  userId: string
): Promise<LiveAccount[]> {
  const rows = await sources(owner)
  if (!rows.length) return []
  const uncheckedGrants = (error: unknown) => {
    logger.warn('GitLab source grants could not be checked; listing every source', {
      error: describeError(error),
    })
    return undefined
  }
  const csv = await readGitLabPermissionSummaries(rows.map((source) => source.id))
    .then((summaries) =>
      [...summaries].filter(([, summary]) => summary.mode === 'csv').map(([id]) => id)
    )
    .catch(uncheckedGrants)
  const own = csv?.length ? await viewerToken(owner, userId).catch(uncheckedGrants) : undefined
  const hidden =
    (csv && own ? await ungrantedSources(csv, own).catch(uncheckedGrants) : undefined) ??
    new Set<string>()
  const listed = rows.filter((source) => !hidden.has(source.id))
  const sets = csv
    ? await sourceSets(rows, listed, csv, own).catch((error: unknown) => {
        logger.warn('GitLab group sources could not be combined; listing each alone', {
          error: describeError(error),
        })
        return new Map<string, string[]>()
      })
    : new Map<string, string[]>()
  return listed.flatMap((source): LiveAccount[] => {
    const members = sets.get(source.id)
    if (members && members[0] !== source.id) return []
    return [
      {
        id: `${PREFIX}${source.id}`,
        provider: 'gitlab',
        providerId: 'gitlab',
        displayName: 'GitLab',
        type: 'admin_source',
        scopes: [],
        ...(members ? { memberAccountIds: members.map((id) => `${PREFIX}${id}`) } : {}),
      },
    ]
  })
}

function hostOf(config: Record<string, unknown>): string {
  return normalizeGitLabHost(config.host).toLowerCase()
}

/**
 * What a group source shares with every source it is searched together with: its host, its token
 * (compared by digest), and every setting but the group itself.
 */
function searchedAs(config: Record<string, unknown>, token: string): string {
  return canonicalJson([
    hostOf(config),
    sha256Hex(token),
    omit(config, ['host', 'group', 'includeSubgroups']),
  ])
}

/**
 * Listed group sources one account must merge before they are searched together. A few groups are
 * searched exactly and cheaply one by one, while one instance-wide search would mostly return
 * projects the viewer cannot see.
 */
const MIN_COMBINED_GROUPS = 5

/**
 * GitLab's multi-tenant hosted services. One instance-wide search there spans every public project
 * the token can see, so the organization's own groups are never searched together on them.
 */
const SHARED_GITLAB_HOSTS = new Set(['gitlab.com', 'www.gitlab.com', 'gitlab.cn'])

/**
 * Each listed CSV-permission group source of a set of at least {@link MIN_COMBINED_GROUPS} that
 * share {@link searchedAs}, mapped to all of them, sorted by ID. The first is the ID of the account
 * that searches them. A source limited to one branch, on a {@link SHARED_GITLAB_HOSTS} host, or
 * whose host or token cannot be read, is listed alone, as is every source of a set granting the
 * viewer under {@link MIN_COMBINED_GRANTED_SHARE} of the projects the organization imported from
 * its host. A project the set grants through several overlapping groups counts once for the
 * viewer; the host total still counts it once per group importing it, which only lowers the share
 * and so errs toward searching each group alone.
 */
async function sourceSets(
  rows: Awaited<ReturnType<typeof sources>>,
  listed: Awaited<ReturnType<typeof sources>>,
  csvSources: string[],
  own: string | undefined
): Promise<Map<string, string[]>> {
  const sets = new Map<string, string[]>()
  if (!own || listed.length < MIN_COMBINED_GROUPS) return sets
  const csv = new Set(csvSources)
  const keyed = await Promise.all(
    listed.map(async ({ id, config, encryptedApiKey }) => {
      const settings = object(config)
      if (settings.scope !== 'group' || string(settings.ref) || !csv.has(id) || !encryptedApiKey)
        return undefined
      try {
        const host = hostOf(settings)
        if (SHARED_GITLAB_HOSTS.has(host.split(':')[0])) return undefined
        const { decrypted } = await decryptApiKey(encryptedApiKey)
        return { id, key: searchedAs(settings, decrypted), host }
      } catch {
        return undefined
      }
    })
  )
  const candidates = [
    ...groupBy(
      keyed.filter((entry) => entry !== undefined),
      (entry) => entry.key
    ).values(),
  ].filter((entries) => entries.length >= MIN_COMBINED_GROUPS)
  if (!candidates.length) return sets
  const groupSources = rows.filter(({ config }) => object(config).scope === 'group')
  const [imported, granted] = await Promise.all([
    countConnectorMetadataItems(
      groupSources.map(({ id }) => id),
      'projects'
    ),
    Promise.all(
      candidates.map((entries) =>
        countGrantedCollections(
          entries.map(({ id }) => id),
          own
        )
      )
    ),
  ])
  const hostProjects = new Map<string, number>()
  /** Hosts with a group source whose catalog size is unknown, so their total cannot be trusted. */
  const uncounted = new Set<string>()
  for (const { id, config } of groupSources) {
    try {
      const host = hostOf(object(config))
      const projects = imported.get(id)
      if (projects === undefined) uncounted.add(host)
      hostProjects.set(host, (hostProjects.get(host) ?? 0) + (projects ?? 0))
    } catch {}
  }
  for (const [index, entries] of candidates.entries()) {
    const viewerProjects = granted[index]
    const host = entries[0].host
    const hostTotal = hostProjects.get(host) ?? 0
    if (
      uncounted.has(host) ||
      !hostTotal ||
      viewerProjects / hostTotal < MIN_COMBINED_GRANTED_SHARE
    )
      continue
    const ids = entries.map((entry) => entry.id).sort(compareStrings)
    for (const id of ids) sets.set(id, ids)
  }
  return sets
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(key(item))
    if (group) group.push(item)
    else groups.set(key(item), [item])
  }
  return groups
}

/** Whether a live account ID names an administrator-managed GitLab source. */
export function isAdminGitLabAccountId(accountId: string): boolean {
  return accountId.startsWith(PREFIX)
}

/** The source IDs an admin GitLab account searches: its members when combined, else itself. */
function sourceIds(account: LiveAccount): string[] {
  return (account.memberAccountIds ?? [account.id]).map((id) => id.slice(PREFIX.length))
}

/**
 * The administrator GitLab accounts among `accounts` whose sources imported one of `projects`,
 * matched by host and case-insensitive path in one read of their stored permission imports. It
 * only decides which accounts a link read tries first, since each still checks the reader's
 * grants, so a failed read answers none.
 */
export async function adminGitLabAccountsHolding(
  accounts: readonly LiveAccount[],
  projects: readonly { host: string; path: string }[]
): Promise<Set<string>> {
  const admin = accounts.filter((account) => isAdminGitLabAccountId(account.id))
  if (!admin.length || !projects.length) return new Set()
  const rows = await readConnectorPermissionMetadata(admin.flatMap(sourceIds), [
    'host',
    'projects',
    'projectPath',
  ]).catch((error: unknown) => {
    logger.warn('GitLab source catalogs could not be read; trying sources in listing order', {
      error: describeError(error),
    })
    return []
  })
  const holding = new Set(
    rows
      .filter(({ metadata }) => {
        const stored = object(metadata)
        let origin: string
        try {
          origin = `https://${normalizeGitLabHost(stored.host)}`
        } catch {
          return false
        }
        const paths = [
          string(stored.projectPath),
          ...array(stored.projects).map((project) => string(project.path)),
        ].map((path) => path.toLowerCase())
        return projects.some(
          (project) => isOnHost(project, origin) && paths.includes(project.path.toLowerCase())
        )
      })
      .map(({ connectorId }) => connectorId)
  )
  return new Set(
    admin.filter((account) => sourceIds(account).some((id) => holding.has(id))).map(({ id }) => id)
  )
}

/**
 * The account's token, host and sources. Sources searched together must still share
 * {@link searchedAs}, as they did when listed; one removed or unreadable since is left out.
 */
export async function resolveAdminGitLabAccount(owner: ResourceOwner, account: LiveAccount) {
  const ids = sourceIds(account)
  const rows = new Map((await sources(owner, ids)).map((row) => [row.id, row]))
  const unavailable = () =>
    new NativeRefusal(
      'source_unavailable',
      'Ask an organization admin to check the GitLab connection.'
    )
  if (!isAdminGitLabAccountId(account.id)) throw unavailable()
  const dropped: string[] = []
  const opened = await Promise.all(
    ids.map(async (id) => {
      const row = rows.get(id)
      try {
        if (!row?.encryptedApiKey) throw unavailable()
        const { decrypted } = await decryptApiKey(row.encryptedApiKey)
        return [{ source: { id, config: object(row.config) }, token: decrypted }]
      } catch (error) {
        if (!account.memberAccountIds) throw error
        logger.warn('GitLab source left out of a combined account: removed or unreadable', {
          connectorId: id,
        })
        dropped.push(id)
        return []
      }
    })
  )
  const [first, ...rest] = opened.flat()
  if (!first) throw unavailable()
  const expected = searchedAs(first.source.config, first.token)
  if (rest.some((member) => searchedAs(member.source.config, member.token) !== expected))
    throw unavailable()
  const origin = `https://${normalizeGitLabHost(first.source.config.host)}`
  return {
    account,
    accessToken: first.token,
    origin,
    adminSource: first.source,
    combined: account.memberAccountIds
      ? { accountId: account.id, sources: rest.map((member) => member.source), dropped }
      : undefined,
  }
}

type Reference = Pick<NativeDocument, 'id' | 'container' | 'kind' | 'revision'>
type AdminSource = { id: string; config: Record<string, unknown> }

type KindSearch = Pick<NativeSearchInput, 'native' | 'involving' | 'filters'>

/**
 * The source's kinds a search covers: the one it names, or all but the opt-in kinds, and for a
 * person filter only the kinds whose items have an author, for a date filter only dated ones.
 */
function defaultKinds(kinds: GitLabSearchKind[], search: KindSearch): GitLabSearchKind[] {
  const requested = search.native?.kind
  if (requested) return kinds.filter((kind) => kind === requested)
  const dated = hasDateBounds(search.filters)
  return kinds.filter(
    (kind) =>
      !GITLAB_OPT_IN_KINDS.includes(kind) &&
      (!search.involving || GITLAB_AUTHORED_KINDS.has(kind)) &&
      !(dated && GITLAB_UNDATED_KINDS.has(kind))
  )
}

/** Why a search without a kind left out the undated kinds the source serves, when a date filter did. */
function undatedKindsNote(kinds: GitLabSearchKind[], search: KindSearch): string | undefined {
  return !search.native?.kind &&
    !search.involving &&
    hasDateBounds(search.filters) &&
    kinds.some((kind) => GITLAB_UNDATED_KINDS.has(kind))
    ? GITLAB_NO_DATES
    : undefined
}

/** The page with a note added to its message. */
const withNote = (page: NativePage, note: string | undefined): NativePage =>
  note ? { ...page, message: joinMessages([page.message, note]) } : page

/** The answer to a search that covers none of the source's kinds. */
function noKindsSearched(search: KindSearch, undatedNote: string | undefined): NativePage {
  if (search.native?.kind) return kindNotServed(search.native.kind)
  return undatedNote ? { documents: [], outOfScope: true, message: undatedNote } : { documents: [] }
}

/**
 * The GitLab user a person filter names: for `me`, the viewer's own verified organization email,
 * never the source's service account; otherwise the email given.
 */
async function gitLabPerson(
  client: NativeClient,
  own: string,
  involving: string | undefined
): Promise<GitLabPerson | undefined> {
  if (!involving) return undefined
  return involving === 'me'
    ? viewerGitLabPerson(client, own)
    : resolveGitLabPerson(client, involving)
}

/** The viewer's GitLab user, found by their verified organization email, never the token's. */
function viewerGitLabPerson(client: NativeClient, own: string): Promise<GitLabPerson> {
  const email = userTokenEmail(own)
  if (!email)
    throw new NativeRefusal('no_verified_email', 'GitLab search requires a verified email.')
  return resolveGitLabPerson(client, email)
}

/** The connector document ID prefix each kind's permissions are evaluated under. */
const GITLAB_DOCUMENT_PREFIXES = {
  code: 'file',
  commits: 'commit',
  issues: 'issue',
  merge_requests: 'merge_request',
  wiki: 'wiki',
} satisfies Record<GitLabSearchKind, string>

/** What a search names each collection by when a source does not serve it. */
const GITLAB_KIND_LABELS = {
  code: 'code',
  commits: 'commits',
  issues: 'issues',
  merge_requests: 'merge requests',
  wiki: 'wiki pages',
} satisfies Record<GitLabSearchKind, string>

const isGitLabKind = (kind: string | undefined): kind is GitLabSearchKind =>
  kind !== undefined && Object.hasOwn(GITLAB_KIND_LABELS, kind)

/** The answer to a search naming a collection the source does not serve, rather than an empty page. */
function kindNotServed(kind: string): NativePage {
  recordSearchProviderSignal('gitlab.skipped_kind_not_served')
  return {
    documents: [],
    outOfScope: true,
    message: isGitLabKind(kind)
      ? `This GitLab connection does not search ${GITLAB_KIND_LABELS[kind]}. Search another kind, or none.`
      : 'This GitLab connection does not search that kind. Search another kind, or none.',
  }
}

/**
 * The answer to a search naming a project the source does not search. A project the viewer is not
 * granted is answered the same, so the answer never tells them which projects exist.
 */
function projectNotSearched(): NativePage {
  recordSearchProviderSignal('gitlab.skipped_project_not_covered')
  return {
    documents: [],
    outOfScope: true,
    message:
      'No GitLab group or project searched here holds the project named, or it is not available to your account. Name the project by its ID or path, or search without a project.',
  }
}

/**
 * The path or ID a project filter names, without surrounding slashes or a trailing `.git`: from a
 * project URL on the source's host, its path before any `/-/` part; otherwise the filter itself.
 */
function namedProjectPath(named: string, host: string): string {
  const trimmed = named.trim()
  let path = trimmed
  try {
    const url = new URL(trimmed)
    // Parsed like the URL, so a default port written in the source's host still matches.
    const sourceHost = new URL(`${url.protocol}//${host}`).host
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      url.host.toLowerCase() === sourceHost.toLowerCase()
    )
      path = url.pathname.split('/-/')[0] ?? ''
  } catch {}
  return stripSurroundingSlashes(path).replace(/\.git$/i, '')
}

/**
 * The collections a source serves. Commits come with code, except where the source limits code to
 * a path or file types: a commit's message and diff span files outside that limit.
 */
function gitLabSourceKinds(config: Record<string, unknown>): GitLabSearchKind[] {
  const commits: GitLabSearchKind[] =
    string(config.pathPrefix).trim() || string(config.fileExtensions).trim() ? [] : ['commits']
  switch (config.contentTypes || 'both') {
    case 'all':
      return ['code', 'wiki', 'issues', 'merge_requests', ...commits]
    case 'repo':
      return ['code', ...commits]
    case 'wiki':
      return ['wiki']
    case 'issues':
      return ['issues']
    case 'merge_requests':
      return ['merge_requests']
    case 'both':
      return ['wiki', 'issues']
    default:
      return []
  }
}

/** Whether an issue passes the source's state, label and milestone filters. */
function servesIssue(config: Record<string, unknown>, row: Record<string, unknown>): boolean {
  const state = string(config.issueState)
  if (state && state !== 'all' && row.state !== state) return false
  const labels = parseMultiValue(string(config.issueLabels))
  if (labels.some((label) => !Array.isArray(row.labels) || !row.labels.includes(label)))
    return false
  return !config.issueMilestone || object(row.milestone).title === config.issueMilestone
}

/** Fresh source ACL evidence is request-local. CSV grants remain connector-local and administrator maintained. */
interface GitLabSessionInput {
  owner: ResourceOwner
  userId: string
  source: AdminSource
  /**
   * For group sources searched as one account: the account, its sources besides `source` (the
   * same host, token and settings), and those that could not be opened.
   */
  combined?: { accountId: string; sources: AdminSource[]; dropped: string[] }
  token: string
  client: NativeClient
  signal: AbortSignal
  /** Until when, in epoch milliseconds, an empty search may look again; absent, it never does. */
  emptyRetryUntil?: number
}

export async function createAdminGitLabSession(input: GitLabSessionInput) {
  const own = await viewerToken(input.owner, input.userId)
  if (!own)
    throw new NativeRefusal(
      'no_verified_identity',
      'GitLab search requires a verified organization identity.'
    )
  const session =
    input.source.config.scope === 'group'
      ? await createGroupSession(input, own)
      : await createProjectSession(input, own)
  return {
    ...session,
    async search(search: NativeSearchInput): Promise<NativePage> {
      const kind = search.native?.kind
      recordSearchProviderSignal(isGitLabKind(kind) ? `gitlab.kind.${kind}` : 'gitlab.kind.default')
      if (search.native?.project) recordSearchProviderSignal('gitlab.project_scoped')
      const page = await session.search(search)
      recordSearchProviderSignal('gitlab.rows_page', page.documents.length)
      return page
    },
  }
}

async function createProjectSession(
  input: GitLabSessionInput,
  own: string,
  groupProject?: {
    identity: GitLabCsvSyncContext
    csv: boolean
    /** Refuses unless GitLab still has the project's group as imported. */
    checkGroup: () => Promise<void>
  }
) {
  const { source, token, client, signal } = input
  const { config } = source
  const context = {}
  if (groupProject?.csv) setGitLabCsvContext(context, groupProject.identity)
  else if (!groupProject) await seedGitLabPermissionContext(source.id, context)
  const csv = getGitLabCsvContext(context)
  const tokens = new Set([own])
  let project: string
  let projectPath: string
  /** Starts the project read early; a malformed reference rejects it instead of throwing first. */
  const readProject = async (options?: { memo: true }) =>
    client.json(gitLabProjectPath(string(config.project)), options)
  /** Indexed ACL rewrites do not govern current CSV grants for provider-backed reads. */
  if (
    csv &&
    !(await hasConnectorPermissionGrant(
      source.id,
      groupProject ? `project:${groupProject.identity.projectId}` : 'project',
      own
    ))
  )
    throw new NativeRefusal('not_granted', 'This GitLab source is not available to your account.')
  // Asked once a grant allows GitLab requests, alongside the reads below, and still checked first.
  const groupChecked = groupProject?.checkGroup()
  groupChecked?.catch(() => {})
  if (csv) {
    const viewerRead = client.json('/api/v4/user', { memo: true })
    const recordRead = readProject({ memo: true })
    // Read together; the token's identity is still checked first.
    viewerRead.catch(() => {})
    recordRead.catch(() => {})
    await groupChecked
    const viewer = object(await viewerRead)
    if (viewer.state !== 'active' || viewer.locked === true || !Number.isSafeInteger(viewer.id))
      throw new NativeSearchError(
        'reconnect',
        'An active GitLab identity with read_api access is required'
      )
    const record = object(await recordRead)
    if (
      normalizeGitLabHost(config.host) !== csv.host ||
      record.id !== csv.projectId ||
      record.path_with_namespace !== csv.projectPath
    )
      throw new NativeRefusal(
        'project_identity_changed',
        'An admin must update permissions for this GitLab source.'
      )
    project = String(csv.projectId)
    projectPath = csv.projectPath
    tokens.add(gitLabCsvGroupToken(source.id))
  } else {
    // Read alongside the membership checks, which still fail first.
    const currentRead = readProject()
    currentRead.catch(() => {})
    await groupChecked
    const directory = await openGitLabDirectory(token, config, context, signal)
    for (const group of await directory.listGroups()) {
      signal.throwIfAborted()
      const membership = await directory.listGroupMembers(group)
      if (!membership.complete)
        throw new NativeRefusal(
          'membership_incomplete',
          'GitLab permissions could not be verified.'
        )
      if (membership.memberTokens.includes(own)) {
        const grant = groupToken({
          providerId: directory.providerId,
          tenantId: directory.tenantId,
          groupId: group.id,
        })
        if (grant) tokens.add(grant)
      }
    }
    const current = object(await currentRead)
    project = string(current.id)
    projectPath = string(current.path_with_namespace)
  }
  if (
    groupProject &&
    (project !== String(groupProject.identity.projectId) ||
      projectPath !== groupProject.identity.projectPath)
  )
    throw new NativeRefusal(
      'project_identity_changed',
      'An admin must refresh permissions for this GitLab project.'
    )
  if (!project || !projectPath)
    throw new NativeRefusal(
      'project_identity_missing',
      'GitLab project identity could not be verified.'
    )
  signal.throwIfAborted()
  const kinds = gitLabSourceKinds(config)
  const ref = string(config.ref)
  /** The repository paths the source's code scope covers: its path prefix and file types. */
  const permittedPath = (path: string) => {
    if (
      path.startsWith('/') ||
      path.includes('\\') ||
      path.split('/').some((part) => !part || part === '..' || part === '.')
    )
      return false
    const prefix = stripSurroundingSlashes(string(config.pathPrefix))
    if (prefix && !path.startsWith(`${prefix}/`)) return false
    const extensions = string(config.fileExtensions)
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
    return (
      !extensions.length ||
      extensions.some((extension) =>
        path.toLowerCase().endsWith(extension.startsWith('.') ? extension : `.${extension}`)
      )
    )
  }
  /** What of the repository a read may show: none unless the source serves code. */
  const codeScope: GitLabCodeScope | null = kinds.includes('code')
    ? { allows: permittedPath, ...(ref ? { ref } : {}) }
    : null
  /** Commits a ref-scoped search returned, or a merge-base check placed, in the source's ref. */
  const onRef = new Set<string>()
  /** Whether an ID or path names this project; GitLab routes project paths in any case. */
  const namesProject = (named: string) =>
    named === project || named.toLowerCase() === projectPath.toLowerCase()
  const permittedReference = (reference: Reference) => {
    if (!namesProject(reference.container ?? '')) return false
    if (reference.kind === 'commits') return isCommitSha(reference.id)
    if (reference.kind !== 'code') return true
    if (!permittedPath(reference.id)) return false
    return !ref || reference.revision === ref
  }
  const verify = async (
    reference: Reference,
    evidence?: Record<string, unknown>
  ): Promise<boolean> => {
    signal.throwIfAborted()
    const kind = kinds.find((candidate) => candidate === reference.kind)
    if (!kind || !permittedReference(reference)) return false
    let metadata: Record<string, unknown> = {}
    if (reference.kind === 'issues' || reference.kind === 'merge_requests') {
      if (!/^[1-9]\d*$/.test(reference.id)) return false
      // Memoized: the read that follows a check returns this same response, never a newer one.
      const row =
        evidence ??
        object(
          await client.json(`${gitLabProjectPath(project)}/${reference.kind}/${reference.id}`, {
            memo: true,
          })
        )
      if (!evidence && (string(row.project_id) !== project || string(row.iid) !== reference.id))
        return false
      metadata = evidence ?? {
        confidential: row.confidential,
        authorId: object(row.author).id,
        assigneeIds: array(row.assignees).map((person) => person.id),
      }
      if (reference.kind === 'issues' && !servesIssue(config, row)) return false
    }
    const sha = reference.id.toLowerCase()
    if (reference.kind === 'commits' && ref && evidence?.ref !== ref && !onRef.has(sha)) {
      // A source limited to one ref (branch, tag or commit) serves only the commits in its history:
      // a commit's merge base with that ref is the commit itself. Commits a ref-scoped search
      // returned are on the ref already.
      const base = await client
        .json(`${gitLabProjectPath(project)}/repository/merge_base`, {
          query: { 'refs[]': [reference.id, ref] },
          memo: true,
        })
        .catch((error: unknown) => {
          // GitLab answers an unknown commit or unrelated histories with 400 or 404.
          if (error instanceof NativeSearchError && [400, 404].includes(error.httpStatus ?? 0))
            return undefined
          throw error
        })
      const full = string(object(base).id).toLowerCase()
      if (!full.startsWith(sha)) return false
      onRef.add(sha).add(full)
    }
    const externalId = `${GITLAB_DOCUMENT_PREFIXES[kind]}:${reference.id}`
    const acl = await getGitLabDocumentAcls(
      token,
      config,
      [{ externalId, title: '', content: '', contentHash: '', mimeType: 'text/plain', metadata }],
      context
    )
    signal.throwIfAborted()
    return (acl[externalId] ?? []).some((grant) => tokens.has(grant))
  }
  return {
    verify,
    /** The viewer's own contributions to the project; each entry is verified like a search result. */
    async activity(request: NativeActivityInput): Promise<NativeActivityPage> {
      const person = await viewerGitLabPerson(client, own)
      const projectUrl = `https://${normalizeGitLabHost(string(config.host))}/${projectPath.split('/').map(segment).join('/')}`
      return gitLabActivity(client, request, {
        path: `/api/v4/users/${person.id}/events`,
        kinds: new Set(kinds),
        projectUrl: async (id) => (id === project ? projectUrl : undefined),
      })
    },
    async search(search: NativeSearchInput): Promise<NativePage> {
      const named = search.native?.project
      if (named !== undefined) {
        if (!namesProject(namedProjectPath(named, normalizeGitLabHost(config.host))))
          return projectNotSearched()
        if (named !== project && named !== projectPath)
          recordSearchProviderSignal('gitlab.project_normalized')
      }
      const selected = defaultKinds(kinds, search)
      const undatedNote = undatedKindsNote(kinds, search)
      if (!selected.length) return noKindsSearched(search, undatedNote)
      const person = await gitLabPerson(client, own, search.involving)
      const request = (kind: GitLabSearchKind) =>
        searchGitLab(
          client,
          {
            ...search,
            native: {
              provider: 'gitlab',
              query: search.query,
              ...search.native,
              project,
              kind,
            },
          },
          { ref: string(config.ref) || undefined, person }
        )
      const page =
        selected.length === 1
          ? await request(selected[0]!)
          : await collectNativePages(
              selected.map(request),
              'Searched administrator-configured GitLab sources with source ACLs.'
            )
      return withNote(page, undatedNote)
    },
    async read(reference: Reference) {
      if (!(await verify(reference)))
        throw new NativeRefusal(
          'document_not_permitted',
          'This document is no longer available to your account.'
        )
      const document = await readGitLab(
        client,
        reference.id,
        project,
        reference.kind,
        ref || reference.revision,
        codeScope
      )
      if (!(await verify(document, document.accessMetadata)))
        throw new NativeRefusal(
          'document_not_permitted',
          'This document is no longer available to your account.'
        )
      return document
    },
  }
}

/** A refused token fails the whole group search. */
const isReconnect = (error: unknown) =>
  error instanceof NativeSearchError && error.status === 'reconnect'

/** A rate limit or deadline stops the page's searches; the collection is retried on the next page. */
const isTransientGroupError = (error: unknown) =>
  error instanceof NativeSearchError && ['rate_limited', 'timeout'].includes(error.status)

/** This module's own refusal of a project, such as one that moved, not a failed GitLab request. */
const isLocalRefusal = (error: unknown) =>
  error instanceof NativeSearchError &&
  error.status === 'unavailable' &&
  error.httpStatus === undefined &&
  error.diagnosticCode === 'provider_validation'

const failureMessage = (error: unknown) =>
  error instanceof NativeSearchError
    ? error.message
    : 'One GitLab collection could not be searched.'

/**
 * Collections searched again for any of the query's words. Code is left out: GitLab's two code
 * search backends write OR differently, and a question's words match code at random.
 */
const ANY_TERM_KINDS: readonly GitLabSearchKind[] = ['issues', 'merge_requests', 'wiki']

/** Projects one search opens to check its any-word matches, each a request to GitLab. */
const ANY_TERM_MAX_PROJECTS = 5

/**
 * Projects one page opens to confirm results that carry no current path, shared by its
 * collections and its any-word pass. Each is one GitLab request after a shared identity read,
 * leaving most of the request budget to the page's searches, group checks and person lookup, and
 * to later reads.
 */
const MAX_PROJECT_CHECKS = 5

/** A granted row a collection's search confirmed beyond its share, and where its page resumes after it. */
interface SurplusRow {
  document: NativeDocument
  resume?: number
}

/**
 * What a page leaves out: groups that could not be searched, and results that went unchecked.
 * It also counts the projects the page opened toward {@link MAX_PROJECT_CHECKS}.
 */
interface PageGaps {
  groups: Set<string>
  unchecked: boolean
  opened: Set<string>
}

/** Part of the any-word budget its searches may use, leaving the rest to check what they found. */
const ANY_TERM_SEARCH_MS = 1500

/**
 * Time an any-word search needs before the caller's deadline: its own budget, then a margin to
 * return the page, so it never costs the account the answer it already has.
 */
const ANY_TERM_RESERVE_MS = ANY_TERM_BUDGET_MS + 1000

/**
 * How many times its share of the page a combined search asks GitLab for in each collection's one
 * request: most instance-wide results lie in projects the viewer cannot see (a viewer of the
 * fewest groups combined may see about a tenth of them), and the extra rows refill the page
 * without another request.
 */
const COMBINED_OVERFETCH = 10
/**
 * The most rows one combined request asks for. Issue and merge request rows carry their whole
 * description, so a larger page risks the response size limit, which would drop the collection.
 */
const COMBINED_MAX_FETCH = 40
/**
 * The least share of the projects an organization imported from a GitLab host that a viewer must
 * be granted across group sources before they are searched as one. A combined page keeps only the
 * viewer's rows of {@link COMBINED_OVERFETCH} times its share, so below this share it is expected
 * to come back short of even one page, assuming matching rows spread across projects as the
 * projects do. Searching each group alone answers that viewer better.
 */
const MIN_COMBINED_GRANTED_SHARE = 1 / COMBINED_OVERFETCH

const groupCursorSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    pageSize: z.number().int().min(1).max(100),
    kinds: z.array(z.string().max(20)).min(1).max(4),
    nextKind: z.number().int().min(0).max(3),
    capped: z.boolean(),
    /** A collection failed and was left out, so every later page is partial too. */
    skipped: z.boolean().optional(),
    /**
     * Each collection's share of the page, fixed for the search so its page numbers stay aligned;
     * absent on cursors issued when every collection read a full page.
     */
    collectionPageSize: z.number().int().min(1).max(100).optional(),
    /**
     * The rows each collection's GitLab page holds, when a combined search asks for more than its
     * share; its page numbers count pages of this size. Absent, they count shares.
     */
    fetchSize: z.number().int().min(2).max(COMBINED_MAX_FETCH).optional(),
    positions: z
      .array(
        z
          .object({
            mode: z.enum(['group', 'project']),
            projectIndex: z.number().int().min(0).max(GITLAB_GROUP_MAX_PROJECTS),
            /** The collection's own cursor; absent on its first page. */
            cursor: z.string().max(512).optional(),
            /** A page number, as cursors issued before collection cursors carried it. */
            page: z.number().int().min(1).max(10_000).optional(),
            /** Rows of the GitLab page at `cursor` an earlier page already read past. */
            skip: z.number().int().min(1).max(99).optional(),
          })
          .strict()
          .transform(({ page, ...position }) => ({
            ...position,
            cursor: position.cursor ?? (page && page > 1 ? String(page) : undefined),
          }))
          .nullable()
      )
      .min(1)
      .max(4),
  })
  .strict()

/** A group source searched in a session, with what its permission import holds. */
interface GroupMember extends Pick<GitLabGroupScope, 'host' | 'group' | 'projects'> {
  source: AdminSource
  revision: number
  csv: boolean
  /** Whether GitLab still has the group under its imported ID and path, asked once per session. */
  matches?: Promise<boolean>
}

/** The `g1.` cursor's integer revision for groups searched together: changes when any imports. */
function combinedRevision(members: readonly GroupMember[]): number {
  const imports = members
    .map((member) => `${member.source.id}:${member.revision}`)
    .sort(compareStrings)
  return Number.parseInt(sha256Hex(imports.join(',')).slice(0, 12), 16)
}

/**
 * Single-group sources whose group GitLab reported under another ID or path in the last ten
 * minutes, by source, import revision and imported group. Their searches refuse without asking
 * GitLab again, and an import that records the group as it now is searches at once.
 */
const MOVED_GROUPS = new LRUCache<string, true>({ max: 10_000, ttl: 10 * 60 * 1000 })

/**
 * Collections whose group search a GitLab backend refused in the last hour, keyed
 * `${backend}:${kind}`. Group search of wikis, commits and code needs advanced search, so without
 * it every search would spend a refused request against the token's search rate limit before
 * searching the collection project by project; a confirmed collection starts there instead. A
 * refusal is confirmed by a second, different query: the first records that query's hash, so one
 * query GitLab rejects for itself is never taken for the backend's. Once an instance turns
 * advanced search on, its group searches of these collections resume within the hour, as with the
 * fork option in `gitlab.ts`.
 */
const REFUSED_GROUP_SEARCH = new LRUCache<string, { query: string } | true>({
  max: 1000,
  ttl: 60 * 60 * 1000,
})

/** Words and basic punctuation only: no quotes, wildcards, grouping or other syntax characters. */
const PLAIN_QUERY = /^[\p{L}\p{M}\p{N}\s'’_.,?!-]*$/u
/** GitLab's word operators (`AND`, `OR`, `NOT`) and a term excluded with a leading `-`. */
const QUERY_OPERATOR = /(?:^|\s)(?:AND|OR|NOT)(?:\s|$)|(?:^|\s)-\S/u

/**
 * A non-empty native query with no search syntax. GitLab may refuse a query with operators or
 * syntax characters for its own syntax, so only a plain query's refusal counts toward
 * `REFUSED_GROUP_SEARCH`.
 */
const isPlainQuery = (query: string) =>
  query.trim() !== '' && PLAIN_QUERY.test(query) && !QUERY_OPERATOR.test(query)

/** Collections whose group search only advanced search answers; any other refusal is the query's. */
const ADVANCED_GROUP_SEARCH_KINDS: ReadonlySet<GitLabSearchKind> = new Set([
  'code',
  'wiki',
  'commits',
])

/** A project of a group source's imported catalog, with the source it belongs to. */
type GroupProject = GitLabGroupScope['projects'][number] & { member: GroupMember }

/**
 * Search group candidates; every continuation and document read rechecks current project grants.
 * Group sources searched together answer one instance-wide search per collection, and each
 * result is kept only through the source whose catalog holds its project and whose grants allow
 * it. One of them whose permissions or group no longer match is left out, and its pages say so.
 */
async function createGroupSession(input: GitLabSessionInput, own: string) {
  const { source } = input
  const combined = Boolean(input.combined)
  /** Stops a single group's other GitLab requests once its check fails, as they run alongside it. */
  const groupRefused = new AbortController()
  const client = combined
    ? input.client
    : withRequestSignal(input.client, AbortSignal.any([input.signal, groupRefused.signal]))
  const memberSources = [source, ...(input.combined?.sources ?? [])]
  const stored = await readConnectorPermissionMetadata(memberSources.map(({ id }) => id))
  /** Groups left out of every page of this session, each by its source's ID. */
  const unavailable = new Set(input.combined?.dropped)
  const members = memberSources.flatMap((member): GroupMember[] => {
    const row = combined ? stored.find(({ connectorId }) => connectorId === member.id) : stored[0]
    try {
      const metadata = row && readGitLabPermissionMetadata(row.metadata)
      if (
        metadata &&
        'group' in metadata &&
        gitLabGroupMatchesConfig(metadata, member.config) &&
        (!combined || metadata.mode === 'csv')
      ) {
        const { host, group, projects, mode } = metadata
        return [
          { source: member, revision: row.revision, csv: mode === 'csv', host, group, projects },
        ]
      }
    } catch (error) {
      if (!combined) throw error
    }
    if (combined) {
      logger.warn('GitLab group source left out of a combined search until an admin updates it', {
        connectorId: member.id,
      })
      unavailable.add(member.id)
    }
    return []
  })
  const [first] = members
  if (!first)
    throw new NativeRefusal(
      'group_not_imported',
      'An admin must update this GitLab group connection.'
    )
  const { csv, host } = first
  const catalog: GroupProject[] = members.flatMap((member) =>
    member.projects.map((project) => ({ ...project, member }))
  )
  const revision = combined ? combinedRevision(members) : first.revision
  const projectsById = groupBy(catalog, (project) => String(project.id))
  const projectsByPath = groupBy(catalog, (project) => project.path)
  /** The catalog's paths by their lowercase form, since GitLab routes project paths in any case. */
  const pathsByLowercase = groupBy([...projectsByPath.keys()], (path) => path.toLowerCase())
  /**
   * The candidates the viewer is granted, each through its own source. A project several sources'
   * catalogs hold is kept under every one that grants it, in member order.
   */
  const permittedProjects = async (candidates: GroupProject[]) => {
    if (!csv) return candidates
    const granted = new Set<GroupProject>()
    await Promise.all(
      members.map(async (member) => {
        const owned = candidates.filter((project) => project.member === member)
        if (!owned.length) return
        const grants = await readConnectorPermissionGrants(
          member.source.id,
          member.revision,
          owned.map((project) => `project:${project.id}`),
          own
        )
        for (const project of owned) if (grants.has(`project:${project.id}`)) granted.add(project)
      })
    )
    return candidates.filter((project) => granted.has(project))
  }
  let grantedCatalog: Promise<Map<string, GroupProject[]>> | undefined
  /** Each granted project's sources in member order, by project ID in catalog order. */
  const ownersById = () =>
    (grantedCatalog ??= permittedProjects(catalog).then((granted) =>
      groupBy(granted, (project) => String(project.id))
    ))
  /** Each granted project once, under its first granting source, in catalog order. */
  const fallbackProjects = async () =>
    [...(await ownersById()).values()].flatMap((owners) => owners.slice(0, 1))
  const grantedOwners = async (project: GroupProject) =>
    (await ownersById()).get(String(project.id)) ?? []
  /**
   * Whether the member's group still has its imported ID and path. Among groups searched together,
   * one GitLab no longer finds counts as moved, and a moved one is left out.
   */
  const groupMatches = (member: GroupMember) =>
    (member.matches ??= (async () => {
      const group = object(
        await client
          .json(`/api/v4/groups/${member.group.id}`, {
            query: { with_projects: 'false' },
            ...(combined ? {} : { memo: true }),
          })
          .catch((error: unknown) => {
            if (combined && error instanceof NativeSearchError && error.httpStatus === 404)
              return {}
            // Any other failure is asked again on a later page.
            if (combined) member.matches = undefined
            throw error
          })
      )
      const matches =
        string(group.id) === String(member.group.id) &&
        string(group.full_path) === member.group.path
      if (!matches && combined)
        logger.warn('GitLab group moved since its import; left out of a combined search', {
          connectorId: member.source.id,
        })
      return matches
    })())
  const groupMoved = () =>
    new NativeRefusal('group_moved', 'An admin must refresh the GitLab group connection.')
  const checkGroup = async (member: GroupMember) => {
    if (!(await groupMatches(member))) throw groupMoved()
  }
  const movedKey = `${source.id}:${first.revision}:${first.group.id}:${first.group.path}`
  let singleGroupChecked: Promise<void> | undefined
  /**
   * A single group is checked before its activity is listed or a project it holds opens, and
   * alongside its searches. A failed check stops the session's other GitLab requests, and a moved
   * group is remembered so the source's next searches refuse without asking GitLab. Combined
   * groups are checked lazily, when their projects are returned or opened.
   */
  const checkSingleGroup = () => {
    if (combined) return Promise.resolve()
    singleGroupChecked ??= (async () => {
      try {
        if (MOVED_GROUPS.has(movedKey)) throw groupMoved()
        if (!(await groupMatches(first))) {
          MOVED_GROUPS.set(movedKey, true)
          throw groupMoved()
        }
      } catch (error) {
        groupRefused.abort()
        throw error
      }
    })()
    return singleGroupChecked
  }
  /**
   * Runs a single group's search alongside its check. The check is still answered first: its
   * refusal or error replaces whatever the search returned or threw, and a group already known to
   * have moved or failed its check is not searched.
   */
  const alongsideGroupCheck = async <T>(run: () => Promise<T>): Promise<T> => {
    if (combined) return run()
    const checked = checkSingleGroup()
    if (groupRefused.signal.aborted) await checked
    checked.catch(() => {})
    const outcome = run().then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    )
    // Waits for the search too, so nothing it started outlives a refusal.
    const [check, settled] = await Promise.all([
      checked.then(
        () => undefined,
        (error: unknown) => ({ error })
      ),
      outcome,
    ])
    if (check) throw check.error
    if ('error' in settled) throw settled.error
    return settled.value
  }
  const sessions = new Map<string, ReturnType<typeof createProjectSession>>()
  const sessionKey = (project: GroupProject) => `${project.member.source.id}:${project.id}`
  /** A combined account's project session, whose documents name the source they came through. */
  const owned = (
    opened: Awaited<ReturnType<typeof createProjectSession>>,
    member: GroupMember
  ): Awaited<ReturnType<typeof createProjectSession>> => {
    const accountId = `${PREFIX}${member.source.id}`
    return {
      ...opened,
      async search(search) {
        const page = await opened.search(search)
        return {
          ...page,
          documents: page.documents.map((document) => ({ ...document, accountId })),
        }
      },
      async read(reference) {
        return { ...(await opened.read(reference)), accountId }
      },
    }
  }
  const session = (project: GroupProject) => {
    const { member } = project
    if (!gitLabProjectInGroup(project.path, member.group))
      throw new NativeRefusal(
        'project_outside_group',
        'This project is outside the configured GitLab group.'
      )
    let result = sessions.get(sessionKey(project))
    if (!result) {
      result = createProjectSession(
        {
          ...input,
          client,
          source: {
            ...member.source,
            config: {
              ...member.source.config,
              scope: undefined,
              group: undefined,
              project: String(project.id),
            },
          },
        },
        own,
        {
          csv,
          identity: {
            connectorId: member.source.id,
            host,
            projectId: project.id,
            projectPath: project.path,
          },
          checkGroup: () => (combined ? checkGroup(member) : checkSingleGroup()),
        }
      ).then((opened) => (combined ? owned(opened, member) : opened))
      const key = sessionKey(project)
      const opening = result
      sessions.set(key, opening)
      // A combined account opens a project again after a failure GitLab may not repeat.
      if (combined)
        opening.catch((error: unknown) => {
          if (
            sessions.get(key) === opening &&
            !isLocalRefusal(error) &&
            !(error instanceof NativeSearchError && error.httpStatus === 404)
          )
            sessions.delete(key)
        })
    }
    return result
  }
  /**
   * The session of the first of a project's granting sources it still opens under: one whose
   * group moved, or that no longer holds the project, gives way to the next.
   */
  const openOwned = async (owners: readonly GroupProject[]) => {
    let refusal: unknown
    for (const project of owners) {
      try {
        return await session(project)
      } catch (error) {
        if (!isLocalRefusal(error)) throw error
        refusal = error
      }
    }
    throw refusal
  }
  /**
   * GitLab picks a group's code search backend by instance and top-level group, so every group
   * under one top-level group shares what it refuses. The owner keeps a private host name one
   * tenant uses from answering for another's.
   */
  const topLevelGroup = first.group.path.split('/')[0]?.toLowerCase()
  const tenant = input.owner.organizationId ?? input.owner.workspaceId
  const searchScope = combined
    ? { instance: true as const, backend: `${input.combined?.accountId}/instance` }
    : {
        groupId: first.group.id,
        backend:
          topLevelGroup && tenant
            ? `${tenant}/${host.toLowerCase()}/${topLevelGroup}`
            : `${source.id}/${first.group.id}`,
      }
  /**
   * The project's current path an issue or merge request's URL carries, if it carries one: a
   * project moved out of its group stays in the catalog until the next import. Other results are
   * checked by opening their project.
   */
  const urlProjectPath = (document: NativeDocument) => {
    if (document.kind !== 'issues' && document.kind !== 'merge_requests') return undefined
    const prefix = `https://${host}/`
    const url = document.url ?? ''
    const end = url.indexOf('/-/')
    if (!url.toLowerCase().startsWith(prefix.toLowerCase()) || end <= prefix.length)
      return undefined
    return url.slice(prefix.length, end)
  }
  /**
   * False for an issue the reader can never see here, known from the result alone: CSV grants
   * exclude every issue not marked public, and the source's own filters exclude others. Dropping
   * them here keeps one from changing a page's messages or whether partial matches are searched.
   * Whether a cursor follows still depends on the rows GitLab returned, hidden ones included.
   */
  const maySee = ({ kind, accessMetadata }: NativeDocument) =>
    kind !== 'issues' ||
    !accessMetadata ||
    (accessMetadata.confidential === false && servesIssue(source.config, accessMetadata))
  /**
   * One group search of one collection, keeping only projects the viewer is granted. The rows it
   * returns and keeps are counted under the search's own pass: the query as written, or any word.
   * With a `window`, it reads GitLab's rows from `skip` on and keeps the first `keep` the viewer
   * may see, in GitLab's order; `resume` is where the rest of GitLab's page begins, if any remains.
   * `surplus` holds the granted rows after those, in GitLab's order, that the kept rows' own checks
   * already confirmed, each with where GitLab's page resumes once it is shown. It stops at the
   * first granted row those checks did not cover, so a later page reads that row again.
   */
  const searchCollection = async (
    client: NativeClient,
    query: NativeSearchInput,
    kind: GitLabSearchKind,
    gaps: PageGaps,
    pass: 'all_terms' | 'any_term',
    person?: GitLabPerson,
    window?: { keep: number; skip: number }
  ): Promise<NativePage & { resume?: number; surplus?: SurplusRow[] }> => {
    const result = await searchGitLab(client, query, { ...searchScope, person })
    const rows = result.documents
    recordSearchProviderSignal(
      pass === 'any_term' ? 'gitlab.any_term_rows_returned' : 'gitlab.rows_returned',
      rows.length
    )
    const byId = new Set(rows.map((document) => document.container))
    const candidates = [...byId].flatMap((id) => (id && projectsById.get(id)) || [])
    let permitted = await permittedProjects(candidates)
    const grantedById = groupBy(permitted, (project) => String(project.id))
    /** Whether the viewer may see the row through a granted project, before any GitLab check. */
    const grantedRow = (document: NativeDocument) => {
      if (!maySee(document)) return false
      const path = urlProjectPath(document)
      return Boolean(
        grantedById
          .get(document.container ?? '')
          ?.some(
            (project) => path === undefined || gitLabProjectInGroup(path, project.member.group)
          )
      )
    }
    let resume: number | undefined
    if (window) {
      const kept: NativeDocument[] = []
      for (const [index, document] of rows.entries()) {
        if (index < window.skip || !grantedRow(document)) continue
        kept.push(document)
        if (kept.length === window.keep) {
          if (index + 1 < rows.length) resume = index + 1
          break
        }
      }
      result.documents = kept
      const containers = new Set(kept.map((document) => document.container))
      // Only the kept rows' groups are checked and their projects opened.
      permitted = permitted.filter((project) => containers.has(String(project.id)))
    }
    const owners = [...new Set(permitted.map((project) => project.member))]
    const matches = await Promise.all(
      owners.map((member) =>
        groupMatches(member).catch((error: unknown) => {
          if (!combined || isReconnect(error)) throw error
          logger.warn('GitLab group could not be checked; left out of these results', {
            connectorId: member.source.id,
            error: describeError(error),
          })
          return false
        })
      )
    )
    const matching = new Set(owners.filter((_, index) => matches[index]))
    for (const [index, member] of owners.entries())
      if (!matches[index]) gaps.groups.add(member.source.id)
    /** Each project's granting sources whose group still matches, in member order. */
    const allowed = groupBy(
      permitted.filter((project) => matching.has(project.member)),
      (project) => String(project.id)
    )
    /** The source each kept result is placed under: the first that still holds its project. */
    const placed = new Map<NativeDocument, GroupProject>()
    for (const document of result.documents) {
      const path = combined ? urlProjectPath(document) : undefined
      const owner = allowed
        .get(document.container ?? '')
        ?.find((project) => path === undefined || gitLabProjectInGroup(path, project.member.group))
      if (owner) placed.set(document, owner)
    }
    /** Projects opened to confirm results without a current path, under the source that opened each. */
    const opened = new Map<string, GroupProject>()
    if (combined) {
      /**
       * Results without a current path are kept only from projects that still open where they
       * were imported, under the first granting source that opens them. One moved away or deleted
       * is dropped silently; one that could not be checked is dropped and noted, and opened again
       * by a later page or read. A rate limit, deadline or refused token fails the collection, as
       * its search would.
       */
      const pathless = result.documents.filter(
        (document) => placed.has(document) && urlProjectPath(document) === undefined
      )
      const ids = [...new Set(pathless.map((document) => document.container ?? ''))].filter(
        (id) => {
          if (gaps.opened.has(id)) return true
          if (gaps.opened.size >= MAX_PROJECT_CHECKS) {
            gaps.unchecked = true
            return false
          }
          gaps.opened.add(id)
          return true
        }
      )
      await Promise.all(
        ids.map(async (id) => {
          for (const project of allowed.get(id) ?? []) {
            try {
              await session(project)
              opened.set(id, project)
              return
            } catch (error) {
              input.signal.throwIfAborted()
              if (isLocalRefusal(error)) continue
              if (error instanceof NativeSearchError && error.httpStatus === 404) return
              if (
                isTransientGroupError(error) ||
                (error instanceof NativeSearchError &&
                  error.status === 'reconnect' &&
                  error.httpStatus !== 403)
              )
                throw error
              gaps.unchecked = true
              return
            }
          }
        })
      )
      for (const document of pathless) {
        const project = opened.get(document.container ?? '')
        if (project) placed.set(document, project)
        else placed.delete(document)
      }
    }
    result.documents = result.documents.filter((document) => placed.has(document))
    recordSearchProviderSignal(
      pass === 'any_term' ? 'gitlab.any_term_rows_granted' : 'gitlab.rows_granted',
      result.documents.length
    )
    const confirmed: Array<{ document: NativeDocument; index: number }> = []
    /** The first granted row the kept rows' checks did not cover. */
    let unconfirmed: number | undefined
    if (resume !== undefined) {
      const checked = new Set(owners)
      for (const [index, document] of rows.entries()) {
        if (index < resume || !grantedRow(document)) continue
        const id = document.container ?? ''
        const path = urlProjectPath(document)
        const granting = grantedById.get(id) ?? []
        // Only the kept rows' checks are reused: a project they opened, or groups they asked about.
        // A group that didn't match may only have failed to answer, so its row waits for the next page.
        const project =
          path === undefined
            ? opened.get(id)
            : granting.every((granted) => checked.has(granted.member))
              ? granting.find(
                  (granted) =>
                    matching.has(granted.member) && gitLabProjectInGroup(path, granted.member.group)
                )
              : undefined
        if (!project) {
          unconfirmed = index
          break
        }
        placed.set(document, project)
        confirmed.push({ document, index })
      }
    }
    // Rows the viewer may not see are passed over, as between kept rows.
    const surplus = confirmed.map(({ document }, at): SurplusRow => ({
      document,
      resume: confirmed[at + 1]?.index ?? unconfirmed,
    }))
    for (const document of [...result.documents, ...surplus.map(({ document }) => document)]) {
      const project = placed.get(document)
      if (!project) continue
      if (!document.url)
        document.url = gitLabDocumentUrl(
          `https://${host}/${project.path.split('/').map(segment).join('/')}`,
          kind,
          document.id,
          document.revision
        )
      if (combined) document.accountId = `${PREFIX}${project.member.source.id}`
    }
    return resume === undefined ? result : { ...result, resume, surplus }
  }
  /**
   * The documents the reader may open, checked as results are, each project opened once. A project
   * that is no longer the one granted is left out silently; any other failure hides documents the
   * reader may well see, so it is reported through `onFailure`.
   */
  const readableDocuments = async (
    documents: NativeDocument[],
    signal: AbortSignal,
    onFailure: () => void
  ) => {
    const visible = documents.filter(maySee)
    const ids = [...new Set(visible.map(({ container }) => container ?? ''))]
    const readable = new Set<NativeDocument>()
    const check = async (id: string) => {
      const owners = projectsById.get(id) ?? []
      const granted = owners.length > 1 ? await permittedProjects(owners) : owners
      if (!granted.length) return
      const { verify } = await openOwned(granted)
      for (const document of visible)
        if (document.container === id && (await verify(document, document.accessMetadata)))
          readable.add(document)
    }
    await Promise.all(
      ids.slice(0, ANY_TERM_MAX_PROJECTS).map((id) =>
        waitWithAbort(check(id), signal).catch((error: unknown) => {
          input.signal.throwIfAborted()
          if (isLocalRefusal(error)) return
          onFailure()
          logger.warn('GitLab project could not be opened to check partial matches', {
            error: describeError(error),
          })
        })
      )
    )
    if (!readable.size && ids.length > ANY_TERM_MAX_PROJECTS) onFailure()
    return visible.filter((document) => readable.has(document))
  }
  /**
   * A search that found nothing the reader can see, followed by documents holding some of the
   * query's words. Only advanced search reads `|` as OR, and only it answers a group wiki search
   * (others refuse it with a 400), so `answered` holding the wiki is the proof it runs here.
   */
  const withAnyTermMatches = async (
    page: NativePage,
    search: NativeSearchInput,
    answered: ReadonlySet<GitLabSearchKind>,
    gaps: PageGaps
  ): Promise<NativePage> => {
    const query = gitLabAnyTermQuery(search.query)
    if (
      !query ||
      !answered.has('wiki') ||
      page.documents.length ||
      !allowsPartialMatches(page, search)
    )
      return page
    if (input.emptyRetryUntil === undefined) {
      recordSearchProviderSignal('gitlab.any_term_not_allowed')
      return page
    }
    if (input.emptyRetryUntil - Date.now() < ANY_TERM_RESERVE_MS) {
      recordSearchProviderSignal('gitlab.any_term_skipped_no_time')
      return page
    }
    const relevant = holdsHalfTheTerms(search.query)
    let incomplete = false
    const found = await addPartialMatches(
      page,
      async (request) => {
        recordSearchProviderSignal('gitlab.any_term_ran')
        const budget = request.signal ?? input.signal
        const signal = AbortSignal.any([budget, AbortSignal.timeout(ANY_TERM_SEARCH_MS)])
        const scoped = withRequestSignal(client, signal)
        const termGaps: PageGaps = { groups: new Set(), unchecked: false, opened: gaps.opened }
        const { documents, partial } = await collectNativePages(
          ANY_TERM_KINDS.filter((kind) => answered.has(kind)).map((kind) =>
            waitWithAbort(
              searchCollection(
                scoped,
                { ...request, native: { provider: 'gitlab', query, kind } },
                kind,
                termGaps,
                'any_term'
              ),
              signal
            )
          ),
          ''
        )
        incomplete = Boolean(partial) || termGaps.groups.size > 0 || termGaps.unchecked
        const ranked = rankPartialMatches(
          documents.filter((document) => relevant(`${document.title}\n${document.content}`)),
          [],
          significantTerms(search.query)
        )
        /** Checked before any is chosen: one dropped later would still have changed the message. */
        return {
          documents: await readableDocuments(ranked, budget, () => {
            incomplete = true
          }),
        }
      },
      search,
      input.signal
    )
    recordSearchProviderSignal('gitlab.any_term_matches', found.documents.length)
    return incomplete
      ? {
          ...found,
          partial: true,
          message: joinMessages([
            found.message,
            'Some GitLab collections could not be searched for results containing only some of the search terms.',
          ]),
        }
      : found
  }
  const searchGroup = async (
    search: NativeSearchInput,
    kinds: GitLabSearchKind[],
    raw?: string
  ): Promise<NativePage> => {
    if (combined) recordSearchProviderSignal('gitlab.combined_members', members.length)
    const person = await gitLabPerson(client, own, search.involving)
    const gaps: PageGaps = { groups: new Set(unavailable), unchecked: false, opened: new Set() }
    /**
     * Group search takes no branch, so a source limited to one searches its projects instead, as
     * dated searches do; across the instance, issues and merge requests are listed by date.
     */
    const fallback = (kind: string) =>
      Boolean(
        (['code', 'wiki', 'commits'].includes(kind) && string(source.config.ref)) ||
        ((hasDateBounds(search.filters) || dateSortDirection(search.filters)) &&
          !(combined && (kind === 'issues' || kind === 'merge_requests')))
      )
    const refusedKey = (kind: GitLabSearchKind) => `${searchScope.backend}:${kind}`
    let cursor: z.output<typeof groupCursorSchema>
    if (raw) {
      try {
        if (raw.length > 4000) throw new Error('Oversized cursor')
        cursor = groupCursorSchema.parse(
          JSON.parse(Buffer.from(raw.slice(3), 'base64url').toString('utf8'))
        )
      } catch {
        throw new NativeRefusal('invalid_cursor', 'Invalid GitLab group page.')
      }
      const cursorShare = cursor.collectionPageSize ?? cursor.pageSize
      const cursorFetch = cursor.fetchSize
      if (
        cursor.revision !== revision ||
        cursor.pageSize !== search.limit ||
        cursorShare > cursor.pageSize ||
        (cursorFetch !== undefined && (!combined || person || cursorFetch <= cursorShare)) ||
        cursor.positions.some(
          (position) =>
            position?.skip !== undefined &&
            (position.mode !== 'group' || position.skip >= (cursorFetch ?? 0))
        ) ||
        cursor.kinds.join(',') !== kinds.join(',') ||
        cursor.positions.length !== kinds.length ||
        cursor.nextKind >= kinds.length ||
        cursor.positions.some(
          (position, index) => position?.mode === 'group' && fallback(kinds[index] ?? '')
        )
      )
        throw new NativeRefusal(
          'cursor_stale',
          'GitLab permissions or search options changed. Restart the search.'
        )
    } else {
      const collectionPageSize = Math.max(1, Math.floor(search.limit / kinds.length))
      const fetchSize = Math.min(COMBINED_MAX_FETCH, collectionPageSize * COMBINED_OVERFETCH)
      cursor = {
        revision,
        pageSize: search.limit,
        collectionPageSize,
        // A person search merges several listings, whose cursor cannot stop partway through a page.
        ...(combined && !person && fetchSize > collectionPageSize ? { fetchSize } : {}),
        kinds,
        nextKind: 0,
        capped: false,
        positions: kinds.map((kind) => ({
          mode:
            fallback(kind) || (!person && REFUSED_GROUP_SEARCH.get(refusedKey(kind)) === true)
              ? 'project'
              : 'group',
          projectIndex: 0,
          cursor: undefined,
        })),
      }
    }
    const failures: string[] = []
    let partial = false
    let attempts = 0
    let searched = false
    /** Collections a group search answered, rather than refused or failed. */
    const answered = new Set<GitLabSearchKind>()
    /** Collections whose group search GitLab refused on this page. */
    const refused = new Set<GitLabSearchKind>()
    let firstError: unknown
    let stopped: unknown
    const documents: NativeDocument[] = []
    /** Each collection's page size; cursors issued before shares existed read a full page each. */
    const share = cursor.collectionPageSize ?? search.limit
    const fetchSize = cursor.fetchSize ?? share
    /**
     * Moves a collection's position past the rows its page used: to `resume` within GitLab's page
     * while rows remain there, else to GitLab's next page, or the next project.
     */
    const advance = (index: number, result: NativePage, resume: number | undefined) => {
      const position = cursor.positions[index]
      if (!position) return
      if (resume !== undefined) {
        position.skip = resume
        return
      }
      position.skip = undefined
      cursor.capped ||= Boolean(result.hasMore && !result.nextCursor)
      if (result.nextCursor) position.cursor = result.nextCursor
      else if (position.mode === 'project') {
        position.projectIndex += 1
        position.cursor = undefined
      } else cursor.positions[index] = null
    }
    /** One collection's rows for the page, and the confirmed rows it can add after them. */
    interface Collected {
      documents: NativeDocument[]
      surplus: SurplusRow[]
      /** Advances the collection past the first `count` surplus rows, once the page shows them. */
      use?: (count: number) => void
    }
    const nothing: Collected = { documents: [], surplus: [] }
    /** Searches one collection's next page and advances its position past what it read. */
    const step = async (index: number): Promise<Collected> => {
      const position = cursor.positions[index]
      const kind = kinds[index]
      if (!position || !kind) return nothing
      const query: NativeSearchInput = {
        ...search,
        limit: share,
        native: {
          provider: 'gitlab',
          query: search.query,
          ...search.native,
          kind,
          cursor: position.cursor,
        },
      }
      try {
        let result: NativePage & { resume?: number; surplus?: SurplusRow[] }
        if (position.mode === 'group') {
          result = await searchCollection(
            client,
            fetchSize > share ? { ...query, limit: fetchSize } : query,
            kind,
            gaps,
            'all_terms',
            person,
            fetchSize > share ? { keep: share, skip: position.skip ?? 0 } : undefined
          )
          answered.add(kind)
        } else {
          const permitted = await fallbackProjects()
          const project = permitted[position.projectIndex]
          if (!project) {
            cursor.positions[index] = null
            return nothing
          }
          result = await (
            await openOwned(await grantedOwners(project))
          ).search({
            ...query,
            native: {
              provider: 'gitlab',
              query: query.query,
              ...query.native,
              project: String(project.id),
            },
          })
          // A project's own search returns only the project it was opened for, once granted.
          recordSearchProviderSignal('gitlab.rows_returned', result.documents.length)
          recordSearchProviderSignal('gitlab.rows_granted', result.documents.length)
        }
        partial ||= Boolean(result.partial)
        // Rows left on GitLab's page are read from that same page next.
        advance(index, result, result.resume)
        searched = true
        const visible = result.documents.filter(maySee)
        recordSearchProviderSignal('gitlab.rows_visible', visible.length)
        const surplus = result.surplus ?? []
        return {
          documents: visible,
          surplus,
          use: (count) => advance(index, result, surplus[count - 1]?.resume),
        }
      } catch (error) {
        input.signal.throwIfAborted()
        if (
          error instanceof NativeSearchError &&
          position.mode === 'group' &&
          (error.httpStatus === 400 || error.httpStatus === 422)
        ) {
          if (ADVANCED_GROUP_SEARCH_KINDS.has(kind)) refused.add(kind)
          position.mode = 'project'
          position.cursor = undefined
          position.skip = undefined
          // A refused group search searched nothing, so it leaves its attempt to a project.
          attempts -= 1
          return nothing
        }
        if (isTransientGroupError(error)) throw error
        if (position.mode === 'group' || isReconnect(error)) {
          // A collection whose group search failed is left out of the rest of the search.
          cursor.positions[index] = null
          throw error
        }
        partial = true
        failures.push(failureMessage(error))
        position.projectIndex += 1
        position.cursor = undefined
        return nothing
      }
    }
    // Each round searches the remaining collections at once, starting after the last one searched,
    // within a page's budget of four searches and as many collections as the page has shares for.
    while (attempts < 4 && documents.length === 0 && stopped === undefined) {
      input.signal.throwIfAborted()
      const batch = kinds
        .map((_, offset) => (cursor.nextKind + offset) % kinds.length)
        .filter((index) => cursor.positions[index])
        .slice(0, Math.min(4 - attempts, Math.max(1, Math.floor(search.limit / share))))
      const last = batch.at(-1)
      if (last === undefined) break
      attempts += batch.length
      cursor.nextKind = (last + 1) % kinds.length
      const settled = await Promise.allSettled(batch.map(step))
      input.signal.throwIfAborted()
      const pages = settled.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      const errors = settled.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : []
      )
      const reconnect = errors.find(isReconnect)
      if (reconnect) throw reconnect
      const failed = errors.filter((error) => !isTransientGroupError(error))
      stopped ??= errors.find(isTransientGroupError)
      firstError ??= failed[0]
      if (failed.length) cursor.skipped = true
      partial ||= errors.length > failed.length
      failures.push(...errors.map(failureMessage))
      documents.push(...interleaveByRank(pages.map((page) => page.documents)))
      // Slots a refused or short collection left empty take the others' confirmed rows, in turn.
      const fill = interleaveByRank(
        pages.map((page) => page.surplus.map((row) => ({ page, document: row.document })))
      ).slice(0, Math.max(0, search.limit - documents.length))
      for (const page of pages) {
        const count = fill.filter((row) => row.page === page).length
        if (count) page.use?.(count)
      }
      documents.push(...fill.map(({ document }) => document))
      if (fill.length) recordSearchProviderSignal('gitlab.rows_filled', fill.length)
    }
    // A collection answered on the same page shows the query reached GitLab; a second query's
    // refusal confirms the backend's. Person searches and queries with search syntax are left out:
    // GitLab refuses those for the filter or the syntax, not the backend.
    const text = nativeText(search)
    if (answered.size && !person && isPlainQuery(text)) {
      const query = sha256Hex(text)
      for (const kind of refused) {
        const seen = REFUSED_GROUP_SEARCH.get(refusedKey(kind))
        if (seen === undefined) REFUSED_GROUP_SEARCH.set(refusedKey(kind), { query })
        else if (seen !== true && seen.query !== query)
          REFUSED_GROUP_SEARCH.set(refusedKey(kind), true)
      }
    }
    // A rate limit or deadline with nothing found is the page's answer; otherwise it is partial.
    if (stopped !== undefined && !documents.length) throw stopped
    // Refused collections had their project searches first; only then is a failure the page's answer.
    if (firstError !== undefined && !searched) throw firstError
    if (gaps.groups.size) recordSearchProviderSignal('gitlab.groups_left_out', gaps.groups.size)
    const page: NativePage = {
      documents,
      partial:
        partial ||
        cursor.capped ||
        Boolean(cursor.skipped) ||
        gaps.groups.size > 0 ||
        gaps.unchecked,
      ...(cursor.capped ? { hasMore: true } : {}),
      ...(cursor.positions.some(Boolean)
        ? { nextCursor: `g1.${Buffer.from(JSON.stringify(cursor)).toString('base64url')}` }
        : {}),
      message: joinMessages([
        `Searched the configured GitLab ${combined ? 'groups' : 'group'} with per-project permissions. Continue with the cursor for remaining results.`,
        cursor.positions.some((position) => position?.mode === 'project')
          ? 'Some scopes require project-by-project search on this GitLab instance. Target a project for faster results.'
          : undefined,
        cursor.capped
          ? `GitLab ${combined ? 'instance-wide' : 'group'} search reached its 10,000-result window. Narrow the query or target a project.`
          : undefined,
        gaps.groups.size
          ? 'Some GitLab groups need an admin to update them and were left out of these results.'
          : undefined,
        gaps.unchecked
          ? 'Some GitLab results were left out because their projects could not be checked.'
          : undefined,
        cursor.skipped && !failures.length
          ? 'A GitLab collection failed earlier in this search and is left out of these results.'
          : undefined,
        ...failures,
      ]),
    }
    return withAnyTermMatches(page, search, answered, gaps)
  }
  /**
   * The catalog's key for the project a search filter or a reference's container names: its ID or
   * path as given, else the path its URL on the source's host names or its path in another case,
   * when exactly one catalog path matches; otherwise the name as given.
   */
  const catalogKey = (named: string) => {
    if (projectsById.has(named) || projectsByPath.has(named)) return named
    const matches = pathsByLowercase.get(namedProjectPath(named, host).toLowerCase()) ?? []
    return matches.length === 1 ? (matches[0] ?? named) : named
  }
  /** The sources that grant the project a reference or filter names, in member order. */
  const referencedOwners = async (container?: string) => {
    const key = container && catalogKey(container)
    const owners = key ? (projectsById.get(key) ?? projectsByPath.get(key)) : undefined
    return owners ? permittedProjects(owners) : []
  }
  return {
    /** The viewer's own contributions to the group's projects; each entry is verified later. */
    async activity(request: NativeActivityInput): Promise<NativeActivityPage> {
      await checkSingleGroup()
      const person = await viewerGitLabPerson(client, own)
      const projects = await fallbackProjects()
      const byId = new Map(projects.map((project) => [String(project.id), project]))
      const page = await gitLabActivity(client, request, {
        path: `/api/v4/users/${person.id}/events`,
        kinds: new Set(gitLabSourceKinds(source.config)),
        projectUrl: async (id) => {
          const project = byId.get(id)
          return project && `https://${host}/${project.path.split('/').map(segment).join('/')}`
        },
      })
      if (combined)
        for (const { events } of page.streams)
          for (const { document } of events) {
            const project = byId.get(document.container ?? '')
            if (project) document.accountId = `${PREFIX}${project.member.source.id}`
          }
      return page
    },
    async verify(reference: Reference, evidence?: Record<string, unknown>) {
      const owners = await referencedOwners(reference.container)
      return owners.length ? (await openOwned(owners)).verify(reference, evidence) : false
    },
    async read(reference: Reference) {
      const owners = await referencedOwners(reference.container)
      if (!owners.length)
        throw new NativeRefusal(
          'not_granted',
          'This GitLab document is not available to your account.'
        )
      return (await openOwned(owners)).read(reference)
    },
    async search(search: NativeSearchInput): Promise<NativePage> {
      if (search.native?.project) {
        const project = catalogKey(search.native.project)
        const owners = await referencedOwners(project)
        // A group that holds no granted project of that name asks GitLab nothing.
        if (!owners.length) return projectNotSearched()
        await checkSingleGroup()
        if (project !== search.native.project)
          recordSearchProviderSignal('gitlab.project_normalized')
        return (await openOwned(owners)).search({
          ...search,
          native: { ...search.native, project },
        })
      }
      return alongsideGroupCheck(async () => {
        const sourceKinds = gitLabSourceKinds(source.config)
        const kinds = defaultKinds(sourceKinds, search)
        const undatedNote = undatedKindsNote(sourceKinds, search)
        if (!kinds.length) return noKindsSearched(search, undatedNote)
        const raw = search.native?.cursor
        if (csv && (!raw || raw.startsWith('g1.')))
          return withNote(await searchGroup(search, kinds, raw), undatedNote)
        const projects = await fallbackProjects()
        const legacyCursor = raw ?? `${revision}:${search.limit}:0:0:1`
        const parts = legacyCursor.split(':')
        // The last part is the collection's own cursor: a page, or a person search's continuation.
        const collectionCursor = parts[4] ?? ''
        if (
          !/^\d{1,10}:\d{1,3}:\d{1,5}:\d:/.test(legacyCursor) ||
          parts.length !== 5 ||
          !(/^[1-9]\d{0,3}$/.test(collectionCursor) || isGitLabMergedCursor(collectionCursor))
        )
          throw new NativeRefusal('invalid_cursor', 'Invalid GitLab group page.')
        const [cursorRevision, pageSize, startProject = 0, startKind = 0] = parts
          .slice(0, 4)
          .map(Number)
        if (cursorRevision !== revision || pageSize !== search.limit)
          throw new NativeRefusal(
            'cursor_stale',
            'GitLab permissions or page size changed. Restart the search.'
          )
        let projectIndex = startProject
        let kindIndex = startKind
        let page = collectionCursor
        if (projectIndex > projects.length || (kinds.length && kindIndex >= kinds.length))
          throw new NativeRefusal('invalid_cursor', 'Invalid GitLab group page.')
        const documents: NativeDocument[] = []
        const failures: string[] = []
        let partial = false
        let collections = 0
        while (
          projectIndex < projects.length &&
          kinds.length &&
          collections < 4 &&
          documents.length === 0
        ) {
          input.signal.throwIfAborted()
          const project = projects[projectIndex]
          const kind = kinds[kindIndex]
          if (!project || !kind) break
          try {
            const current = await (
              await session(project)
            ).search({
              ...search,
              limit: search.limit,
              native: {
                provider: 'gitlab',
                query: search.query,
                ...search.native,
                project: String(project.id),
                kind,
                cursor: page === '1' ? undefined : page,
              },
            })
            documents.push(...current.documents)
            partial ||= Boolean(current.partial)
            if (current.nextCursor) page = current.nextCursor
            else {
              page = '1'
              kindIndex += 1
              if (kindIndex >= kinds.length) {
                kindIndex = 0
                projectIndex += 1
              }
            }
          } catch (error) {
            input.signal.throwIfAborted()
            if (
              error instanceof NativeSearchError &&
              ['reconnect', 'rate_limited'].includes(error.status)
            )
              throw error
            partial = true
            failures.push(failureMessage(error))
            page = '1'
            kindIndex += 1
            if (kindIndex >= kinds.length) {
              kindIndex = 0
              projectIndex += 1
            }
          }
          collections += 1
        }
        return {
          documents,
          partial,
          ...(projectIndex < projects.length && kinds.length
            ? {
                nextCursor: `${revision}:${search.limit}:${projectIndex}:${kindIndex}:${page}`,
              }
            : {}),
          message: joinMessages([
            'Searched configured GitLab group projects with per-project permissions. Continue with the cursor for remaining projects and results.',
            ...failures,
            undatedNote,
          ]),
        }
      })
    },
  }
}
