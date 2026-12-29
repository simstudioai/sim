import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'
import {
  type AccessRequestToolItem,
  createAccessRequestCatalog,
  getAccessItemState,
} from '@/lib/access-requests/targets'
import type { ShareAuthType } from '@/lib/api/contracts/public-shares'
import {
  getAllowedIntegrationsFromEnv,
  isInvitationsDisabled,
  isPublicApiDisabled,
} from '@/lib/core/config/env-flags'
import { findDatabaseQueryError } from '@/lib/core/errors/database-query-error'
import { isRetryableInfrastructureError } from '@/lib/core/errors/retryable-infrastructure'
import { UserFailure } from '@/lib/core/errors/user-failure'
import type { DbOrTx } from '@/lib/db/types'
import type { AccessItem } from '@/lib/permission-groups/access-items'
import {
  isAccessControlAllowlistRow,
  isBlockTypeAccessControlExempt,
} from '@/lib/permission-groups/block-access'
import {
  CAPABILITY_RULES,
  refuseCapability,
  type StaticCapabilityRule,
} from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { BooleanPermissionGroupConfigKey } from '@/lib/permission-groups/features'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  governedSubjectHoldsGrants,
  governedSubjectUserId,
} from '@/lib/permission-groups/governed-subject'
import {
  resolveAccessControlBlockType,
  toAccessControlAllowlist,
} from '@/lib/permission-groups/integration-allowlist'
import { MODEL_VENDORS, type ModelVendorId } from '@/lib/permission-groups/model-vendors'
import { createToolAccessGate } from '@/lib/permission-groups/operation-access'
import {
  getUserPermissionConfig,
  getUserPermissionConfigForOrganization,
  mergeEnvAllowlist,
} from '@/lib/permission-groups/resolve.server'
import { isCustomBlockType } from '@/blocks/custom/build-config'
import { getBlock, getBlockTypesByToolName } from '@/blocks/registry'
import type { ExecutionContext } from '@/executor/types'
import {
  getModelSuccessor,
  getStaticProviderModels,
  isAutoModel,
  PROVIDER_DEFINITIONS,
} from '@/providers/models'
import { getProviderFromModel } from '@/providers/utils'

/**
 * The permission-group resolution layer lives in `resolve.server.ts` because
 * ~24 domain `operations.ts` modules reach it through the authorization funnel,
 * and none of them may pull in this module's provider, block-registry and
 * billing imports. Re-exported here so the surfaces that already read the
 * validators from one place keep doing so.
 */
export {
  getUserPermissionConfig,
  resolveVerifiedUserAccessControlContext,
} from '@/lib/permission-groups/resolve.server'

const logger = createLogger('PermissionCheck')

export class ProviderNotAllowedError extends UserFailure {
  constructor(providerId: string, model: string) {
    super(
      `Provider "${providerId}" is not allowed for model "${model}" based on your permission group settings`
    )
    this.name = 'ProviderNotAllowedError'
  }
}

/** A vendor of non-chat models the group blocks. */
export class ModelVendorNotAllowedError extends UserFailure {
  constructor(vendor: ModelVendorId) {
    const name = MODEL_VENDORS.find(({ id }) => id === vendor)?.name ?? vendor
    super(`${name} is not allowed based on your permission group settings`)
    this.name = 'ModelVendorNotAllowedError'
  }
}

export class ModelNotAllowedError extends UserFailure {
  /** `retiredModel` is the model the block names, when it now runs on `model` as its successor. */
  constructor(model: string, retiredModel?: string) {
    super(
      retiredModel
        ? `Model "${retiredModel}" was retired by its provider and now runs on "${model}", which is not allowed based on your permission group settings`
        : `Model "${model}" is not allowed based on your permission group settings`
    )
    this.name = 'ModelNotAllowedError'
  }
}

export class IntegrationNotAllowedError extends UserFailure {
  constructor(blockType: string, reason?: string) {
    super(
      reason
        ? `Integration "${blockType}" is not allowed: ${reason}`
        : `Integration "${blockType}" is not allowed based on your permission group settings`
    )
    this.name = 'IntegrationNotAllowedError'
  }
}

export class ToolNotAllowedError extends UserFailure {
  constructor(toolId: string) {
    super(`Tool "${toolId}" is not allowed based on your permission group settings`)
    this.name = 'ToolNotAllowedError'
  }
}

export class McpToolsNotAllowedError extends UserFailure {
  constructor() {
    super('MCP tools are not allowed based on your permission group settings')
    this.name = 'McpToolsNotAllowedError'
  }
}

export class CustomToolsNotAllowedError extends UserFailure {
  constructor() {
    super('Custom tools are not allowed based on your permission group settings')
    this.name = 'CustomToolsNotAllowedError'
  }
}

export class SkillsNotAllowedError extends UserFailure {
  constructor() {
    super('Skills are not allowed based on your permission group settings')
    this.name = 'SkillsNotAllowedError'
  }
}

export class InvitationsNotAllowedError extends UserFailure {
  constructor() {
    super('Invitations are not allowed based on your permission group settings')
    this.name = 'InvitationsNotAllowedError'
  }
}

export class PublicApiNotAllowedError extends UserFailure {
  constructor() {
    super('Public API access is not allowed based on your permission group settings')
    this.name = 'PublicApiNotAllowedError'
  }
}

/**
 * Refuses a public file share the caller's permission group withholds — the
 * master switch, and then — when `authType` is given — the auth mode the share
 * would carry. No-op when access control doesn't apply (non-enterprise /
 * disabled), so non-governed organizations are unaffected.
 *
 * Kept as one helper because these two rules are always asked together: a share
 * is refused if the group withholds sharing at all, or if it sanctions sharing
 * but not this way of gating it.
 */
/** permission-group-enforced: file_share.publish — asserted where a share is created, not per operation */
/** permission-group-enforced: file_share.auth_mode — needs the request auth mode, which the funnel never sees */
export async function validatePublicFileSharing(
  userId: string,
  workspaceId: string,
  grants: boolean,
  authType?: ShareAuthType
): Promise<void> {
  const config = await resolvePermissionGroupConfig(userId, workspaceId, undefined, { grants })
  if (!config) {
    return
  }
  if (CAPABILITY_RULES['file_share.publish'].deniedBy(config)) {
    refuseCapability('file_share.publish')
  }
  if (authType && CAPABILITY_RULES['file_share.auth_mode'].deniedBy(config, authType)) {
    logger.warn('File share auth type blocked by permission group', {
      userId,
      workspaceId,
      authType,
    })
    refuseCapability('file_share.auth_mode')
  }
}

/**
 * Refuses a chat deployment auth mode the caller's permission group withholds.
 * No-op when access control doesn't apply (non-enterprise / disabled), so
 * non-governed organizations are unaffected.
 *
 * Callers ask only when the mode actually changes, so a grandfathered mode
 * already saved on a chat survives an edit to some other field. That asymmetry
 * belongs to them — it reads the stored deployment, which this never sees.
 */
/** permission-group-enforced: deploy.chat.auth_mode — needs the request auth mode, which the funnel never sees */
export async function validateChatDeployAuth(
  userId: string,
  workspaceId: string,
  grants: boolean,
  authType: ShareAuthType
): Promise<void> {
  const config = await resolvePermissionGroupConfig(userId, workspaceId, undefined, { grants })
  if (!config) {
    return
  }
  if (CAPABILITY_RULES['deploy.chat.auth_mode'].deniedBy(config, authType)) {
    logger.warn('Chat deploy auth type blocked by permission group', {
      userId,
      workspaceId,
      authType,
    })
    refuseCapability('deploy.chat.auth_mode')
  }
}

const PERMISSION_CONFIG_LOAD_MAX_ATTEMPTS = 3
const PERMISSION_CONFIG_LOAD_RETRY_BACKOFF = { baseMs: 25, maxMs: 100 } as const

/**
 * Loads a permission config, retrying a transient database read failure a bounded number of times.
 * The last failure is rethrown: resolving `null` would turn every gate off.
 */
async function loadPermissionConfig(
  userId: string | null,
  workspaceId: string,
  grants: boolean,
  signal: AbortSignal | undefined
): Promise<PermissionGroupConfig | null> {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted()
    try {
      return await getUserPermissionConfig(userId, workspaceId, { grants })
    } catch (error) {
      signal?.throwIfAborted()
      if (
        attempt >= PERMISSION_CONFIG_LOAD_MAX_ATTEMPTS ||
        !findDatabaseQueryError(error) ||
        !isRetryableInfrastructureError(error)
      ) {
        throw error
      }

      const delayMs = backoffWithJitter(attempt, null, PERMISSION_CONFIG_LOAD_RETRY_BACKOFF)
      logger.warn('Retrying permission config load after database error', {
        workspaceId,
        attempt,
        maxAttempts: PERMISSION_CONFIG_LOAD_MAX_ATTEMPTS,
        delayMs,
        cause: describeError(error),
      })
      await sleep(delayMs)
    }
  }
}

/**
 * Loads the workspace's permission config for the governed subject. The subject is resolved here,
 * not by callers, so every gate counts the same person's grants, and only when they are the person
 * acting ({@link governedSubjectHoldsGrants}). A run with no person behind it, such as a table cell
 * a workspace API key started, is held to the workspace's group and grants. On a run context the
 * in-flight load is memoized per subject, workspace and that choice in the run's
 * `permissionConfigCache`, and a failed load is evicted. A shared load observes only the run's
 * abort signal, so one caller's cancellation cannot fail it for others; an unshared load observes
 * the caller's `signal`.
 */
async function getPermissionConfig(
  actorUserId: string | undefined,
  workspaceId: string | undefined,
  ctx?: ExecutionContext,
  signal?: AbortSignal,
  grantsWithoutRun = false
): Promise<PermissionGroupConfig | null> {
  if (!workspaceId) return mergeEnvAllowlist(null)
  const userId = governedSubjectUserId(actorUserId, ctx) ?? null

  const grants = userId !== null && governedSubjectHoldsGrants(userId, ctx, grantsWithoutRun)
  const cache = ctx?.permissionConfigCache
  if (!cache) {
    return loadPermissionConfig(userId, workspaceId, grants, signal ?? ctx?.abortSignal)
  }

  const key = `${userId ?? ''}:${workspaceId}:${grants ? 'grants' : 'group'}`
  const cached = cache.get(key)
  if (cached) return cached

  const pending = loadPermissionConfig(userId, workspaceId, grants, ctx?.abortSignal)
  cache.set(key, pending)
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key)
  })
  return pending
}

/**
 * Returns true when `model` appears in the group's model denylist. Comparison is
 * case-insensitive to match the normalization applied by `getProviderFromModel`.
 */
function isModelDenied(config: PermissionGroupConfig, model: string): boolean {
  if (!config.deniedModels || config.deniedModels.length === 0) {
    return false
  }
  const normalized = model.toLowerCase()
  return config.deniedModels.some((denied) => denied.toLowerCase() === normalized)
}

/** Who a check is about, for its log line and the wording of its refusal; never for the decision. */
interface PermissionSubject {
  userId: string | undefined
  workspaceId: string | undefined
  /** A workspace call no person is acting in, so only the workspace's own grants count. */
  automated: boolean
}

/**
 * Whether a workspace grant could lift `item` here: the group withholds neither it nor a
 * prerequisite from requests, and the grant catalog offers it. That catalog
 * (`loadAccessRequestRegistryCatalog`) reads the database, so the parts that rule out an item a run
 * can name are repeated here from memory: custom blocks, retired and discovered models, and tools
 * that do not belong to exactly one integration. It words a refusal and decides nothing, so it must
 * not throw: that would replace the refusal.
 */
function canBeGranted(item: AccessItem, config: PermissionGroupConfig): boolean {
  if (item.kind === 'integration' && isCustomBlockType(item.id)) return false
  if (item.kind === 'model') {
    const id = item.id.toLowerCase()
    const model = Object.keys(PROVIDER_DEFINITIONS)
      .flatMap(getStaticProviderModels)
      .find((candidate) => candidate.id.toLowerCase() === id)
    if (!model || model.sunset?.status === 'deprecated') return false
  }
  const tools: AccessRequestToolItem[] = []
  if (item.kind === 'tool') {
    const owners = getBlockTypesByToolName(item.id).filter(
      (type) =>
        isAccessControlAllowlistRow(type) && getBlock(type)?.tools?.access?.includes(item.id)
    )
    if (owners.length !== 1) return false
    tools.push({ id: item.id, label: item.id, integrationId: owners[0] })
  }
  const catalog = createAccessRequestCatalog({
    integrations: [],
    providers: [],
    models: [],
    tools,
    knowledgeConnectors: [],
    unavailableFeatures: [],
  })
  return getAccessItemState(item, config, catalog) === 'requestable'
}

/**
 * Adds to `error`, when no person is acting, that the workspace needs the grant: whoever reads it
 * may hold the item themselves. Left out when no grant could give the item.
 */
function refusal(
  error: UserFailure,
  item: AccessItem,
  config: PermissionGroupConfig,
  subject: PermissionSubject
): UserFailure {
  if (subject.automated && canBeGranted(item, config))
    error.message += `. Automated runs don't use personal grants. Ask an admin to grant this to the workspace.`
  return error
}

/** The subject of a run's check. Without a run nothing says who is acting, so it is not automated. */
function runSubject(
  actorUserId: string | undefined,
  workspaceId: string | undefined,
  ctx: ExecutionContext | undefined
): PermissionSubject {
  const userId = governedSubjectUserId(actorUserId, ctx)
  return {
    userId,
    workspaceId,
    automated:
      ctx !== undefined &&
      workspaceId !== undefined &&
      !(userId && governedSubjectHoldsGrants(userId, ctx, false)),
  }
}

/**
 * Refuses `model` when the config withholds its provider or names it outright.
 *
 * Takes a loaded config rather than loading one, so the single-gate entry point
 * and {@link assertPermissionsAllowed} share one copy of the decision. Two
 * copies is how an allowlist stops matching in one of them.
 */
function assertModelAllowed(
  config: PermissionGroupConfig,
  model: string,
  subject: PermissionSubject,
  runsOn: string | null = getModelSuccessor(model) ?? null
): void {
  /**
   * sim-auto has no provider to allowlist: the model router gates every pool candidate
   * through this check before it resolves to one. Naming it outright still refuses it.
   */
  if (config.allowedModelProviders !== null && !isAutoModel(model)) {
    const providerId = getProviderFromModel(model)

    if (!config.allowedModelProviders.includes(providerId)) {
      logger.warn('Model provider blocked by permission group', { ...subject, model, providerId })
      throw refusal(
        new ProviderNotAllowedError(providerId, model),
        { kind: 'provider', id: providerId },
        config,
        subject
      )
    }
  }

  if (isModelDenied(config, model)) {
    logger.warn('Model blocked by permission group', { ...subject, model })
    throw refusal(new ModelNotAllowedError(model), { kind: 'model', id: model }, config, subject)
  }

  /**
   * A retired model runs on its successor, so the successor is what the policy has to
   * allow. It shares the retired model's provider, so the provider check above covers it.
   */
  if (runsOn && isModelDenied(config, runsOn)) {
    logger.warn('Successor of a retired model blocked by permission group', {
      ...subject,
      model: runsOn,
      retiredModel: model,
    })
    throw refusal(
      new ModelNotAllowedError(runsOn, model),
      { kind: 'model', id: runsOn },
      config,
      subject
    )
  }
}

/**
 * Refuses `blockType` when the config's integration allowlist does not name it.
 *
 * Shared with {@link assertPermissionsAllowed} for the reason
 * {@link assertModelAllowed} is. Callers screen out exempt block types first —
 * the exemption also decides whether they need a config at all.
 */
function assertBlockTypeAllowed(
  config: PermissionGroupConfig,
  blockType: string,
  subject: PermissionSubject
): void {
  if (isBlockTypeAllowedBy(config, blockType)) {
    return
  }

  const allowlistType = resolveAccessControlBlockType(blockType.toLowerCase())
  const envAllowlist = toAccessControlAllowlist(getAllowedIntegrationsFromEnv())
  const blockedByEnv = envAllowlist !== null && !envAllowlist.has(allowlistType)
  logger.warn(
    blockedByEnv
      ? 'Integration blocked by env allowlist'
      : 'Integration blocked by permission group',
    { ...subject, blockType }
  )
  if (blockedByEnv)
    throw new IntegrationNotAllowedError(blockType, 'blocked by server ALLOWED_INTEGRATIONS policy')
  throw refusal(
    new IntegrationNotAllowedError(blockType),
    { kind: 'integration', id: allowlistType },
    config,
    subject
  )
}

function isBlockTypeAllowedBy(config: PermissionGroupConfig, blockType: string): boolean {
  if (config.allowedIntegrations === null) {
    return true
  }

  /**
   * A superseded version is judged as its successor, so an allowlist naming the
   * current block covers every retired version of the same integration. The
   * editor only offers current ids, so without this an admin could not deny a
   * legacy block even knowing it existed.
   *
   * Lowercased *before* resolving, not after: registry keys are lowercase, so
   * `getBlock('Slack')` misses and the successor lookup answers `Slack` — which
   * then compares as `slack` against an allowlist holding `slack_v2` and
   * refuses a block both policies allow. `blockType` reaches here from
   * persisted workflow state and from an agent block's `tool.type`, neither of
   * which is case-normalized upstream. `toAccessControlAllowlist` normalizes
   * the policy side the same way.
   */
  const allowlistType = resolveAccessControlBlockType(blockType.toLowerCase())
  return toAccessControlAllowlist(config.allowedIntegrations)?.has(allowlistType) === true
}

/**
 * Refuses a tool run with no block of its own when the allowlist admits none of the blocks that
 * expose it. Any one admitted owner is enough, since permitting it already grants the access;
 * exempt owners grant nothing, since an exempt retired block would otherwise admit a tool a live
 * integration shares with it. A tool only exempt blocks expose is governed by none.
 */
function assertToolOwnersAllowed(
  config: PermissionGroupConfig,
  ownerBlockTypes: readonly string[],
  subject: PermissionSubject
): void {
  const governed = ownerBlockTypes.filter((type) => !isBlockTypeAccessControlExempt(type))
  if (governed.length === 0 || governed.some((type) => isBlockTypeAllowedBy(config, type))) {
    return
  }
  assertBlockTypeAllowed(config, resolveAccessControlBlockType(governed[0]), subject)
}

/**
 * `runsOn` is the model the call runs in place of a retired `model`, judged as well; it defaults
 * to the catalog successor. A caller that keeps the retired model (Pi, when its catalog lacks the
 * successor) passes null, so an unused successor cannot block it.
 */
export async function validateModelProvider(
  userId: string | undefined,
  workspaceId: string | undefined,
  model: string,
  ctx?: ExecutionContext,
  runsOn: string | null = getModelSuccessor(model) ?? null
): Promise<void> {
  if (!workspaceId) return

  const config = await getPermissionConfig(userId, workspaceId, ctx)
  if (!config) {
    return
  }

  assertModelAllowed(config, model, runSubject(userId, workspaceId, ctx), runsOn)
}

export async function validateBlockType(
  userId: string | undefined,
  workspaceId: string | undefined,
  blockType: string,
  ctx?: ExecutionContext,
  grantsWithoutRun = false
): Promise<void> {
  if (isBlockTypeAccessControlExempt(blockType)) {
    return
  }

  const config = workspaceId
    ? await getPermissionConfig(userId, workspaceId, ctx, undefined, grantsWithoutRun)
    : mergeEnvAllowlist(null)

  if (!config) {
    return
  }

  assertBlockTypeAllowed(config, blockType, runSubject(userId, workspaceId, ctx))
}

const INVITATIONS_RULE = CAPABILITY_RULES['invitations.send']

/**
 * Validates if the user is allowed to send invitations. Pass one of:
 *  - `workspaceId` — workspace-scoped invite: block when the user's governing group (explicit or
 *    org default) for the workspace's organization has `disableInvitations`.
 *  - `organizationId` — organization-level invite (no specific workspace target): block when the
 *    user's group in that organization (explicit or the org default) has `disableInvitations`.
 *  - neither — only the global feature flag is checked.
 */
/** permission-group-enforced: invitations.send — organization-scoped, so it resolves the default group rather than a workspace one */
export async function validateInvitationsAllowed(
  userId: string | undefined,
  grants: boolean,
  scope: string | { workspaceId?: string; organizationId?: string } = {},
  executor?: DbOrTx
): Promise<void> {
  if (isInvitationsDisabled) {
    logger.warn('Invitations blocked by feature flag')
    throw new InvitationsNotAllowedError()
  }

  if (!userId) {
    return
  }

  const { workspaceId, organizationId } =
    typeof scope === 'string' ? { workspaceId: scope, organizationId: undefined } : scope

  if (workspaceId) {
    const config = await resolvePermissionGroupConfig(
      userId,
      workspaceId,
      undefined,
      { grants },
      executor
    )
    if (config && INVITATIONS_RULE.deniedBy(config)) {
      logger.warn('Invitations blocked by permission group', { userId, workspaceId })
      throw new InvitationsNotAllowedError()
    }
    return
  }

  if (organizationId) {
    const config = await getUserPermissionConfigForOrganization(
      organizationId,
      grants ? userId : null,
      executor
    )
    if (config && INVITATIONS_RULE.deniedBy(config)) {
      logger.warn('Invitations blocked by permission group (organization-wide)', {
        userId,
        organizationId,
      })
      throw new InvitationsNotAllowedError()
    }
  }
}

/**
 * Validates if the user is allowed to enable public API access on the given
 * workspace. Also checks the global feature flag. When `workspaceId` is
 * omitted only the feature-flag check runs (no permission-group gate).
 *
 * `grants` is true only when `userId` is the person enabling it. An anonymous public call is
 * gated on the workspace's billed account, which stands in for nobody, so only the workspace's
 * grants count.
 */
/** permission-group-enforced: public_api.use — gates the public execution surface, which has no workspace operation */
export async function validatePublicApiAllowed(
  userId: string | undefined,
  workspaceId: string | undefined,
  options: { grants: boolean }
): Promise<void> {
  if (isPublicApiDisabled) {
    logger.warn('Public API blocked by feature flag')
    throw new PublicApiNotAllowedError()
  }

  if (!workspaceId) return

  const config = await resolvePermissionGroupConfig(userId ?? null, workspaceId, undefined, {
    grants: userId !== undefined && options.grants,
  })

  if (!config) {
    return
  }

  if (CAPABILITY_RULES['public_api.use'].deniedBy(config)) {
    logger.warn('Public API blocked by permission group', { userId, workspaceId })
    throw new PublicApiNotAllowedError()
  }
}

type ToolKind = 'mcp' | 'custom' | 'skill'

/**
 * What each tool kind is gated on. The decision reads
 * {@link CAPABILITY_RULES}, so a renamed config key breaks the build here
 * rather than silently ceasing to deny anything.
 *
 * These keep their own error classes rather than raising the funnel's
 * capability refusal: they surface inside a run, where the executor reports
 * them as the failing block's error, and `lib/mcp` branches on
 * {@link McpToolsNotAllowedError} by identity.
 */
const TOOL_KIND_GATES = {
  mcp: {
    rule: CAPABILITY_RULES['mcp_tools.use'],
    configKey: 'disableMcpTools',
    error: McpToolsNotAllowedError,
    blocked: 'MCP tools blocked by permission group',
  },
  custom: {
    rule: CAPABILITY_RULES['custom_tools.use'],
    configKey: 'disableCustomTools',
    error: CustomToolsNotAllowedError,
    blocked: 'Custom tools blocked by permission group',
  },
  skill: {
    rule: CAPABILITY_RULES['skills.use'],
    configKey: 'disableSkills',
    error: SkillsNotAllowedError,
    blocked: 'Skills blocked by permission group',
  },
} as const satisfies Record<
  ToolKind,
  {
    rule: StaticCapabilityRule
    configKey: BooleanPermissionGroupConfigKey
    error: new () => UserFailure
    blocked: string
  }
>

/**
 * Whose access grants count. A run decides from its context; a caller with no run states it, true
 * only when its own principal is the subject ({@link principalHoldsGrants}), so no caller can leave
 * it unsaid.
 */
type PermissionGrantAuthority =
  { ctx: ExecutionContext; grants?: never } | { ctx?: never; grants: boolean }

type PermissionAssertion = PermissionGrantAuthority & {
  userId: string | undefined
  workspaceId: string | undefined
  /**
   * Governs a call with no workspace: the organization's default group decides, as it does for
   * the organization's catalogs. Ignored when `workspaceId` is set.
   */
  organizationId?: string
  model?: string
  blockType?: string
  /**
   * The block types that expose `toolId`, for a caller with no block of its own (Chat, a direct
   * API call). The integration allowlist must admit one of them, as it must admit `blockType`.
   */
  toolOwnerBlockTypes?: readonly string[]
  /**
   * Concrete tool ID being executed (e.g. `slack_canvas`). Checked against the
   * group's `deniedTools` denylist so an admin can allow an integration but deny
   * specific operations within it. Pass the normalized tool id.
   */
  toolId?: string
  toolKind?: ToolKind
  /** The non-chat model vendor the call sends data to. */
  modelVendor?: ModelVendorId
  /** Caller cancellation, observed while loading a config that is not shared through a run cache. */
  signal?: AbortSignal
}

/**
 * The organization's permission config for a call with no workspace. The loader takes no signal,
 * so a cancelled caller is honored once it returns; this load is never shared with another caller.
 */
async function loadOrganizationPermissionConfig(
  organizationId: string,
  userId: string | null,
  signal: AbortSignal | undefined
) {
  const config = await getUserPermissionConfigForOrganization(organizationId, userId)
  signal?.throwIfAborted()
  return config
}

/**
 * Unified entry point for workspace-scoped access control. Loads the user's
 * permission config for `workspaceId` once and runs every applicable gate
 * (model provider, block type, tool id, tool kind) against it, throwing the
 * granular error classes on the first mismatch.
 *
 * This decides what a *run* may do, which is not what the authorization funnel
 * decides: the funnel refuses an operation up front, while a run reaches here
 * once per block, model and tool it actually touches. A run with no acting person is held to the
 * workspace's group and grants.
 */
/** permission-group-enforced: mcp_tools.use — gates tool invocation during a run, not an operation */
/** permission-group-enforced: custom_tools.use — gates tool invocation during a run, not an operation */
/** permission-group-enforced: skills.use — gates skill loading during a run, not an operation */
export async function assertPermissionsAllowed(req: PermissionAssertion): Promise<void> {
  const {
    workspaceId,
    organizationId,
    model,
    blockType,
    toolOwnerBlockTypes,
    toolId,
    toolKind,
    modelVendor,
    ctx,
    signal,
    grants,
  } = req
  const userId = governedSubjectUserId(req.userId, ctx)

  const blockTypeExempt = blockType ? isBlockTypeAccessControlExempt(blockType) : false

  if (blockTypeExempt && !model && !toolKind && !toolId && !modelVendor && !toolOwnerBlockTypes) {
    return
  }

  const config = workspaceId
    ? await getPermissionConfig(req.userId, workspaceId, ctx, signal, grants)
    : organizationId
      ? await loadOrganizationPermissionConfig(
          organizationId,
          userId && governedSubjectHoldsGrants(userId, ctx, grants ?? false) ? userId : null,
          signal
        )
      : mergeEnvAllowlist(null)

  /** A caller with no run says whether a person is acting, so `grants: false` is automated too. */
  const subject = ctx
    ? runSubject(req.userId, workspaceId, ctx)
    : { userId, workspaceId, automated: workspaceId !== undefined && !grants }

  if (model && config) {
    assertModelAllowed(config, model, subject)
  }

  if (modelVendor && config?.deniedModelVendors.includes(modelVendor)) {
    logger.warn('Model vendor blocked by permission group', { ...subject, modelVendor })
    throw refusal(
      new ModelVendorNotAllowedError(modelVendor),
      { kind: 'provider', id: modelVendor },
      config,
      subject
    )
  }

  if (blockType && !blockTypeExempt && config) {
    assertBlockTypeAllowed(config, blockType, subject)
  }

  if (toolOwnerBlockTypes && config) {
    assertToolOwnersAllowed(config, toolOwnerBlockTypes, subject)
  }

  if (toolId && config && !createToolAccessGate(config.deniedTools)(toolId)) {
    logger.warn('Tool blocked by permission group', { ...subject, toolId })
    throw refusal(new ToolNotAllowedError(toolId), { kind: 'tool', id: toolId }, config, subject)
  }

  if (toolKind && config) {
    const gate = TOOL_KIND_GATES[toolKind]
    if (gate.rule.deniedBy(config)) {
      logger.warn(gate.blocked, subject)
      throw refusal(
        new gate.error(),
        { kind: 'feature', configKey: gate.configKey },
        config,
        subject
      )
    }
  }
}
