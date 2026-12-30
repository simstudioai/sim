import {
  type BooleanPermissionGroupConfigKey,
  PLATFORM_FEATURES,
} from '@/lib/permission-groups/features'
import { FILE_SHARE_AUTH_TYPES, type PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  resolveAccessControlBlockType,
  toAccessControlAllowlist,
} from '@/lib/permission-groups/integration-allowlist'
import { asModelVendorId } from '@/lib/permission-groups/model-vendors'
import {
  isCommandLineAppId,
  isOAuthAppId,
  isOAuthAppOrigin,
} from '@/lib/permission-groups/oauth-apps'
import { getBlockDisplay } from '@/blocks/display'

/**
 * One setting a permission group restricts, as an access request asks for it or a grant gives it:
 * a feature, an entry of an allowlist or denylist, Search API, or an OAuth app.
 *
 * Every item is decided by exactly one config value, and {@link liftAccessItem} changes exactly
 * that value. Prerequisites, such as the provider a model needs, are items of their own.
 */
export type AccessItem =
  | { kind: 'feature'; configKey: BooleanPermissionGroupConfigKey }
  | { kind: 'integration' | 'provider' | 'model' | 'tool' | 'knowledge_connector'; id: string }
  | { kind: 'file_share_auth' | 'chat_deploy_auth'; id: (typeof FILE_SHARE_AUTH_TYPES)[number] }
  | { kind: 'api'; id: 'search' }
  | { kind: 'oauth_app'; id: string }

const FEATURE_KEYS = new Set<string>(PLATFORM_FEATURES.map(({ configKey }) => configKey))
const ID_KINDS = new Set(['integration', 'provider', 'model', 'tool', 'knowledge_connector'])
const AUTH_KINDS = new Set(['file_share_auth', 'chat_deploy_auth'])

/** `kind:id`, the stable key an access request, a grant and `deniedAccessRequests` all store. */
export function formatAccessKey(kind: string, id: string): string {
  return `${kind}:${encodeURIComponent(id)}`
}

export function accessItemKey(item: AccessItem): string {
  return formatAccessKey(item.kind, item.kind === 'feature' ? item.configKey : item.id)
}

/** The item a canonical key names, or null for a key no current item has. */
export function parseAccessItemKey(key: string): AccessItem | null {
  const separator = key.indexOf(':')
  if (separator <= 0) return null
  const kind = key.slice(0, separator)
  let id: string
  try {
    id = decodeURIComponent(key.slice(separator + 1))
  } catch {
    return null
  }
  if (!id) return null
  const item = toAccessItem(kind, id)
  return item && accessItemKey(item) === key ? item : null
}

function toAccessItem(kind: string, id: string): AccessItem | null {
  if (kind === 'feature')
    return FEATURE_KEYS.has(id) ? { kind, configKey: id as BooleanPermissionGroupConfigKey } : null
  if (ID_KINDS.has(kind)) return { kind: kind as 'integration', id }
  if (AUTH_KINDS.has(kind)) {
    const authType = FILE_SHARE_AUTH_TYPES.find((type) => type === id)
    return authType ? { kind: kind as 'file_share_auth', id: authType } : null
  }
  if (kind === 'api') return id === 'search' ? { kind, id } : null
  if (kind === 'oauth_app') return isOAuthAppId(id) || isOAuthAppOrigin(id) ? { kind, id } : null
  return null
}

/**
 * Whether two items are the same setting: the same kind, and the same id in the vocabulary the
 * gates compare (integrations by canonical block type, models without regard to case).
 */
export function isSameAccessItem(left: AccessItem, right: AccessItem): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'feature' || right.kind === 'feature')
    return left.kind === 'feature' && right.kind === 'feature' && left.configKey === right.configKey
  if (left.kind === 'integration')
    return normalizeAccessIntegrationId(left.id) === normalizeAccessIntegrationId(right.id)
  if (left.kind === 'model') return left.id.toLowerCase() === right.id.toLowerCase()
  return left.id === right.id
}

/** Whether `config` withholds `item` from requests, however its `deniedAccessRequests` key is written. */
export function isWithheldFromRequests(item: AccessItem, config: PermissionGroupConfig): boolean {
  return config.deniedAccessRequests.some((key) => {
    const denied = parseAccessItemKey(key)
    return denied !== null && isSameAccessItem(denied, item)
  })
}

/** The vocabulary integration allowlists compare: lower case, retired block types as successors. */
export function normalizeAccessIntegrationId(id: string): string {
  return resolveAccessControlBlockType(id.toLowerCase()).toLowerCase()
}

/**
 * Whether an item exists for runs with no person behind them: a trigger block, such as Schedule,
 * or the public API. No such run counts anybody's own grants, so only a workspace grant gives it.
 */
export function isForAutomatedRunsOnly(item: AccessItem): boolean {
  if (item.kind === 'feature') return item.configKey === 'disablePublicApi'
  return (
    item.kind === 'integration' &&
    getBlockDisplay(normalizeAccessIntegrationId(item.id))?.category === 'triggers'
  )
}

function allowlistOmits(allowed: readonly string[] | null, member: string): boolean {
  return allowed !== null && !allowed.includes(member)
}

/**
 * Whether denied-model entry `denied` names `model`: the same id in any case, as the server's
 * model gate compares them. A bare id never covers an `ollama/` id, or the reverse, since lifting
 * one must never lift a different model.
 */
function deniedModelCovers(denied: string, model: string): boolean {
  return denied.toLowerCase() === model.toLowerCase()
}

/** Whether `config` withholds `item` itself, its prerequisites aside. */
export function isAccessItemRestricted(item: AccessItem, config: PermissionGroupConfig): boolean {
  switch (item.kind) {
    case 'feature':
      return config[item.configKey]
    case 'integration': {
      if (config.allowedIntegrations === null) return false
      const integration = normalizeAccessIntegrationId(item.id)
      return !config.allowedIntegrations.some(
        (id) => normalizeAccessIntegrationId(id) === integration
      )
    }
    case 'provider': {
      const vendor = asModelVendorId(item.id)
      if (vendor) return config.deniedModelVendors.includes(vendor)
      return allowlistOmits(config.allowedModelProviders, item.id)
    }
    case 'model':
      return config.deniedModels.some((id) => deniedModelCovers(id, item.id))
    case 'tool':
      return config.deniedTools.includes(item.id)
    case 'knowledge_connector':
      return allowlistOmits(config.allowedKnowledgeConnectors, item.id)
    case 'file_share_auth':
      return allowlistOmits(config.allowedFileShareAuthTypes, item.id)
    case 'chat_deploy_auth':
      return allowlistOmits(config.allowedChatDeployAuthTypes, item.id)
    case 'api':
      return !config.allowSearchApi
    case 'oauth_app':
      /** `command-line` allows every command-line app, as the client check reads it. */
      return (
        allowlistOmits(config.allowedOAuthApps, item.id) &&
        !(isCommandLineAppId(item.id) && config.allowedOAuthApps?.includes('command-line'))
      )
  }
}

function allowMember<T extends string>(allowed: T[] | null, member: T): T[] | null {
  return allowed === null || allowed.includes(member) ? allowed : [...allowed, member]
}

/**
 * Lifts exactly `item`'s own restriction in `config`, in place: a feature turns its restriction
 * off, an allowlist gains the item (`null` already allows everything), a denylist loses it.
 * Prerequisites are never lifted here; callers lift each as an item of its own.
 */
export function liftAccessItem(config: PermissionGroupConfig, item: AccessItem): void {
  switch (item.kind) {
    case 'feature':
      config[item.configKey] = false
      return
    case 'integration': {
      const allowed = toAccessControlAllowlist(config.allowedIntegrations)
      const canonical = normalizeAccessIntegrationId(item.id)
      if (allowed !== null && !allowed.has(canonical))
        config.allowedIntegrations = [...allowed, canonical]
      return
    }
    case 'provider': {
      const vendor = asModelVendorId(item.id)
      if (vendor)
        config.deniedModelVendors = config.deniedModelVendors.filter((id) => id !== vendor)
      else config.allowedModelProviders = allowMember(config.allowedModelProviders, item.id)
      return
    }
    case 'model':
      config.deniedModels = config.deniedModels.filter((id) => !deniedModelCovers(id, item.id))
      return
    case 'tool':
      config.deniedTools = config.deniedTools.filter((id) => id !== item.id)
      return
    case 'knowledge_connector':
      config.allowedKnowledgeConnectors = allowMember(config.allowedKnowledgeConnectors, item.id)
      return
    case 'file_share_auth':
      config.allowedFileShareAuthTypes = allowMember(config.allowedFileShareAuthTypes, item.id)
      return
    case 'chat_deploy_auth':
      config.allowedChatDeployAuthTypes = allowMember(config.allowedChatDeployAuthTypes, item.id)
      return
    case 'api':
      config.allowSearchApi = true
      return
    case 'oauth_app':
      config.allowedOAuthApps = allowMember(config.allowedOAuthApps, item.id)
      return
  }
}

/** The config key whose value decides `item`. */
export function accessItemConfigKey(item: AccessItem): keyof PermissionGroupConfig {
  switch (item.kind) {
    case 'feature':
      return item.configKey
    case 'integration':
      return 'allowedIntegrations'
    case 'provider':
      return asModelVendorId(item.id) ? 'deniedModelVendors' : 'allowedModelProviders'
    case 'model':
      return 'deniedModels'
    case 'tool':
      return 'deniedTools'
    case 'knowledge_connector':
      return 'allowedKnowledgeConnectors'
    case 'file_share_auth':
      return 'allowedFileShareAuthTypes'
    case 'chat_deploy_auth':
      return 'allowedChatDeployAuthTypes'
    case 'api':
      return 'allowSearchApi'
    case 'oauth_app':
      return 'allowedOAuthApps'
  }
}
