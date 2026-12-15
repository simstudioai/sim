import { generateId } from '@sim/utils/id'
import {
  type SearchIntegrationStatus,
  updateSearchIntegrationContract,
} from '@/lib/api/contracts/knowledge/search-integrations'
import {
  configureSecretSourceContract,
  type GenericSecretSource,
  saveOrganizationSecretsContract,
} from '@/lib/api/contracts/organization-secrets'
import { defaultLiveSearchPolicy } from '@/lib/sim-search/live/policy-schema'
import type { SettingsFixtureState } from '@/app/(product)/_fixtures/settings/state'

interface SourcesFixture {
  integrations: SearchIntegrationStatus[]
  secretSource: GenericSecretSource | null
  secrets: Record<string, string>
}

const EXAMPLE_SOURCES = ['gmail', 'google_drive', 'github', 'gitlab', 'slack'] as const
const SERVICE_ACCOUNT_SOURCES: ReadonlySet<string> = new Set(['github', 'gitlab'])

const sessions = new WeakMap<SettingsFixtureState, SourcesFixture>()

function session(state: SettingsFixtureState) {
  const existing = sessions.get(state)
  if (existing) return existing
  const populated = state.scenario !== 'empty'
  const created: SourcesFixture = {
    integrations: populated
      ? EXAMPLE_SOURCES.map((connectorType) => ({
          connectorType,
          approved: true,
          policy: {
            ...defaultLiveSearchPolicy(connectorType),
            accessMode: SERVICE_ACCOUNT_SOURCES.has(connectorType) ? 'service_account' : 'member',
          },
        }))
      : [],
    secretSource: populated ? { id: generateId(), mode: 'organization' } : null,
    secrets: populated
      ? { SERVICE_ENDPOINT: 'https://api.example.com', SERVICE_KEY: 'example-service-key' }
      : {},
  }
  sessions.set(state, created)
  return created
}

/**
 * The reads and writes behind Settings › Sources on example data: added sources and their policy,
 * the Generic Secrets source and its secrets. The example has no connections, Assistant apps or
 * accounts group, so those reads answer empty.
 */
export async function sourcesFixture(
  request: Request,
  path: string,
  state: SettingsFixtureState
): Promise<unknown> {
  const organization = `/api/organizations/${state.organizationId}`
  if (path === '/api/settings/allowed-integrations')
    return { allowedIntegrations: null, integrationAvailability: [], oauthServiceAvailability: [] }
  if (path === '/api/knowledge/sim-search/sources')
    return { success: true, data: { sources: [], nextCursor: null } }
  if (path === `${organization}/connected-accounts` && request.method === 'GET')
    return {
      credentialGroup: null,
      availableProviders: [],
      assistantProviders: [],
      availableMcpConnectors: [],
      canManage: true,
      indexingAvailable: true,
    }
  if (path === '/api/knowledge/sim-search/integrations') {
    const data = session(state)
    if (request.method !== 'PUT') return { success: true, data: data.integrations }
    const { connectorType, approved, policy } = updateSearchIntegrationContract.body.parse(
      await request.json()
    )
    const approval = { connectorType, approved, ...(policy ? { policy } : {}) }
    data.integrations = [
      ...data.integrations.filter((row) => row.connectorType !== connectorType),
      approval,
    ]
    return { success: true, data: approval }
  }
  if (path === `${organization}/secret-source`) {
    const data = session(state)
    if (request.method === 'PUT') {
      const { sourceId, mode } = configureSecretSourceContract.body.parse(await request.json())
      data.secretSource = { id: sourceId ?? generateId(), mode }
    }
    if (request.method === 'DELETE') {
      data.secretSource = null
      data.secrets = {}
      return { success: true }
    }
    return { source: data.secretSource }
  }
  if (path !== `${organization}/secret-source/secrets`) return
  const data = session(state)
  if (!data.secretSource) return
  if (request.method !== 'PATCH') return { source: data.secretSource, variables: data.secrets }
  const { upsert, remove } = saveOrganizationSecretsContract.body.parse(await request.json())
  const secrets = { ...data.secrets, ...upsert }
  for (const name of remove) delete secrets[name]
  data.secrets = secrets
  return { success: true }
}
