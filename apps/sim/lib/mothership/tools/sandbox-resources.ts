import { AsyncLocalStorage } from 'node:async_hooks'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { z } from 'zod'
import { secretMountPolicySchema } from '@/lib/api/contracts/secret-mount-policy'
import { getRedisClient } from '@/lib/core/config/redis'
import type { SimToolExecutionOwner } from '@/lib/mothership/async-runs/execution-lease'
import { isActiveSandboxResourceOwner } from '@/lib/mothership/async-runs/repository'
import { ResourcePayload } from '@/lib/mothership/generated/resources'
import { supportsFileOwnerProtocol } from '@/lib/mothership/request/lifecycle/file-owner-protocol'
import type { StreamEvent } from '@/lib/mothership/request/types'
import { persistResourceEffect } from '@/lib/mothership/resources/persist-effect'
import type { TurnSecretAuthority } from '@/lib/mothership/secret-mount-policy'
import { chatSandboxSessionKey } from '@/lib/mothership/tools/sandbox-session-key'
import { isProjectsEnabled } from '@/lib/projects/rollout.server'

const logger = createLogger('MothershipSandboxResources')
const CONTEXT_TTL_SECONDS = 600
/** A running call renews its scope well inside the TTL; the TTL only bounds a crashed owner. */
const CONTEXT_RENEW_MS = (CONTEXT_TTL_SECONDS * 1000) / 3
/**
 * Outlives the longest code call (15 minutes plus its settle margin). State keyed by a scope token
 * is reachable only through that token's live context, so outliving the context widens nothing.
 */
export const SANDBOX_SCOPE_STATE_TTL_SECONDS = 20 * 60
const POLL_MS = 200
const scopeSchema = z
  .object({
    toolCallId: z.string(),
    runId: z.string(),
    userId: z.string(),
    ownerToken: z.string(),
    chatId: z.string(),
    workspaceId: z.string().optional(),
    organizationId: z.string().optional(),
    apiKeyHash: z.string(),
    fileOwnerProtocolVersion: z.literal(1).optional(),
    workspaceFileCopy: z.literal(true).optional(),
    authority: z.object({
      secretActorUserId: z.string().nullable(),
      secretMountPolicy: secretMountPolicySchema,
      /** A lease written before grants counted none. */
      userIsActing: z.boolean().default(false),
    }),
  })
  .refine(
    (scope) => Boolean(scope.workspaceId) !== Boolean(scope.organizationId),
    'Exactly one chat owner is required'
  )
export type SandboxResourceScope = z.infer<typeof scopeSchema>

interface ActiveSandboxResourceScope {
  identity: SimToolExecutionOwner & {
    chatId: string
    workspaceId?: string
    organizationId?: string
    resourceAdmitted?: boolean
    /** The run's caller and secret authority, which code calling Sim from the sandbox keeps. */
    authority: TurnSecretAuthority
    mothershipBaseURL?: string
  }
  signal: AbortSignal
  token?: string
  fileOwnerProtocolVersion?: 1
  workspaceFileCopy?: true
}

const resourceScope = new AsyncLocalStorage<ActiveSandboxResourceScope>()

/** Server-admitted physical session owner; never sourced from code arguments. */
export function activeSandboxChatOwner() {
  return resourceScope.getStore()?.identity
}

/** Negotiated routing hint; callback authorization remains bound to the active lease. */
export function activeSandboxFileOwnerProtocol() {
  return resourceScope.getStore()?.fileOwnerProtocolVersion
}

/** An admitted tool's lease copies between workspaces whether or not Projects are on. */
export function activeSandboxWorkspaceFileCopy() {
  return resourceScope.getStore()?.workspaceFileCopy
}

const contextKey = (token: string) => `mothership:sandbox-resources:${token}:context`
const inboxKey = (token: string) => `mothership:sandbox-resources:${token}:inbox`
const seenKey = (token: string) => `mothership:sandbox-resources:${token}:seen`

/** Only the admitted in-process tool can bind an endpoint; arguments cannot select a chat. */
export async function sandboxResourceEndpoint(
  endpoint: string,
  args: { sessionKey: string; workspaceId?: string; organizationId?: string; userId: string },
  apiKey: string
): Promise<string> {
  const active = resourceScope.getStore()
  if (!active) return endpoint
  active.signal.throwIfAborted()
  const identity = active.identity
  if (
    args.userId !== identity.userId ||
    args.workspaceId !== identity.workspaceId ||
    args.organizationId !== identity.organizationId ||
    args.sessionKey !== chatSandboxSessionKey(identity.chatId) ||
    !(await isActiveSandboxResourceOwner(identity))
  )
    throw new Error('Sandbox resource scope does not match the active tool')
  const token = active.token ?? generateId()
  const fileOwnerProtocolVersion =
    identity.resourceAdmitted &&
    identity.mothershipBaseURL &&
    (await isProjectsEnabled()) &&
    (await supportsFileOwnerProtocol(identity.mothershipBaseURL))
      ? 1
      : undefined
  const workspaceFileCopy = identity.resourceAdmitted ? (true as const) : undefined
  const scope: SandboxResourceScope = {
    toolCallId: identity.toolCallId,
    runId: identity.runId,
    userId: identity.userId,
    ownerToken: identity.ownerToken,
    chatId: identity.chatId,
    workspaceId: identity.workspaceId,
    organizationId: identity.organizationId,
    apiKeyHash: sha256Hex(apiKey),
    fileOwnerProtocolVersion,
    workspaceFileCopy,
    authority: identity.authority,
  }
  active.fileOwnerProtocolVersion = fileOwnerProtocolVersion
  active.workspaceFileCopy = workspaceFileCopy
  await getRedisClient().set(contextKey(token), JSON.stringify(scope), 'EX', CONTEXT_TTL_SECONDS)
  active.token = token
  if (active.signal.aborted) {
    await getRedisClient().del(contextKey(token))
    active.signal.throwIfAborted()
  }
  return `${endpoint.replace(/\/$/, '')}/api/mothership/sandbox/${token}`
}

/** The opaque reference is scoped to a key and a live user/chat/tool lease, never an upstream URL. */
export async function readSandboxResourceScope(
  token: string,
  apiKey: string | null
): Promise<SandboxResourceScope | null> {
  if (!/^[0-9a-f-]{36}$/.test(token) || !apiKey) return null
  const raw = await getRedisClient().get(contextKey(token))
  if (!raw) return null
  const parsed = scopeSchema.safeParse(JSON.parse(raw))
  if (!parsed.success) return null
  const scope = parsed.data
  if (scope.apiKeyHash !== sha256Hex(apiKey) || !(await isActiveSandboxResourceOwner(scope)))
    return null
  return scope
}

/** A successful mutation is never retried because its UI notification failed. */
export async function recordSandboxResourceEffects(
  token: string,
  scope: SandboxResourceScope,
  effects: ResourcePayload[]
): Promise<void> {
  if (!effects.length) return
  const warn = () => {
    logger.warn('Sandbox resource notification could not be recorded after the API response', {
      toolCallId: scope.toolCallId,
      chatId: scope.chatId,
    })
  }
  try {
    if (!(await isActiveSandboxResourceOwner(scope))) return
  } catch {
    warn()
    return
  }
  for (const effect of effects) {
    try {
      if (!(await getRedisClient().exists(contextKey(token)))) return
      await persistResourceEffect(scope.chatId, effect)
      await getRedisClient().eval(
        "if redis.call('exists', KEYS[1]) == 0 then return 0 end if redis.call('sadd', KEYS[3], ARGV[3]) == 0 then return 0 end redis.call('rpush', KEYS[2], ARGV[1]); redis.call('expire', KEYS[2], ARGV[2]); redis.call('expire', KEYS[3], ARGV[2]); return 1",
        3,
        contextKey(token),
        inboxKey(token),
        seenKey(token),
        JSON.stringify(effect),
        CONTEXT_TTL_SECONDS,
        effect.effectId ?? JSON.stringify(effect)
      )
    } catch {
      warn()
    }
  }
}

/** The existing controller drains notifications; headless calls persist the same effects without SSE. */
export async function withSandboxResourceScope<T>(
  identity: ActiveSandboxResourceScope['identity'],
  signal: AbortSignal,
  onEvent: ((event: StreamEvent) => void | Promise<void>) | undefined,
  execute: () => Promise<T>
): Promise<T> {
  const active: ActiveSandboxResourceScope = { identity, signal }
  const revoke = () => {
    if (active.token) {
      void (async () => {
        try {
          await getRedisClient().del(contextKey(active.token!))
        } catch {
          logger.warn('Sandbox resource scope revocation deferred to lease fencing', {
            toolCallId: identity.toolCallId,
          })
        }
      })()
    }
  }
  signal.addEventListener('abort', revoke, { once: true })
  const drain = async (all = false): Promise<boolean> => {
    if (!active.token || signal.aborted) return true
    try {
      const redis = getRedisClient()
      do {
        const entries = await redis.lrange(inboxKey(active.token), 0, 63)
        if (entries.length && !(await isActiveSandboxResourceOwner(identity))) return true
        for (const entry of entries) {
          if (signal.aborted) return true
          const payload = ResourcePayload.parse(JSON.parse(entry))
          await onEvent?.({ type: 'resource', payload })
          await redis.lpop(inboxKey(active.token))
        }
        if (entries.length < 64) break
      } while (all)
      return true
    } catch {
      logger.warn('Sandbox resource publication deferred', { toolCallId: identity.toolCallId })
      return false
    }
  }
  let running = true
  const execution = resourceScope
    .run(active, async () => execute())
    .finally(() => {
      running = false
    })
  const settled = execution.then(
    () => {},
    () => {}
  )
  const renew = async () => {
    if (!active.token || signal.aborted) return
    try {
      await getRedisClient().expire(contextKey(active.token), CONTEXT_TTL_SECONDS)
    } catch {
      logger.warn('Sandbox resource scope renewal deferred', { toolCallId: identity.toolCallId })
    }
  }
  let renewedAt = Date.now()
  try {
    while (running) {
      await Promise.race([settled, sleep(POLL_MS)])
      await drain()
      if (Date.now() - renewedAt >= CONTEXT_RENEW_MS) {
        renewedAt = Date.now()
        await renew()
      }
    }
    return await execution
  } finally {
    signal.removeEventListener('abort', revoke)
    if (active.token) {
      try {
        await getRedisClient().del(contextKey(active.token))
        if (await drain(true)) await getRedisClient().del(inboxKey(active.token))
        await getRedisClient().del(seenKey(active.token))
      } catch {
        logger.warn('Sandbox resource scope cleanup deferred to expiry', {
          toolCallId: identity.toolCallId,
        })
      }
    }
  }
}
