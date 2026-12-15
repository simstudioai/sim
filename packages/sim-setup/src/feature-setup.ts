import {
  EMBEDDING_PROVIDER_ALLOWLIST_IDS,
  getMicrosoftTenantProblem,
  knowledgeEmbeddingFamily,
  LLM_KEY_POOLS,
  OAUTH_CLIENT_CAPABILITIES,
  parseAllowedModelProviders,
  resolveOAuthClientCapabilityId,
} from '@sim/deployment-config/env-capabilities'
import {
  isMicrosoftCloudId,
  MICROSOFT_CLOUD_IDS,
  MICROSOFT_CLOUD_LABELS,
  type MicrosoftCloudId,
} from '@sim/deployment-config/microsoft-clouds'
import { SETUP_FEATURE_USAGE } from './arguments'
import {
  getCapabilitySetup,
  getOAuthClientSetupFields,
  KNOWLEDGE_EMBEDDINGS_SETUP,
  SETUP_FEATURES,
  type SetupDeployment,
  type SetupFeatureId,
} from './capability-config'
import {
  markCurrentlyUsed,
  promptCapabilityProviderSetup,
  promptCapabilitySetup,
} from './capability-setup'
import { isBedrockOnly } from './capability-status'
import { type ConfigurationSource, discoverConfigurationSources } from './configuration-sources'
import { type EnvTarget, holdsReference, readEnvFile, reconcileEnvValues } from './env-files'
import * as p from './prompter'
import {
  chatFlagValues,
  microsoftAppRegistrationsUrl,
  mothershipOverride,
  promptCopilotKey,
} from './steps'
import { link, theme } from './theme'

function isSetupFeatureId(value: string): value is SetupFeatureId {
  return SETUP_FEATURES.some((feature) => feature.id === value)
}

/** Values to write, and keys to remove from the env file. */
interface SetupResult {
  remove: readonly string[]
  values: Record<string, string>
}

/** Asks which Microsoft cloud the tenant is in, and points at that cloud's app registrations. */
async function promptMicrosoftCloud(vars: ReadonlyMap<string, string>): Promise<MicrosoftCloudId> {
  const configured = vars.get('MICROSOFT_CLOUD')?.trim() || 'global'
  const current = isMicrosoftCloudId(configured) ? configured : undefined
  const cloud = await p.select<MicrosoftCloudId>({
    message: 'Microsoft cloud your tenant is in?',
    options: MICROSOFT_CLOUD_IDS.map((id) => ({
      value: id,
      label: MICROSOFT_CLOUD_LABELS[id],
      hint: id === current ? 'Currently used' : undefined,
    })),
    initialValue: current ?? 'global',
  })
  const registrations = microsoftAppRegistrationsUrl(cloud)
  p.log.info(`Register the app at ${link(registrations, registrations)}`)
  return cloud
}

/**
 * Asks for the tenant a single-tenant app signs in to. Empty keeps the multi-tenant default, which
 * a single-tenant app refuses.
 */
function promptMicrosoftTenant(vars: ReadonlyMap<string, string>): Promise<string> {
  return p.text({
    message:
      'MICROSOFT_TENANT_ID: tenant ID or verified domain (leave empty for a multi-tenant app)',
    initialValue: vars.get('MICROSOFT_TENANT_ID'),
    validate: (candidate) =>
      getMicrosoftTenantProblem({ MICROSOFT_TENANT_ID: candidate }) ?? undefined,
  })
}

async function setupIntegration(
  requestedId: string | undefined,
  vars: Map<string, string>
): Promise<SetupResult> {
  if (!requestedId) {
    throw new Error('Missing integration id. Example: npx sim-setup add integration slack')
  }
  const providerId = resolveOAuthClientCapabilityId(requestedId)
  if (!providerId) {
    throw new Error(
      `Unknown OAuth integration "${requestedId}". Expected one of: ${Object.keys(OAUTH_CLIENT_CAPABILITIES).join(', ')}`
    )
  }
  const fields = getOAuthClientSetupFields(providerId)
  const cloud = providerId === 'microsoft' ? await promptMicrosoftCloud(vars) : undefined

  const values: Record<string, string> = {}
  for (const field of fields) {
    const existing = vars.get(field.key)
    if (field.input === 'secret') {
      const value = await p.password({
        message: existing ? `${field.key} (Currently used); leave empty to keep it` : field.key,
        validate: (candidate) => (candidate || existing ? undefined : 'required'),
      })
      const resolved = value || existing
      if (!resolved) throw new Error(`${field.key} was not provided`)
      values[field.key] = resolved
    } else {
      values[field.key] = await p.text({
        message: `${field.key}${existing ? ' (Currently used)' : ''}`,
        initialValue: existing,
        validate: (candidate) => (candidate ? undefined : 'required'),
      })
    }
  }
  const remove: string[] = []
  if (cloud) {
    if (cloud === 'global') remove.push('MICROSOFT_CLOUD')
    else values.MICROSOFT_CLOUD = cloud
    const tenant = (await promptMicrosoftTenant(vars)).trim()
    if (tenant) values.MICROSOFT_TENANT_ID = tenant
    else remove.push('MICROSOFT_TENANT_ID')
  }
  p.log.info(`Configured the ${providerId} OAuth client.`)
  return { values, remove }
}

type LlmKeyPoolId = keyof typeof LLM_KEY_POOLS

/** Reconciles every rotation and legacy fallback key owned by the selected pool. */
function reconcileLlmSetup(providerId: LlmKeyPoolId, values: Record<string, string>): SetupResult {
  const pool = LLM_KEY_POOLS[providerId]
  const fields = [...pool.keys, ...('fallbackKey' in pool ? [pool.fallbackKey] : [])]
  return {
    values,
    remove: fields.filter((key) => !Object.hasOwn(values, key)),
  }
}

const BEDROCK_DEFAULT_MODEL = 'bedrock/anthropic.claude-sonnet-5-5'

/**
 * Sends every model call to Bedrock: knowledge embeddings through their own Bedrock setup, which also
 * lends the deployment's AWS credentials, plus the default model and the provider allowlist. A
 * Bedrock `DEFAULT_MODEL` the operator already chose is kept.
 */
async function setupBedrockOnly(vars: ReadonlyMap<string, string>): Promise<SetupResult> {
  if (!isBedrockOnly(vars) || knowledgeEmbeddingFamily(vars) !== 'bedrock') {
    p.log.warn("Existing knowledge bases that use another provider's embeddings stop working.")
  }
  const allowlist = { ALLOWED_MODEL_PROVIDERS: 'bedrock' }
  const embeddings = await promptCapabilityProviderSetup(
    KNOWLEDGE_EMBEDDINGS_SETUP,
    'bedrock',
    new Map([...vars, ...Object.entries(allowlist)])
  )
  const currentModel = vars.get('DEFAULT_MODEL')
  return {
    values: {
      ...embeddings.values,
      ...allowlist,
      DEFAULT_MODEL: currentModel?.startsWith('bedrock/') ? currentModel : BEDROCK_DEFAULT_MODEL,
    },
    remove: embeddings.remove,
  }
}

/**
 * Offers to add a newly keyed provider to an `ALLOWED_MODEL_PROVIDERS` that hides it. Asked rather
 * than assumed, since the list decides which vendors receive model data.
 */
async function promptAllowProvider(
  pool: LlmKeyPoolId,
  vars: ReadonlyMap<string, string>
): Promise<Record<string, string>> {
  const provider = pool === 'gemini' ? EMBEDDING_PROVIDER_ALLOWLIST_IDS.gemini : pool
  const allowed = parseAllowedModelProviders(vars.get('ALLOWED_MODEL_PROVIDERS'))
  if (!allowed || allowed.includes(provider)) return {}
  const allow = await p.confirm({
    message: `ALLOWED_MODEL_PROVIDERS allows only ${allowed.join(', ')}, so ${provider} is hidden. Allow ${provider} too?`,
    initialValue: true,
  })
  if (!allow) return {}
  if (isBedrockOnly(vars)) {
    p.log.info(
      'New blocks and knowledge bases still use Bedrock. To change them, edit DEFAULT_MODEL, and run npx sim-setup add knowledge-embeddings with a provider on the list.'
    )
  }
  return { ALLOWED_MODEL_PROVIDERS: [...allowed, provider].join(',') }
}

async function setupLlm(vars: Map<string, string>): Promise<SetupResult> {
  const currentProvider = Object.entries(LLM_KEY_POOLS).find(([, pool]) =>
    [...pool.keys, ...('fallbackKey' in pool ? [pool.fallbackKey] : [])].some((key) =>
      vars.has(key)
    )
  )?.[0] as LlmKeyPoolId | undefined
  const bedrockOnly = isBedrockOnly(vars)
  const provider = await p.select<LlmKeyPoolId | 'bedrock'>({
    message: 'LLM provider?',
    options: [
      ...Object.keys(LLM_KEY_POOLS).map((id) => ({
        value: id as LlmKeyPoolId,
        label: id,
        hint: id === currentProvider && !bedrockOnly ? 'Currently used' : undefined,
      })),
      {
        value: 'bedrock',
        label: 'AWS Bedrock only',
        hint: markCurrentlyUsed(
          'hides every other model provider; the deployment needs an AWS role or keys with Bedrock access',
          bedrockOnly
        ),
      },
    ],
    initialValue: bedrockOnly ? 'bedrock' : currentProvider,
  })
  if (provider === 'bedrock') return setupBedrockOnly(vars)
  const allowlist = await promptAllowProvider(provider, vars)
  const pool = LLM_KEY_POOLS[provider]
  const keys = pool.keys
  const values: Record<string, string> = { ...allowlist }
  for (const [index, key] of keys.entries()) {
    const legacyKey = index === 0 && 'fallbackKey' in pool ? pool.fallbackKey : undefined
    const existingKey = vars.has(key) ? key : legacyKey
    const existing = existingKey ? vars.get(existingKey) : undefined
    const value = await p.password({
      message: existing
        ? `${key} (${existingKey} is currently used); leave empty to keep it`
        : `${key}${index === 0 ? '' : ' (empty to finish)'}`,
      validate:
        index === 0 ? (candidate) => (candidate || existing ? undefined : 'required') : undefined,
    })
    const resolved = value || existing
    if (!resolved) break
    values[key] = resolved
  }
  return reconcileLlmSetup(provider, values)
}

async function setupChat(vars: Map<string, string>): Promise<Record<string, string>> {
  const overrides = mothershipOverride()
  const copilotKey = await promptCopilotKey(vars.get('COPILOT_API_KEY'))
  if (!copilotKey) {
    throw new Error('Chat setup did not receive an API key. No configuration was changed.')
  }
  return {
    ...overrides,
    COPILOT_API_KEY: copilotKey,
    ...chatFlagValues(copilotKey),
  }
}

export interface FeatureSetupDestination {
  source: ConfigurationSource
  target: Extract<EnvTarget, 'sim' | 'root'>
  vars: Map<string, string>
  deployment: SetupDeployment
}

/** A `$NAME` or `${NAME}` in an env line that is not escaped or single-quoted. */
const ENV_REFERENCE = /^[^'].*(?<![\\$])\$[A-Za-z_{]|^\$[A-Za-z_{]/

/** Resolves the one effective configuration this checkout can safely update. */
export function resolveFeatureSetupDestination(
  sources: readonly ConfigurationSource[]
): FeatureSetupDestination {
  if (sources.length === 0) {
    throw new Error('No Sim configuration was detected. Run npx sim-setup first.')
  }

  const managed = sources.filter((source) => source.managedByCurrentCheckout)
  if (managed.length === 0) {
    throw new Error(
      'No effective configuration is safely writable by this checkout. Process overrides, higher-precedence development env files, external Compose projects, and Helm releases must be updated at their source. Run npx sim-setup config for the detected sources.'
    )
  }
  if (managed.length > 1) {
    throw new Error(
      `More than one effective configuration is writable by this checkout (${managed.map((source) => source.label).join(', ')}). Run npx sim-setup config and remove the ambiguity before configuring a feature.`
    )
  }

  const source = managed[0]
  if (!source.values) {
    throw new Error(
      `${source.label} is managed by this checkout, but its effective environment could not be resolved. Run npx sim-setup config and fix the reported source error first.`
    )
  }
  if (source.kind === 'helm') {
    throw new Error(
      'Helm configuration cannot be updated by npx sim-setup add. Update the release Secret or values and upgrade the release.'
    )
  }

  if (source.kind === 'compose') {
    /**
     * A running container keeps the environment it started with, so `.env` is read instead: two
     * changes made before the container is recreated would otherwise undo each other. Compose
     * expands `$` references, so a line that has one keeps the value Compose resolved.
     */
    const { vars, verbatim } = readEnvFile('root')
    for (const [key, written] of verbatim) {
      const resolved = source.values.get(key)
      if (ENV_REFERENCE.test(written) && resolved !== undefined) vars.set(key, resolved)
    }
    return { source, target: 'root', vars, deployment: 'compose' }
  }
  return { source, target: 'sim', vars: source.values, deployment: 'development' }
}

/** Swaps each kept value back to the reference it was resolved from, also when its key is renamed. */
function restoreReferences(
  { target, vars }: FeatureSetupDestination,
  remove: readonly string[],
  values: Record<string, string>
): Record<string, string> {
  const file = readEnvFile(target)
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      const candidates = file.vars.has(key) ? [key] : remove
      const source = candidates.find(
        (name) => holdsReference(file, name) && vars.get(name) === value
      )
      return [key, (source && file.vars.get(source)) ?? value]
    })
  )
}

export async function runFeatureSetup(feature: string, args: readonly string[]): Promise<void> {
  if (!isSetupFeatureId(feature)) {
    throw new Error(`Unknown setup feature "${feature}". Expected: ${SETUP_FEATURE_USAGE}`)
  }
  p.requireTerminal(`npx sim-setup add ${feature}`, [
    'it asks for each value: run it in a terminal, or set the variables in .env yourself',
  ])
  const destination = resolveFeatureSetupDestination(discoverConfigurationSources())
  const { target, vars } = destination
  let values: Record<string, string>
  let remove: readonly string[]
  const capabilitySetup = getCapabilitySetup(feature)

  if (capabilitySetup) {
    const result = await promptCapabilitySetup(capabilitySetup, vars, {
      deployment: destination.deployment,
    })
    values = result.values
    remove = result.remove
  } else if (feature === 'chat') {
    values = await setupChat(vars)
    remove = []
  } else if (feature === 'integration') {
    const result = await setupIntegration(args[0], vars)
    values = result.values
    remove = result.remove
  } else if (feature === 'llm') {
    const result = await setupLlm(vars)
    values = result.values
    remove = result.remove
  } else {
    throw new Error(`Setup feature ${feature} has no handler`)
  }

  reconcileEnvValues(target, remove, restoreReferences(destination, remove, values))
  const label = SETUP_FEATURES.find((item) => item.id === feature)?.label
  p.outro(
    theme.accent(
      destination.deployment === 'compose'
        ? `${label} written to .env. Run npx sim-setup start to recreate the containers.`
        : `${label} configured.`
    )
  )
}
