import 'server-only'
import { loadConnectFixture, type Scenario } from '@/app/(product)/_fixtures'
import { providerMetadata } from '@/app/(product)/_lib/integrations/metadata.generated'
import { searchSourceCatalog } from '@/app/(product)/_lib/integrations/source-catalog.generated'
import type {
  SearchSource,
  SourceConnection,
  SourceSettingsData,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/model'

/** An administrator's available inventory, after deployment and viewer gates. */
export async function sourceSettings(scenario: Scenario): Promise<SourceSettingsData> {
  const { apps } = await loadConnectFixture(scenario)
  const assistantProviders = new Set(
    providerMetadata
      .filter((provider) => provider.searchResource === null)
      .map((provider) => provider.id)
  )
  const populated = scenario !== 'empty'
  const sources: SearchSource[] = searchSourceCatalog.map((provider) => ({
    ...provider,
    approved:
      populated && ['gmail', 'google_drive', 'github', 'gitlab', 'slack'].includes(provider.id),
    mode: provider.id === 'gitlab' || provider.id === 'github' ? 'service_account' : 'member',
  }))
  const connections: SourceConnection[] = populated
    ? [
        {
          id: 'repository',
          provider: 'github',
          name: 'simstudioai/sim',
          paused: false,
          fields: { repository: 'simstudioai/sim' },
        },
        {
          id: 'project',
          provider: 'gitlab',
          name: 'Engineering / Platform',
          paused: false,
          fields: { project: 'engineering/platform' },
        },
      ]
    : []
  return {
    assistantApps: apps
      .filter((app) => assistantProviders.has(app.providerId))
      .map((app) => ({
        id: app.providerId,
        name: app.name,
        account: app.credentials[0]?.accountLabel ?? null,
        // Slack's sign-in is unconfigured in the examples, so its app awaits approval.
        approved: app.providerId !== 'slack',
      })),
    sources,
    connections,
    secrets: populated ? ['SERVICE_ENDPOINT', 'SERVICE_KEY'] : [],
    secretMode: populated ? 'organization' : null,
    slackApp: scenario === 'stress' ? 'Sim' : null,
  }
}
