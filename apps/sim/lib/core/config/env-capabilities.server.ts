/**
 * Binds the pure capability definitions to the application's validated server environment.
 *
 * @packageDocumentation
 */

import {
  ASYNC_JOBS_CAPABILITY,
  type ConfiguredOAuthClient,
  type FallbackCapabilityDefinition,
  inspectCapability,
  inspectOAuthClientCapability,
  type OAuthClientCapabilityField,
  type OAuthClientCapabilityId,
  requireCapability,
  requireOAuthClientCapability,
  SANDBOX_CAPABILITY,
  STORAGE_CAPABILITY,
  type WireFallbackOptions,
  wireFallback,
} from '@sim/deployment-config/env-capabilities'
import { createLogger } from '@sim/logger'
import { env } from '@/lib/core/config/env'
import { SELF_HOSTED_SANDBOX_DOCS_URL } from '@/lib/execution/remote-sandbox/docs'

const logger = createLogger('EnvCapabilities')

export function getConfiguredStorageProviderId() {
  return requireCapability(STORAGE_CAPABILITY, env).providerId
}

/**
 * Selects the sandbox adapter without requiring a Function-specific base image.
 * Each adapter validates the API key and image required by the requested sandbox
 * kind when it creates that sandbox.
 */
export function getSelectedSandboxProviderId() {
  const inspection = inspectCapability(SANDBOX_CAPABILITY, env)
  if (inspection.providerId !== null) return inspection.providerId
  if (inspection.error) throw inspection.error
  throw new Error('Remote sandbox has no selected provider')
}

/**
 * Logs why the remote sandbox cannot run when it is configured but incomplete or invalid (a
 * provider half set up, a bad image ref, Kubernetes sandboxes with `TRIGGER_DEV_ENABLED`). Python,
 * Shell, and JavaScript with imports are refused on such a deployment, so the operator needs the
 * reason at boot rather than from a failing run. Silent when no sandbox is configured at all.
 */
export function reportSandboxConfiguration(): void {
  const { error } = inspectCapability(SANDBOX_CAPABILITY, env)
  if (!error) return
  logger.warn('Remote sandbox is configured but cannot run; remote code execution is disabled', {
    error: error.message,
    docs: SELF_HOSTED_SANDBOX_DOCS_URL,
  })
}

export function getConfiguredAsyncJobsProvider() {
  return requireCapability(ASYNC_JOBS_CAPABILITY, env).providerId
}

export function inspectConfiguredOAuthClient(serviceId: string) {
  return inspectOAuthClientCapability(serviceId, env)
}

export function requireConfiguredOAuthClient<const TCapabilityId extends OAuthClientCapabilityId>(
  serviceId: TCapabilityId
): ConfiguredOAuthClient<OAuthClientCapabilityField<TCapabilityId>>
export function requireConfiguredOAuthClient(serviceId: string): ConfiguredOAuthClient
export function requireConfiguredOAuthClient(serviceId: string): ConfiguredOAuthClient {
  return requireOAuthClientCapability(serviceId, env)
}

export function wireServerFallback<
  const TDefinition extends FallbackCapabilityDefinition,
  TProvider,
>(options: Omit<WireFallbackOptions<TDefinition, TProvider>, 'values'>) {
  return wireFallback({ ...options, values: env })
}
