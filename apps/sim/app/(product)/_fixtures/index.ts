import 'server-only'
import type { RecentItem } from '@sim/emcn-platform/recent-items'
import type { IntegrationsData } from '@/app/(product)/_lib/integrations/fixture-model'
import type { PreviewPlan } from '@/app/(product)/_lib/navigation'

export type Scenario = 'empty' | 'full' | 'stress'

/** The example organization's id. */
export const FIXTURE_ORGANIZATION_ID = 'sim'

/** The example organization's `routePrefix`: its routes live under `/o/sim`. */
export const FIXTURE_ROUTE_PREFIX = `/o/${FIXTURE_ORGANIZATION_ID}`

export async function loadShellData(scenario: Scenario) {
  const [{ shellScenarios }, { conversationScenarios }] = await Promise.all([
    import('@/app/(product)/_fixtures/shell-data'),
    import('@/app/(product)/_fixtures/conversation-data'),
  ])
  const { chat } = conversationScenarios[scenario]
  const { settingsSurface } = await import('@/app/(product)/_fixtures/settings/surface')
  const { resolveSettingsNavigation } = await import(
    '@/app/(product)/_lib/data/settings-navigation'
  )
  return {
    ...shellScenarios[scenario],
    settingsByPlan: {
      enterprise: resolveSettingsNavigation(settingsSurface(scenario, 'enterprise')),
      team: resolveSettingsNavigation(settingsSurface(scenario, 'team')),
      free: resolveSettingsNavigation(settingsSurface(scenario, 'free')),
    },
    chats: chat.threads.map(({ id, title }) => ({ id, title })),
  }
}
/** A shared layout stays mounted when the fixture query changes on the client. */
export async function loadShellScenarios() {
  const [empty, full, stress] = await Promise.all([
    loadShellData('empty'),
    loadShellData('full'),
    loadShellData('stress'),
  ])
  return { empty, full, stress }
}

export async function loadSettingsFixture(scenario: Scenario, plan: PreviewPlan) {
  const [{ settingsSurface, settingsProfile }, { BrowserSettings }, { FIXTURE_NOW }] =
    await Promise.all([
      import('@/app/(product)/_fixtures/settings/surface'),
      import('@/app/(product)/_fixtures/settings/browser'),
      import('@/app/(product)/_fixtures/clock'),
    ])
  return {
    organization: settingsSurface(scenario, plan),
    plan,
    scenario,
    profile: settingsProfile(scenario),
    referenceTime: FIXTURE_NOW,
    Provider: BrowserSettings,
  }
}
export async function loadCredentialGroupsData(scenario: Scenario) {
  return (await import('@/app/(product)/_fixtures/credential-groups-data')).credentialGroupsData(
    scenario
  )
}

export async function loadConversationData(scenario: Scenario) {
  const [
    { conversationScenarios },
    { composerInventory, composerSkills },
    { shellScenarios },
    { panelScenarios },
    { integrationCatalog },
    { credentialGroupsData },
  ] = await Promise.all([
    import('@/app/(product)/_fixtures/conversation-data'),
    import('@/app/(product)/_fixtures/composer-data'),
    import('@/app/(product)/_fixtures/shell-data'),
    import('@/app/(product)/_fixtures/panel-data'),
    import('@/app/(product)/_lib/integrations/catalog.generated'),
    import('@/app/(product)/_fixtures/credential-groups-data'),
  ])
  const { home, chat, referenceFiles } = conversationScenarios[scenario]
  const inventory = composerInventory({
    threads: chat.threads,
    files: referenceFiles,
    workspaces: shellScenarios[scenario].workspaces,
    providers: scenario === 'empty' ? [] : integrationCatalog,
    skills: composerSkills(scenario),
    credentials: credentialGroupsData(scenario),
    desktopPage: panelScenarios[scenario]?.website?.name,
  })
  return {
    home: { ...home, composerInventory: inventory },
    chat: { ...chat, composerInventory: inventory },
    workspaces: shellScenarios[scenario].workspaces,
  }
}
export async function loadIntegrationsData(
  scenario: Scenario,
  secrets?: string | string[]
): Promise<IntegrationsData> {
  const [{ memberIntegrations }, { memberSecretSource }, { integrationCenterData }] =
    await Promise.all([
      import('@/app/(product)/_fixtures/integration-data'),
      import('@/app/(product)/_fixtures/member-secret-source'),
      import('@/app/(product)/_fixtures/integration-center-data'),
    ])
  return {
    integrations: memberIntegrations(scenario, integrationCenterData(scenario)),
    genericSecrets: memberSecretSource(scenario, secrets),
  }
}
export async function loadIntegrationCenterData(scenario: Scenario) {
  return (await import('@/app/(product)/_fixtures/integration-center-data')).integrationCenterData(
    scenario
  )
}
export async function loadIntegrationCatalogEntry(scenario: Scenario, providerId?: string) {
  if (scenario === 'empty' || !providerId) return null
  const { integrationCatalog } = await import('@/app/(product)/_lib/integrations/catalog.generated')
  return integrationCatalog.find((entry) => entry.id === providerId) ?? null
}
export async function loadPanelData(scenario: Scenario) {
  return (await import('@/app/(product)/_fixtures/panel-data')).panelScenarios[scenario]
}

export async function loadHomeRecentLinks(scenario: Scenario): Promise<RecentItem[]> {
  const panel = await loadPanelData(scenario)
  return (panel?.recents ?? []).flatMap(({ id, label, icon, destination, address }) =>
    destination === 'website' && address ? [{ id, label, icon, href: `https://${address}` }] : []
  )
}

export async function loadSourceSettings(scenario: Scenario) {
  return (await import('@/app/(product)/_fixtures/settings-sources-data')).sourceSettings(scenario)
}

export async function loadSlackSettings(scenario: Scenario) {
  return (await import('@/app/(product)/_fixtures/search-slack-data')).slackSettings(scenario)
}
export async function loadAdminExample(scenario: Scenario) {
  return (await import('@/app/(product)/_fixtures/settings/admin')).adminExample(scenario)
}

/**
 * The shell's workspace, so example names and workflows match the sidebar. The empty scenario lists
 * no workspaces, so its pages borrow the full scenario's identities and show every empty state.
 */
async function shellWorkspace(scenario: Scenario, workspaceId: string) {
  const { shellScenarios } = await import('@/app/(product)/_fixtures/shell-data')
  return shellScenarios[scenario === 'empty' ? 'full' : scenario].workspaces.find(
    (item) => item.id === workspaceId
  )
}

/** A workspace's heading, for a tab that has no example data of its own. */
export async function loadWorkspaceSummary(scenario: Scenario, workspaceId: string) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceSummary(
    scenario,
    workspace
  )
}
export async function loadWorkspaceDashboard(scenario: Scenario, workspaceId: string) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceDashboard(
    scenario,
    workspace
  )
}
export async function loadWorkspaceIssues(scenario: Scenario, workspaceId: string) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceIssues(
    scenario,
    workspace
  )
}
export async function loadWorkspaceIssue(scenario: Scenario, workspaceId: string, issueId: string) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceIssue(
    scenario,
    workspace,
    issueId
  )
}
export async function loadWorkspaceChangelog(scenario: Scenario, workspaceId: string) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceChangelog(
    scenario,
    workspace
  )
}
export async function loadWorkspaceChangelogEntry(
  scenario: Scenario,
  workspaceId: string,
  entryId: string
) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceChangelogEntry(
    scenario,
    workspace,
    entryId
  )
}
export async function loadWorkspaceRuns(scenario: Scenario, workspaceId: string) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceRuns(
    scenario,
    workspace
  )
}
export async function loadWorkspaceRun(scenario: Scenario, workspaceId: string, runId: string) {
  const workspace = await shellWorkspace(scenario, workspaceId)
  if (!workspace) return null
  return (await import('@/app/(product)/_fixtures/workspace-data')).workspaceRun(
    scenario,
    workspace,
    runId
  )
}
