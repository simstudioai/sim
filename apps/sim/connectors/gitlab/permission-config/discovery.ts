import type { Principal } from '@sim/auth/principal'
import { sha256Hex } from '@sim/security/hash'
import { isPlainRecord } from '@sim/utils/object'
import { getRedisClient } from '@/lib/core/config/redis'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type GitLabGroupScope,
  gitLabGroupMatchesConfig,
  gitLabGroupScopeSchema,
} from '@/connectors/gitlab/group'
import {
  completeGitLabListing,
  discoverGitLabGroup,
  GitLabDiscoveryError,
  type GitLabPageCursor,
  validateGitLabGroupToken,
} from '@/connectors/gitlab/permissions'
import { normalizeGitLabHost } from '@/tools/gitlab/utils'

export interface DiscoveryReference {
  discoveryId: string
  owner: string
  binding: string
}

/** A listing is usable only by the initiating credential, source, revision and import phase. */
export function discoveryOwner(principal: Principal, organizationId: string) {
  const credential =
    principal.kind === 'session'
      ? principal.sessionId
      : principal.kind === 'personal_api_key'
        ? principal.keyId
        : principal.kind === 'oauth_access_token'
          ? principal.clientId
          : undefined
  if (!credential || !('userId' in principal))
    throw new OrchestrationError(
      'forbidden',
      'A personal credential is required for group discovery.'
    )
  return sha256Hex(JSON.stringify([organizationId, principal.kind, principal.userId, credential]))
}

export function discoveryReference(
  principal: Principal,
  input: {
    organizationId?: string
    sourceId?: string
    expectedRevision?: number
    discoveryId?: string
    importId?: string
  },
  purpose: 'setup' | 'permissions'
): DiscoveryReference | undefined {
  if (!input.discoveryId) return
  if (!input.organizationId)
    throw new OrchestrationError('validation', 'Group discovery requires an organization.')
  const owner = discoveryOwner(principal, input.organizationId)
  const binding = sha256Hex(
    JSON.stringify([owner, purpose, input.sourceId, input.expectedRevision, input.importId])
  )
  return { owner, binding, discoveryId: input.discoveryId }
}

export interface DiscoveryState {
  owner: string
  binding: string
  organizationId: string
  userId: string
  fingerprint: string
  identity?: Pick<GitLabGroupScope, 'host' | 'group'>
  cursor: GitLabPageCursor
  status: 'pending' | 'ready' | 'failed'
  error?: string
  expiresAt: number
}

export function discoveryKey(id: string) {
  return `gitlab:discovery:${id}`
}

export async function getDiscovery(id: string, owner: string) {
  const raw = await getRedisClient().hget(discoveryKey(id), 'state')
  const state: DiscoveryState | null = raw ? JSON.parse(raw) : null
  if (!state || state.owner !== owner)
    throw new OrchestrationError(
      'not_found',
      'Group discovery expired or was not found. Start discovery again.'
    )
  return state
}

export function requireSameGitLabHost(previous: unknown, host: unknown) {
  if (!isPlainRecord(previous) || normalizeGitLabHost(previous.host) !== normalizeGitLabHost(host))
    throw new OrchestrationError('validation', 'Provide a new token when changing the GitLab host.')
}

/** Check the complete set before publishing the last page and again before using the listing. */
export async function readGroupListing(
  id: string,
  cursor: GitLabPageCursor,
  lastPage?: GitLabGroupScope['projects']
) {
  const count = lastPage ? cursor.page - 1 : cursor.page
  const pages = count
    ? await getRedisClient().hmget(
        discoveryKey(id),
        ...Array.from({ length: count }, (_, i) => String(i + 1))
      )
    : []
  const projects = pages.flatMap((page) => {
    if (!page) throw new GitLabDiscoveryError('The project listing expired. Run discovery again.')
    return JSON.parse(page) as GitLabGroupScope['projects']
  })
  if (lastPage) projects.push(...lastPage)
  if (projects.length !== cursor.count)
    throw new GitLabDiscoveryError('GitLab returned an incomplete listing. Retry the update.')
  return completeGitLabListing(projects)
}

/** Read a complete server-generated listing and confirm the token still resolves to the same group. */
export async function resolveGitLabGroup(
  token: string,
  config: Record<string, unknown>,
  mode: 'csv' | 'administrator',
  reference?: DiscoveryReference
): Promise<GitLabGroupScope> {
  if (!reference) return discoverGitLabGroup(token, config, mode)
  const { discoveryId, owner, binding } = reference
  const state = await getDiscovery(discoveryId, owner)
  if (
    state.status !== 'ready' ||
    !state.identity ||
    state.identity.host !== normalizeGitLabHost(config.host) ||
    state.binding !== binding ||
    state.fingerprint !== sha256Hex(JSON.stringify([token, mode]))
  )
    throw new OrchestrationError(
      'conflict',
      'A completed discovery for this source and revision is required.'
    )
  const identity = await validateGitLabGroupToken(token, config, mode)
  const { host, group } = state.identity
  if (
    host !== identity.host ||
    group.id !== identity.group.id ||
    group.path !== identity.group.path ||
    group.includeSubgroups !== identity.group.includeSubgroups
  )
    throw new OrchestrationError('conflict', 'The GitLab group changed. Run discovery again.')
  const scope = gitLabGroupScopeSchema.parse({
    host,
    group,
    projects: await readGroupListing(discoveryId, state.cursor),
  })
  if (!gitLabGroupMatchesConfig(scope, config))
    throw new OrchestrationError(
      'conflict',
      'The GitLab listing does not match this source. Run discovery again.'
    )
  return scope
}
