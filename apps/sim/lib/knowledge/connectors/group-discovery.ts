import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { z } from 'zod'
import { decryptApiKey } from '@/lib/api-key/crypto'
import { requireOrganizationSubjectMembership } from '@/lib/core/application/organization-authorization'
import { getJobQueue, isAsyncJobEnqueueError } from '@/lib/core/async-jobs'
import { getRedisClient } from '@/lib/core/config/redis'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { decryptSecretJson, encryptSecret } from '@/lib/core/security/encryption'
import { createPinnedConnectionPool } from '@/lib/core/security/input-validation.server'
import { readConnectorPermissionMetadata } from '@/lib/knowledge/connectors/permission-store'
import { retryWithExponentialBackoff } from '@/lib/knowledge/documents/utils'
import { getKnowledgeConnector } from '@/lib/knowledge/orchestration/connectors'
import { requireOrganizationSearchApproval } from '@/lib/knowledge/search/integration-policy'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import type { GitLabGroupScope } from '@/connectors/gitlab/group'
import {
  discoveryKey,
  type DiscoveryReference,
  type DiscoveryState,
  readGroupListing,
} from '@/connectors/gitlab/permission-config/discovery'
import {
  GitLabDiscoveryError,
  gitLabGroupPages,
  validateGitLabGroupToken,
} from '@/connectors/gitlab/permissions'

const logger = createLogger('GitLabGroupDiscovery')
export const DISCOVERY_TASK = 'gitlab-group-discovery'
const SLICE_MS = 120_000
const MAX_DURATION_SECONDS = 540
const DISCOVERY_TTL_SECONDS = 7200
const RESULT_TTL_SECONDS = 600

const requestSchema = z.object({
  token: z.string().min(1).optional(),
  source: z
    .object({
      knowledgeBaseId: z.string(),
      sourceId: z.string(),
      revision: z.number().int().nonnegative(),
    })
    .optional(),
  mode: z.enum(['csv', 'administrator']),
  config: z.record(z.string(), z.unknown()),
})
const payloadSchema = z.object({ id: z.uuid() })

async function enqueue(id: string, state: DiscoveryState) {
  const queue = await getJobQueue()
  await queue.enqueue(
    DISCOVERY_TASK,
    { id },
    {
      jobId: `${DISCOVERY_TASK}:${id}:${state.cursor.page}`,
      concurrencyKey: `${DISCOVERY_TASK}:${state.organizationId}`,
      concurrencyLimit: 1,
      maxDurationSeconds: MAX_DURATION_SECONDS,
      runner: runGroupDiscovery,
    }
  )
}

/** Keep the encrypted request and partial pages in one expiring hash. The queue receives only an ID. */
export async function startGroupDiscovery(
  reference: DiscoveryReference,
  organizationId: string,
  userId: string,
  request: z.input<typeof requestSchema> & { token: string; useSavedToken?: boolean }
) {
  const { discoveryId, owner, binding } = reference
  const state: DiscoveryState = {
    organizationId,
    userId,
    owner,
    binding,
    fingerprint: sha256Hex(JSON.stringify([request.token, request.mode])),
    expiresAt: Date.now() + DISCOVERY_TTL_SECONDS * 1000,
    cursor: { page: 0, count: 0, bytes: 0 },
    status: 'pending',
  }
  const { useSavedToken, token, ...settings } = request
  const { encrypted } = await encryptSecret(
    JSON.stringify({ ...settings, token: useSavedToken ? undefined : token })
  )
  const key = discoveryKey(discoveryId)
  const redis = getRedisClient()
  const stored = await redis
    .multi()
    .hset(key, 'state', JSON.stringify(state), 'request', encrypted)
    .expire(key, DISCOVERY_TTL_SECONDS)
    .exec()
  try {
    if (!stored || stored.some(([error]) => error))
      throw new Error('Could not store the discovery request.')
    await enqueue(discoveryId, state)
  } catch (error) {
    await redis.del(key)
    throw error
  }
  return state
}

/** A delayed or duplicate worker must never append to an expired, advanced or finished listing. */
const CHECKPOINT = `
if redis.call('HGET', KEYS[1], 'state') ~= ARGV[1] then return 0 end
if ARGV[3] ~= '' then redis.call('HSET', KEYS[1], ARGV[3], ARGV[4]) end
redis.call('HSET', KEYS[1], 'state', ARGV[2])
if ARGV[5] ~= '' then
  redis.call('HDEL', KEYS[1], 'request')
  redis.call('EXPIRE', KEYS[1], ARGV[5])
end
return 1`

async function resolveToken(request: z.output<typeof requestSchema>, state: DiscoveryState) {
  let token = request.token
  if (request.source) {
    const { sourceId, knowledgeBaseId, revision } = request.source
    const [connector, [snapshot]] = await Promise.all([
      getKnowledgeConnector(knowledgeBaseId, sourceId),
      readConnectorPermissionMetadata([sourceId], ['mode']),
    ])
    if (
      connector?.connectorType !== 'gitlab' ||
      connector.accessMode !== 'admin' ||
      (snapshot?.revision ?? 0) !== revision
    )
      throw new GitLabDiscoveryError('The GitLab source changed. Reload the source and try again.')
    if (!token && connector.encryptedApiKey)
      token = (await decryptApiKey(connector.encryptedApiKey)).decrypted
  }
  if (!token || state.fingerprint !== sha256Hex(JSON.stringify([token, request.mode])))
    throw new GitLabDiscoveryError(
      'The GitLab credential changed. Reload the source and try again.'
    )
  return token
}

/** Each run resumes at the first uncommitted page, using the authorized tenant's network policy. */
export async function runGroupDiscovery(payload: unknown, signal?: AbortSignal): Promise<void> {
  const { id } = payloadSchema.parse(payload)
  const key = discoveryKey(id)
  const redis = getRedisClient()
  const [raw, encrypted] = await redis.hmget(key, 'state', 'request')
  if (!raw || !encrypted) return
  const state: DiscoveryState = JSON.parse(raw)
  if (state.status !== 'pending') return
  let previous = raw
  const checkpoint = async (projects?: GitLabGroupScope['projects']) => {
    const next = JSON.stringify(state)
    const saved = await redis
      .eval(
        CHECKPOINT,
        1,
        key,
        previous,
        next,
        projects ? String(state.cursor.page) : '',
        projects ? JSON.stringify(projects) : '',
        state.status === 'pending' ? '' : String(RESULT_TTL_SECONDS)
      )
      .catch(async (error: unknown) => {
        // A connection loss after EVAL can hide an already committed checkpoint.
        if ((await redis.hget(key, 'state')) === next) return 1
        throw error
      })
    if (saved !== 1) return false
    previous = next
    return true
  }
  const started = Date.now()
  const pool = createPinnedConnectionPool()
  try {
    const request = requestSchema.parse(await decryptSecretJson(encrypted))
    const { mode, config } = request
    const { organizationId } = await requireOrganizationSubjectMembership(
      /** The admin who started discovery, continuing their own request. */
      authenticatedPerson(state.userId),
      state.organizationId,
      'admin',
      'knowledge.use'
    )
    await requireOrganizationSearchApproval(organizationId, 'gitlab')
    const token = await resolveToken(request, state)
    const remaining = state.expiresAt - Date.now()
    if (remaining <= 0)
      throw new GitLabDiscoveryError('GitLab discovery expired. Retry the update.')
    const deadline = AbortSignal.timeout(Math.min(remaining, (MAX_DURATION_SECONDS - 30) * 1000))
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline
    await runWithOutboundOrganization(organizationId, async () => {
      const identity = await validateGitLabGroupToken(token, config, mode, abort, pool)
      if (
        state.identity &&
        (state.identity.group.id !== identity.group.id ||
          state.identity.group.path !== identity.group.path)
      )
        throw new GitLabDiscoveryError('The GitLab group changed. Retry the update.')
      state.identity = identity
      for await (const page of gitLabGroupPages(
        token,
        identity.group,
        identity.host,
        abort,
        pool,
        state.cursor
      )) {
        if (page.done) {
          await readGroupListing(id, page.cursor, page.projects)
          state.status = 'ready'
        }
        state.cursor = page.cursor
        if (!(await checkpoint(page.projects)) || page.done) return
        if (Date.now() - started >= SLICE_MS) {
          await retryWithExponentialBackoff(() => enqueue(id, state), {
            maxRetries: 2,
            retryCondition: (error) => isAsyncJobEnqueueError(error) && error.retryable,
            signal: abort,
          })
          return
        }
      }
    })
  } catch (error) {
    if (signal?.aborted) throw error
    state.status = 'failed'
    state.error =
      error instanceof GitLabDiscoveryError
        ? error.message
        : isAsyncJobEnqueueError(error)
          ? 'Could not resume GitLab discovery. Retry the update.'
          : 'Could not finish GitLab discovery. Check access and retry the update.'
    logger.warn('GitLab discovery failed', {
      discoveryId: id,
      page: state.cursor.page,
      reason: state.error,
    })
    await checkpoint()
  } finally {
    pool.destroy()
  }
}
