import type { AppSummary } from '@/app/(product)/_lib/integrations/connect-model'
import type { OrganizationIntegration } from '@/app/(product)/_lib/shared/integrations'
import {
  ConnectDirectory,
  type LiveTab,
} from '@/app/(product)/o/[organizationId]/connect/_components/connect-directory/connect-directory'

interface IntegrationListProps {
  integrations: readonly OrganizationIntegration[]
  /**
   * The chosen workspace's catalog, as its access policy judged it. An app the member also
   * connects for Search lists once, counting both kinds of credential.
   */
  workspaceApps: readonly AppSummary[]
  /**
   * The workspace's credentials, each tied to an app or standalone, for the Credentials tab; absent
   * until they have been read.
   */
  workspaceCredentials?: readonly AppSummary[]
  integrationHref: (id: string) => string
  /** The workspace's skills. */
  skills?: LiveTab
  /** The workspace's custom MCP servers. */
  mcps?: LiveTab
  /** Opens the dialog that creates a workspace secret from the Credentials tab. */
  onCreateSecret?: () => void
}

export function IntegrationList({
  integrations,
  workspaceApps,
  workspaceCredentials,
  integrationHref,
  skills,
  mcps,
  onCreateSecret,
}: IntegrationListProps) {
  const workspaceById = new Map(workspaceApps.map((app) => [app.id, app]))
  const memberApps: AppSummary[] = integrations.map((item) => {
    const workspaceApp = workspaceById.get(item.id)
    const credentialCount = item.accounts.length + (workspaceApp?.credentialCount ?? 0)
    return {
      id: item.id,
      providerId: item.providerId,
      icon: item.icon,
      href: integrationHref(item.id),
      name: item.name,
      description: item.description,
      category: item.category,
      connected: credentialCount > 0,
      credentialCount,
      searchable: [
        item.providerId,
        ...item.accounts.map((account) => account.label),
        workspaceApp?.searchable ?? '',
      ].join(' '),
    }
  })
  const memberIds = new Set(integrations.map((item) => item.id))
  const apps = [...memberApps, ...workspaceApps.filter((app) => !memberIds.has(app.id))]
  return (
    <ConnectDirectory
      apps={apps}
      credentials={workspaceCredentials}
      skills={skills}
      mcps={mcps}
      onCreateSecret={onCreateSecret}
    />
  )
}
