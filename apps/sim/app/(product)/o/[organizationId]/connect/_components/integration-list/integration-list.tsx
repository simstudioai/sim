import type { FilterScope } from '@/app/(product)/_components/filter-menu/filter-menu'
import type { AppSummary } from '@/app/(product)/_lib/integrations/connect-model'
import type {
  GenericSecrets,
  OrganizationIntegration,
} from '@/app/(product)/_lib/shared/integrations'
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
  /** The workspace's secrets and pasted-secret credentials, for the Credentials tab. */
  workspaceCredentials: readonly AppSummary[]
  secrets: GenericSecrets | null
  integrationHref: (id: string) => string
  secretsHref: string
  /** The workspace's skills. */
  skills?: LiveTab
  /** The workspace's custom MCP servers. */
  mcps?: LiveTab
  /** Opens the dialog that creates a workspace secret from the Credentials tab. */
  onCreateSecret?: () => void
  /** The workspace every tab lists within, a submenu of the filter. */
  scope?: FilterScope
}

export function IntegrationList({
  integrations,
  workspaceApps,
  workspaceCredentials,
  secrets,
  integrationHref,
  secretsHref,
  skills,
  mcps,
  onCreateSecret,
  scope,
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
  const credentials: AppSummary[] = [
    ...(secrets
      ? [
          {
            id: 'generic-secrets',
            href: secretsHref,
            name: secrets.name,
            description: secrets.description,
            category: 'Credentials',
            scope: secrets.mode === 'organization' ? ('shared' as const) : ('personal' as const),
            connected: secrets.mode === 'organization',
          },
        ]
      : []),
    ...workspaceCredentials,
  ]
  return (
    <ConnectDirectory
      apps={apps}
      credentials={credentials}
      skills={skills}
      mcps={mcps}
      onCreateSecret={onCreateSecret}
      scope={scope}
    />
  )
}
