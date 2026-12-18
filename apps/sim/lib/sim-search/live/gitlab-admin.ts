import { db } from '@sim/db'
import { knowledgeBase, knowledgeConnector } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import type { GitLabSearchKind } from '@/lib/api/contracts/mothership-assistant-tools'
import { decryptApiKey } from '@/lib/api-key/crypto'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { createUserKnowledgeAccessProvider } from '@/lib/knowledge/access/scope'
import { groupToken, userTokenEmail } from '@/lib/knowledge/access/tokens'
import {
  connectorsGrantingSubject,
  hasConnectorPermissionGrant,
  readConnectorPermissionGrants,
  readConnectorPermissionMetadata,
} from '@/lib/knowledge/connectors/permission-store'
import { searchIntegrationAccessCondition } from '@/lib/knowledge/search/integration-policy'
import { dateSortDirection, hasDateBounds } from '@/lib/sim-search/live/dates'
import {
  GITLAB_AUTHORED_KINDS,
  GITLAB_OPT_IN_KINDS,
  type GitLabCodeScope,
  type GitLabPerson,
  gitLabDocumentUrl,
  gitLabProjectPath,
  isGitLabMergedCursor,
  readGitLab,
  resolveGitLabPerson,
  searchGitLab,
} from '@/lib/sim-search/live/gitlab'
import { gitLabActivity } from '@/lib/sim-search/live/gitlab-activity'
import {
  array,
  isCommitSha,
  NativeSearchError,
  object,
  segment,
  string,
  withRequestSignal,
} from '@/lib/sim-search/live/http'
import { collectNativePages, interleaveByRank, joinMessages } from '@/lib/sim-search/live/pages'
import {
  ANY_TERM_BUDGET_MS,
  addPartialMatches,
  rankPartialMatches,
} from '@/lib/sim-search/live/term-fallback'
import {
  gitLabAnyTermQuery,
  holdsHalfTheTerms,
  significantTerms,
} from '@/lib/sim-search/live/text-match'
import type {
  LiveAccount,
  NativeActivityInput,
  NativeActivityPage,
  NativeClient,
  NativeDocument,
  NativePage,
  NativeSearchInput,
} from '@/lib/sim-search/live/types'
import {
  GITLAB_GROUP_MAX_PROJECTS,
  type GitLabGroupScope,
  gitLabGroupMatchesConfig,
  gitLabProjectInGroup,
} from '@/connectors/gitlab/group'
import {
  readGitLabPermissionMetadata,
  readGitLabPermissionSummaries,
  seedGitLabPermissionContext,
} from '@/connectors/gitlab/permission-config/repository'
import {
  type GitLabCsvSyncContext,
  getGitLabCsvContext,
  gitLabCsvGroupToken,
  setGitLabCsvContext,
} from '@/connectors/gitlab/permission-config/types'
import { getGitLabDocumentAcls, openGitLabDirectory } from '@/connectors/gitlab/permissions'
import { parseMultiValue } from '@/connectors/utils'
import { normalizeGitLabHost } from '@/tools/gitlab/utils'

const logger = createLogger('SimSearchGitLabSources')
const PREFIX = 'gitlab-source:'

/** Canonical admin-managed sources only. Neither credentials nor indexed documents leave this module. */
async function sources(owner: ResourceOwner, connectorId?: string) {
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
        connectorId ? eq(knowledgeConnector.id, connectorId) : undefined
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
async function ungrantedSources(
  owner: ResourceOwner,
  userId: string,
  ids: string[]
): Promise<Set<string>> {
  const csv = [...(await readGitLabPermissionSummaries(ids))]
    .filter(([, summary]) => summary.mode === 'csv')
    .map(([id]) => id)
  const own = csv.length ? await viewerToken(owner, userId) : undefined
  if (!own) return new Set()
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
  const hidden = await ungrantedSources(
    owner,
    userId,
    rows.map((source) => source.id)
  ).catch((error: unknown) => {
    logger.warn('GitLab source grants could not be checked; listing every source', {
      error: describeError(error),
    })
    return new Set<string>()
  })
  return rows
    .filter((source) => !hidden.has(source.id))
    .map((source) => ({
      id: `${PREFIX}${source.id}`,
      provider: 'gitlab',
      providerId: 'gitlab',
      displayName: 'GitLab',
      type: 'admin_source',
      scopes: [],
    }))
}

/** Whether a live account ID names an administrator-managed GitLab source. */
export function isAdminGitLabAccountId(accountId: string): boolean {
  return accountId.startsWith(PREFIX)
}

export async function resolveAdminGitLabAccount(owner: ResourceOwner, account: LiveAccount) {
  const [source] = await sources(owner, account.id.slice(PREFIX.length))
  if (!isAdminGitLabAccountId(account.id) || !source?.encryptedApiKey)
    throw new NativeSearchError(
      'unavailable',
      'Ask an organization admin to check the GitLab connection.'
    )
  const config = object(source.config)
  const origin = `https://${normalizeGitLabHost(config.host)}`
  const { decrypted: accessToken } = await decryptApiKey(source.encryptedApiKey)
  return { account, accessToken, origin, adminSource: { id: source.id, config } }
}

type Reference = Pick<NativeDocument, 'id' | 'container' | 'kind' | 'revision'>
type AdminSource = { id: string; config: Record<string, unknown> }

/**
 * The source's kinds a search covers: the one it names, or all but the opt-in kinds, and for a
 * person filter only the kinds whose items have an author.
 */
function defaultKinds(
  kinds: GitLabSearchKind[],
  search: Pick<NativeSearchInput, 'native' | 'involving'>
): GitLabSearchKind[] {
  const requested = search.native?.kind
  if (requested) return kinds.filter((kind) => kind === requested)
  return kinds.filter(
    (kind) =>
      !GITLAB_OPT_IN_KINDS.includes(kind) && (!search.involving || GITLAB_AUTHORED_KINDS.has(kind))
  )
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
  if (!email) throw new NativeSearchError('unavailable', 'GitLab search requires a verified email.')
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
  token: string
  client: NativeClient
  signal: AbortSignal
  /** Until when, in epoch milliseconds, an empty search may look again; absent, it never does. */
  emptyRetryUntil?: number
}

export async function createAdminGitLabSession(input: GitLabSessionInput) {
  const own = await viewerToken(input.owner, input.userId)
  if (!own)
    throw new NativeSearchError(
      'unavailable',
      'GitLab search requires a verified organization identity.'
    )
  if (input.source.config.scope === 'group') return createGroupSession(input, own)
  return createProjectSession(input, own)
}

async function createProjectSession(
  input: GitLabSessionInput,
  own: string,
  groupProject?: { identity: GitLabCsvSyncContext; csv: boolean }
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
  if (csv) {
    /** Indexed ACL rewrites do not govern current CSV grants for provider-backed reads. */
    if (
      !(await hasConnectorPermissionGrant(
        source.id,
        groupProject ? `project:${groupProject.identity.projectId}` : 'project',
        own
      ))
    )
      throw new NativeSearchError(
        'unavailable',
        'This GitLab source is not available to your account.'
      )
    const viewerRead = client.json('/api/v4/user', { memo: true })
    const recordRead = readProject({ memo: true })
    // Read together; the token's identity is still checked first.
    recordRead.catch(() => {})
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
      throw new NativeSearchError(
        'unavailable',
        'An admin must update permissions for this GitLab source.'
      )
    project = String(csv.projectId)
    projectPath = csv.projectPath
    tokens.add(gitLabCsvGroupToken(source.id))
  } else {
    // Read alongside the membership checks, which still fail first.
    const currentRead = readProject()
    currentRead.catch(() => {})
    const directory = await openGitLabDirectory(token, config, context, signal)
    for (const group of await directory.listGroups()) {
      signal.throwIfAborted()
      const membership = await directory.listGroupMembers(group)
      if (!membership.complete)
        throw new NativeSearchError('unavailable', 'GitLab permissions could not be verified.')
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
    throw new NativeSearchError(
      'unavailable',
      'An admin must refresh permissions for this GitLab project.'
    )
  if (!project || !projectPath)
    throw new NativeSearchError('unavailable', 'GitLab project identity could not be verified.')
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
    const prefix = string(config.pathPrefix).replace(/^\/+|\/+$/g, '')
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
  const permittedReference = (reference: Reference) => {
    if (![project, projectPath].includes(reference.container ?? '')) return false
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
      const row =
        evidence ??
        object(await client.json(`${gitLabProjectPath(project)}/${reference.kind}/${reference.id}`))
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
    async search(search: NativeSearchInput) {
      if (search.native?.project && ![project, projectPath].includes(search.native.project))
        return { documents: [] }
      const selected = defaultKinds(kinds, search)
      if (!selected.length) return { documents: [] }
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
      return page
    },
    async read(reference: Reference) {
      if (!(await verify(reference)))
        throw new NativeSearchError(
          'unavailable',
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
        throw new NativeSearchError(
          'unavailable',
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

/** Part of the any-word budget its searches may use, leaving the rest to check what they found. */
const ANY_TERM_SEARCH_MS = 1500

/**
 * Time an any-word search needs before the caller's deadline: its own budget, then a margin to
 * return the page, so it never costs the account the answer it already has.
 */
const ANY_TERM_RESERVE_MS = ANY_TERM_BUDGET_MS + 1000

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

/** Search group candidates; every continuation and document read rechecks current project grants. */
async function createGroupSession(input: GitLabSessionInput, own: string) {
  const { source, client } = input
  const [stored] = await readConnectorPermissionMetadata([source.id])
  const metadata = stored && readGitLabPermissionMetadata(stored.metadata)
  if (!metadata || !('group' in metadata) || !gitLabGroupMatchesConfig(metadata, source.config))
    throw new NativeSearchError('unavailable', 'An admin must update this GitLab group connection.')
  const projects = metadata.projects
  const projectsById = new Map(projects.map((project) => [String(project.id), project]))
  const projectsByPath = new Map(projects.map((project) => [project.path, project]))
  let projectGrants: Promise<Set<string> | null> | undefined
  const fallbackProjects = async () => {
    projectGrants ??=
      metadata.mode === 'csv'
        ? readConnectorPermissionGrants(
            source.id,
            stored.revision,
            projects.map((project) => `project:${project.id}`),
            own
          )
        : Promise.resolve(null)
    const grants = await projectGrants
    return grants ? projects.filter((project) => grants.has(`project:${project.id}`)) : projects
  }
  const permittedProjects = async (candidates: GitLabGroupScope['projects']) => {
    if (metadata.mode !== 'csv') return candidates
    const grants = await readConnectorPermissionGrants(
      source.id,
      stored.revision,
      candidates.map((project) => `project:${project.id}`),
      own
    )
    return candidates.filter((project) => grants.has(`project:${project.id}`))
  }
  const group = object(
    await client.json(`/api/v4/groups/${metadata.group.id}`, {
      query: { with_projects: 'false' },
      memo: true,
    })
  )
  if (
    string(group.id) !== String(metadata.group.id) ||
    string(group.full_path) !== metadata.group.path
  )
    throw new NativeSearchError('unavailable', 'An admin must refresh the GitLab group connection.')
  const sessions = new Map<number, ReturnType<typeof createProjectSession>>()
  const session = (project: GitLabGroupScope['projects'][number]) => {
    if (!gitLabProjectInGroup(project.path, metadata.group))
      throw new NativeSearchError(
        'unavailable',
        'This project is outside the configured GitLab group.'
      )
    let result = sessions.get(project.id)
    if (!result) {
      result = createProjectSession(
        {
          ...input,
          source: {
            ...source,
            config: {
              ...source.config,
              scope: undefined,
              group: undefined,
              project: String(project.id),
            },
          },
        },
        own,
        {
          csv: metadata.mode === 'csv',
          identity: {
            connectorId: source.id,
            host: metadata.host,
            projectId: project.id,
            projectPath: project.path,
          },
        }
      )
      sessions.set(project.id, result)
    }
    return result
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
  /** One group search of one collection, keeping only projects the viewer is granted. */
  const searchCollection = async (
    client: NativeClient,
    query: NativeSearchInput,
    kind: GitLabSearchKind,
    person?: GitLabPerson
  ): Promise<NativePage> => {
    const result = await searchGitLab(client, query, {
      groupId: metadata.group.id,
      backend: `${source.id}/${metadata.group.id}`,
      person,
    })
    const byId = new Set(result.documents.map((document) => document.container))
    const candidates = [...byId].flatMap((id) => {
      const project = id && projectsById.get(id)
      return project ? [project] : []
    })
    const allowed = new Map(
      (await permittedProjects(candidates)).map((project) => [String(project.id), project])
    )
    result.documents = result.documents.filter((document) => allowed.has(document.container ?? ''))
    for (const document of result.documents) {
      const project = allowed.get(document.container ?? '')
      if (!document.url && project) {
        document.url = gitLabDocumentUrl(
          `https://${metadata.host}/${project.path.split('/').map(segment).join('/')}`,
          kind,
          document.id,
          document.revision
        )
      }
    }
    return result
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
      const project = projectsById.get(id)
      if (!project) return
      const { verify } = await session(project)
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
    answered: ReadonlySet<GitLabSearchKind>
  ): Promise<NativePage> => {
    const query = gitLabAnyTermQuery(search.query)
    if (
      !query ||
      !answered.has('wiki') ||
      page.documents.length ||
      (input.emptyRetryUntil ?? 0) - Date.now() < ANY_TERM_RESERVE_MS
    )
      return page
    const relevant = holdsHalfTheTerms(search.query)
    let incomplete = false
    const found = await addPartialMatches(
      page,
      async (request) => {
        const budget = request.signal ?? input.signal
        const signal = AbortSignal.any([budget, AbortSignal.timeout(ANY_TERM_SEARCH_MS)])
        const scoped = withRequestSignal(client, signal)
        const { documents, partial } = await collectNativePages(
          ANY_TERM_KINDS.filter((kind) => answered.has(kind)).map((kind) =>
            waitWithAbort(
              searchCollection(
                scoped,
                { ...request, native: { provider: 'gitlab', query, kind } },
                kind
              ),
              signal
            )
          ),
          ''
        )
        incomplete = Boolean(partial)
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
    const person = await gitLabPerson(client, own, search.involving)
    /** Group search takes no branch, so a source limited to one searches its projects instead. */
    const fallback = (kind: string) =>
      Boolean(
        (['code', 'wiki', 'commits'].includes(kind) && string(source.config.ref)) ||
          hasDateBounds(search.filters) ||
          dateSortDirection(search.filters)
      )
    let cursor: z.output<typeof groupCursorSchema>
    if (raw) {
      try {
        if (raw.length > 4000) throw new Error('Oversized cursor')
        cursor = groupCursorSchema.parse(
          JSON.parse(Buffer.from(raw.slice(3), 'base64url').toString('utf8'))
        )
      } catch {
        throw new NativeSearchError('unavailable', 'Invalid GitLab group page.')
      }
      if (
        cursor.revision !== stored.revision ||
        cursor.pageSize !== search.limit ||
        (cursor.collectionPageSize ?? cursor.pageSize) > cursor.pageSize ||
        cursor.kinds.join(',') !== kinds.join(',') ||
        cursor.positions.length !== kinds.length ||
        cursor.nextKind >= kinds.length ||
        cursor.positions.some(
          (position, index) => position?.mode === 'group' && fallback(kinds[index] ?? '')
        )
      )
        throw new NativeSearchError(
          'unavailable',
          'GitLab permissions or search options changed. Restart the search.'
        )
    } else {
      cursor = {
        revision: stored.revision,
        pageSize: search.limit,
        collectionPageSize: Math.max(1, Math.floor(search.limit / kinds.length)),
        kinds,
        nextKind: 0,
        capped: false,
        positions: kinds.map((kind) => ({
          mode: fallback(kind) ? 'project' : 'group',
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
    let firstError: unknown
    let stopped: unknown
    const documents: NativeDocument[] = []
    /** Each collection's page size; cursors issued before shares existed read a full page each. */
    const share = cursor.collectionPageSize ?? search.limit
    /** Searches one collection's next page and advances its position past what it read. */
    const step = async (index: number): Promise<NativeDocument[]> => {
      const position = cursor.positions[index]
      const kind = kinds[index]
      if (!position || !kind) return []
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
        let result: NativePage
        if (position.mode === 'group') {
          result = await searchCollection(client, query, kind, person)
          answered.add(kind)
        } else {
          const permitted = await fallbackProjects()
          const project = permitted[position.projectIndex]
          if (!project) {
            cursor.positions[index] = null
            return []
          }
          result = await (await session(project)).search({
            ...query,
            native: {
              provider: 'gitlab',
              query: query.query,
              ...query.native,
              project: String(project.id),
            },
          })
        }
        partial ||= Boolean(result.partial)
        cursor.capped ||= Boolean(result.hasMore && !result.nextCursor)
        if (result.nextCursor) position.cursor = result.nextCursor
        else if (position.mode === 'project') {
          position.projectIndex += 1
          position.cursor = undefined
        } else cursor.positions[index] = null
        searched = true
        return result.documents.filter(maySee)
      } catch (error) {
        input.signal.throwIfAborted()
        if (
          error instanceof NativeSearchError &&
          position.mode === 'group' &&
          (error.httpStatus === 400 || error.httpStatus === 422)
        ) {
          position.mode = 'project'
          position.cursor = undefined
          // A refused group search searched nothing, so it leaves its attempt to a project.
          attempts -= 1
          return []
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
        return []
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
      documents.push(...interleaveByRank(pages))
    }
    // A rate limit or deadline with nothing found is the page's answer; otherwise it is partial.
    if (stopped !== undefined && !documents.length) throw stopped
    // Refused collections had their project searches first; only then is a failure the page's answer.
    if (firstError !== undefined && !searched) throw firstError
    const page: NativePage = {
      documents,
      partial: partial || cursor.capped || Boolean(cursor.skipped),
      ...(cursor.capped ? { hasMore: true } : {}),
      ...(cursor.positions.some(Boolean)
        ? { nextCursor: `g1.${Buffer.from(JSON.stringify(cursor)).toString('base64url')}` }
        : {}),
      message: joinMessages([
        'Searched the configured GitLab group with per-project permissions. Continue with the cursor for remaining results.',
        cursor.positions.some((position) => position?.mode === 'project')
          ? 'Some scopes require project-by-project search on this GitLab instance. Target a project for faster results.'
          : undefined,
        cursor.capped
          ? 'GitLab group search reached its 10,000-result window. Narrow the query or target a project.'
          : undefined,
        cursor.skipped && !failures.length
          ? 'A GitLab collection failed earlier in this search and is left out of these results.'
          : undefined,
        ...failures,
      ]),
    }
    return withAnyTermMatches(page, search, answered)
  }
  const referencedProject = async (container?: string) => {
    const project = container
      ? (projectsById.get(container) ?? projectsByPath.get(container))
      : undefined
    return project ? (await permittedProjects([project]))[0] : undefined
  }
  return {
    /** The viewer's own contributions to the group's projects; each entry is verified later. */
    async activity(request: NativeActivityInput): Promise<NativeActivityPage> {
      const person = await viewerGitLabPerson(client, own)
      const urls = new Map(
        (await fallbackProjects()).map((project) => [
          String(project.id),
          `https://${metadata.host}/${project.path.split('/').map(segment).join('/')}`,
        ])
      )
      return gitLabActivity(client, request, {
        path: `/api/v4/users/${person.id}/events`,
        kinds: new Set(gitLabSourceKinds(source.config)),
        projectUrl: async (id) => urls.get(id),
      })
    },
    async verify(reference: Reference, evidence?: Record<string, unknown>) {
      const project = await referencedProject(reference.container)
      return project ? (await session(project)).verify(reference, evidence) : false
    },
    async read(reference: Reference) {
      const project = await referencedProject(reference.container)
      if (!project)
        throw new NativeSearchError(
          'unavailable',
          'This GitLab document is not available to your account.'
        )
      return (await session(project)).read(reference)
    },
    async search(search: NativeSearchInput): Promise<NativePage> {
      if (search.native?.project) {
        const project = await referencedProject(search.native.project)
        return project ? (await session(project)).search(search) : { documents: [] }
      }
      const kinds = defaultKinds(gitLabSourceKinds(source.config), search)
      if (!kinds.length) return { documents: [] }
      const raw = search.native?.cursor
      if (metadata.mode === 'csv' && (!raw || raw.startsWith('g1.')))
        return searchGroup(search, kinds, raw)
      const projects = await fallbackProjects()
      const legacyCursor = raw ?? `${stored.revision}:${search.limit}:0:0:1`
      const parts = legacyCursor.split(':')
      // The last part is the collection's own cursor: a page, or a person search's continuation.
      const collectionCursor = parts[4] ?? ''
      if (
        !/^\d{1,10}:\d{1,3}:\d{1,5}:\d:/.test(legacyCursor) ||
        parts.length !== 5 ||
        !(/^[1-9]\d{0,3}$/.test(collectionCursor) || isGitLabMergedCursor(collectionCursor))
      )
        throw new NativeSearchError('unavailable', 'Invalid GitLab group page.')
      const [revision, pageSize, startProject = 0, startKind = 0] = parts.slice(0, 4).map(Number)
      if (revision !== stored.revision || pageSize !== search.limit)
        throw new NativeSearchError(
          'unavailable',
          'GitLab permissions or page size changed. Restart the search.'
        )
      let projectIndex = startProject
      let kindIndex = startKind
      let page = collectionCursor
      if (projectIndex > projects.length || (kinds.length && kindIndex >= kinds.length))
        throw new NativeSearchError('unavailable', 'Invalid GitLab group page.')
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
          const current = await (await session(project)).search({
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
              nextCursor: `${stored.revision}:${search.limit}:${projectIndex}:${kindIndex}:${page}`,
            }
          : {}),
        message: joinMessages([
          'Searched configured GitLab group projects with per-project permissions. Continue with the cursor for remaining projects and results.',
          ...failures,
        ]),
      }
    },
  }
}
