/**
 * Server-only MCP config resolution utilities.
 * This file contains functions that require server-side dependencies (database access).
 * Do NOT import this file in client components.
 */

import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { omit } from '@sim/utils/object'
import { pick } from 'es-toolkit'
import {
  type EnvironmentResolutionSnapshot,
  getEffectiveEnvironmentSnapshot,
  loadWorkspaceSecretGrant,
  toWorkspaceOnlySnapshot,
} from '@/lib/environment/utils'
import {
  type AuthoredMcpServerConfig,
  type McpCredentialIdentity,
  McpMissingEnvVarsError,
} from '@/lib/mcp/types'
import { recordSecretUsage } from '@/lib/secrets/usage/record'
import { createEnvVarPattern, resolveEnvVarReferences } from '@/executor/utils/reference-validation'
import {
  createIncompleteResolvedSecretTraceRegistry,
  createResolvedSecretTraceRegistry,
  type ResolvedSecretTraceProvenanceV1,
  type ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('McpResolveConfig')

export interface ResolveMcpConfigOptions {
  /** If true, throws an error when env vars are missing. Default: true */
  strict?: boolean
  onResolvedSecretTraceProvenance?: (provenance: ResolvedSecretTraceProvenanceV1) => void
}

/**
 * The secrets `config` may resolve for `identity`: only ones its author may use too.
 *
 * Any member with write access can point a server at their own host and name a secret in its
 * headers, so whoever set them must not receive, through the people who open the server, a secret
 * they could not read themselves. Personal secrets therefore reach only a server their owner set up.
 * A server a workspace API key set up has no author to check and uses workspace secrets.
 */
async function loadMcpEnvironment(
  config: AuthoredMcpServerConfig,
  { userId, workspaceSecretsOnly }: McpCredentialIdentity,
  workspaceId: string | undefined
): Promise<EnvironmentResolutionSnapshot> {
  const { configuredBy } = config
  if (configuredBy === userId) {
    const snapshot = await getEffectiveEnvironmentSnapshot(userId, workspaceId)
    return workspaceSecretsOnly ? toWorkspaceOnlySnapshot(snapshot) : snapshot
  }
  const [snapshot, authorMayUse] = await Promise.all([
    getEffectiveEnvironmentSnapshot(userId, workspaceId),
    configuredBy !== null && workspaceId && referencesVariables(config)
      ? loadWorkspaceSecretGrant(configuredBy, workspaceId)
      : undefined,
  ])
  if (!authorMayUse) return toWorkspaceOnlySnapshot(snapshot)
  const usable = Object.keys(snapshot.workspaceEncrypted).filter(authorMayUse)
  return toWorkspaceOnlySnapshot({
    ...snapshot,
    workspaceEncrypted: pick(snapshot.workspaceEncrypted, usable),
    workspaceDecrypted: pick(snapshot.workspaceDecrypted, usable),
    workspaceUnredactedKeys: snapshot.workspaceUnredactedKeys.filter(authorMayUse),
  })
}

function templatedValues(config: AuthoredMcpServerConfig): string[] {
  return [config.url, ...Object.values(config.headers ?? {})].filter(
    (value): value is string => typeof value === 'string'
  )
}

function referencesVariables(config: AuthoredMcpServerConfig): boolean {
  return templatedValues(config).some((value) => createEnvVarPattern().test(value))
}

/**
 * Resolve environment variables in MCP server config (url, headers).
 * Shared utility used by both MCP service and test-connection endpoint.
 *
 * @param config - MCP server config with potential {{ENV_VAR}} patterns, and who set them
 * @param identity - Whose environment variables to use, and whether their personal ones count
 * @param workspaceId - Workspace ID for workspace-specific env vars
 * @param options - Resolution options (strict mode throws on missing vars)
 * @returns Resolved config with env vars replaced
 */
export async function resolveMcpConfigEnvVars(
  config: AuthoredMcpServerConfig,
  identity: McpCredentialIdentity,
  workspaceId?: string,
  options: ResolveMcpConfigOptions = {}
): Promise<{
  config: AuthoredMcpServerConfig
  missingVars: string[]
  resolvedSecretTraceProvenance: ResolvedSecretTraceProvenanceV1
}> {
  const { userId } = identity
  const { strict = true } = options
  const allMissingVars: string[] = []
  const scope = { userId, ...(workspaceId ? { workspaceId } : {}) }

  let env: EnvironmentResolutionSnapshot
  try {
    env = await loadMcpEnvironment(config, identity, workspaceId)
  } catch (error) {
    logger.error('Failed to fetch environment variables for MCP config:', error)
    const resolvedSecretTraceRegistry = createIncompleteResolvedSecretTraceRegistry(scope)
    const provenance = resolvedSecretTraceRegistry.exportProvenance()
    options.onResolvedSecretTraceProvenance?.(provenance)
    return {
      config,
      missingVars: [],
      resolvedSecretTraceProvenance: provenance,
    }
  }
  const envVars = { ...env.personalDecrypted, ...env.workspaceDecrypted }

  let resolvedSecretTraceRegistry: ResolvedSecretTraceRegistry
  try {
    resolvedSecretTraceRegistry = await createResolvedSecretTraceRegistry({
      personalEncrypted: env.personalEncrypted,
      workspaceEncrypted: env.workspaceEncrypted,
      personalDecrypted: env.personalDecrypted,
      workspaceDecrypted: env.workspaceDecrypted,
      decryptionFailures: env.decryptionFailures,
      personalOwners: env.personalOwners,
      workspaceUnredactedKeys: env.workspaceUnredactedKeys,
      scope,
    })
  } catch (error) {
    logger.warn('Failed to build MCP trace secret catalog; provenance will be incomplete', {
      error: getErrorMessage(error),
    })
    resolvedSecretTraceRegistry = createIncompleteResolvedSecretTraceRegistry(scope)
  }

  const resolveValue = (value: string): string => {
    const missingVars: string[] = []
    const resolved = resolveEnvVarReferences(value, envVars, {
      missingKeys: missingVars,
      onResolved: (name, resolvedValue) => {
        resolvedSecretTraceRegistry.recordResolved(name, resolvedValue)
      },
    }) as string
    allMissingVars.push(...missingVars)
    return resolved
  }

  const resolvedConfig = { ...config }

  if (resolvedConfig.url) {
    resolvedConfig.url = resolveValue(resolvedConfig.url)
  }

  if (resolvedConfig.headers) {
    const resolvedHeaders: Record<string, string> = {}
    for (const [key, value] of Object.entries(resolvedConfig.headers)) {
      resolvedHeaders[key] = resolveValue(value)
    }
    resolvedConfig.headers = resolvedHeaders
  }

  const resolvedSecretTraceProvenance = resolvedSecretTraceRegistry.exportProvenance()
  options.onResolvedSecretTraceProvenance?.(resolvedSecretTraceProvenance)

  if (allMissingVars.length > 0) {
    const uniqueMissing = Array.from(new Set(allMissingVars))

    if (strict) {
      throw new McpMissingEnvVarsError(uniqueMissing, config, identity)
    }
    uniqueMissing.forEach((envKey) => {
      logger.warn(`Environment variable "${envKey}" not found in MCP config`)
    })
  }

  /**
   * MCP server config resolves outside any workflow run, so no execution completion will
   * record it. Without this a secret used only to reach an MCP server reads as never used.
   */
  if (workspaceId) {
    recordSecretUsage(resolvedSecretTraceRegistry.getResolvedSecretUsage(), {
      workspaceId,
      source: 'mcp',
      actorUserId: userId,
      trigger: 'mcp',
    })
  }

  return {
    config: resolvedConfig,
    missingVars: allMissingVars,
    resolvedSecretTraceProvenance,
  }
}

/**
 * The variables `config` references (url, headers) that `identity` has no value for in this
 * workspace. Read-only: it records no secret usage, so it can check whether a requester can
 * authenticate to a server before anything connects.
 */
export async function findMissingMcpConfigEnvVars(
  config: AuthoredMcpServerConfig,
  identity: McpCredentialIdentity,
  workspaceId?: string
): Promise<string[]> {
  if (!referencesVariables(config)) return []
  const env = await loadMcpEnvironment(config, identity, workspaceId)
  const merged = { ...env.personalDecrypted, ...env.workspaceDecrypted }
  /**
   * A value that failed to decrypt arrives as '' and is named in `decryptionFailures`; an
   * intentionally empty one is only ''. The list does not say which slice failed, so a key
   * counts as failed only when its effective value is also empty. The one ambiguity left, an
   * intentionally empty workspace value over a personal one that failed, counts as missing,
   * so best-effort discovery skips rather than connects.
   */
  const failed = new Set(env.decryptionFailures)
  const envVars = omit(
    merged,
    Object.keys(merged).filter((key) => failed.has(key) && merged[key] === '')
  )
  const missingKeys: string[] = []
  for (const value of templatedValues(config))
    resolveEnvVarReferences(value, envVars, { missingKeys })
  return [...new Set(missingKeys)]
}
