'use client'

import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useIntegrationsView } from '@/app/(product)/_lib/data/integrations'
import { useWorkspaceRole } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspaceConnections } from '@/app/(product)/_lib/data/workspace-connections'
import { useWorkspaceMcpServers } from '@/app/(product)/_lib/data/workspace-mcps'
import { useWorkspaceRestrictions } from '@/app/(product)/_lib/data/workspace-settings/access'
import type { AppSummary, ConnectTab } from '@/app/(product)/_lib/integrations/connect-model'
import {
  connectHref,
  withConnectWorkspace,
} from '@/app/(product)/_lib/integrations/connect-navigation'
import { serializeCredential } from '@/app/(product)/_lib/integrations/credential-navigation'
import {
  appCredentials,
  isAppSecret,
  pastedSecretSummary,
  type WorkspaceApp,
} from '@/app/(product)/_lib/integrations/workspace-catalog'
import { useLiveSkills } from '@/app/(product)/o/[organizationId]/connect/_components/live-skills/live-skills'

export interface ConnectWorkspaceScope {
  workspaces: readonly { id: string; name: string }[]
  /** The workspace the server judged the apps for; absent when the viewer has none. */
  workspaceId: string | null
  apps: readonly WorkspaceApp[]
  /** Whether the viewer's permission group leaves the workspace's integrations open. */
  integrationsAllowed: boolean
}

/**
 * One workspace's part of the Integrations directory: its apps as the access policy judged them,
 * its credentials and secrets, skills and MCP servers, the workspace every tab lists within, and the
 * app whose access request is open. What the viewer's permission group withholds (skills, MCP
 * servers, the workspace's secrets) is neither offered nor listed, and each list is read only for
 * the view that shows it: `tab` is the index tab the URL asks for, `null` on an app's page. A group
 * that hides Integrations withholds the workspace's apps and credentials, which are then not read.
 * A secret that holds an app's API key opens on that app's page; any other opens on the Credentials
 * tab. Either one's Back returns to the Credentials tab it was opened from.
 * The server sends no apps where the viewer's group hides Integrations. Data and actions; the route
 * renders them.
 */
export function useWorkspaceDirectory(
  indexPath: string,
  { workspaces, workspaceId, apps, integrationsAllowed }: ConnectWorkspaceScope,
  tab: ConnectTab | null
) {
  const params = useSearchParams()
  const view = useIntegrationsView()
  const [requested, setRequested] = useState<WorkspaceApp | null>(null)
  const workspace = workspaces.find((item) => item.id === workspaceId)
  const restrictions = useWorkspaceRestrictions(workspace?.id)
  const offersSkills = Boolean(workspace) && !restrictions.skills
  const offersMcps = Boolean(workspace) && !restrictions.mcp
  const { canEdit } = useWorkspaceRole(workspace?.id)
  // The directory shows Apps in place of a tab it does not offer.
  const shown =
    (tab === 'skills' && !offersSkills) || (tab === 'mcps' && !offersMcps) ? 'apps' : tab
  const integrationsWithheld = Boolean(workspace) && !integrationsAllowed
  const readsCredentials = !integrationsWithheld && shown !== 'skills' && shown !== 'mcps'
  const connections = useWorkspaceConnections(workspace?.id, readsCredentials)
  const skills = useLiveSkills(offersSkills ? workspace?.id : undefined)
  const mcps = useWorkspaceMcpServers(workspace?.id, offersMcps && shown === 'mcps')
  const read = connections.credentials.data
  // Secrets leave only once the group is known to withhold them, so a secret's page never flashes empty.
  const credentials =
    restrictions.settled && restrictions.secrets
      ? read?.filter((credential) => credential.type !== 'env_workspace')
      : read
  const keep = (href: string) => withConnectWorkspace(href, workspace?.id ?? null)
  const appHref = (id: string) =>
    keep(connectHref(`${indexPath}/${encodeURIComponent(id)}`, params))
  const credentialsHref = keep(connectHref(indexPath, params))
  /** A credential the Credentials tab lists on its app's page, whose Back returns to the tab. */
  const appCredentialHref = (appId: string, credentialId: string) =>
    serializeCredential(view.serialize(appHref(appId), { account: credentialId }), {
      credentialFrom: 'credentials',
    })

  const summaries: AppSummary[] = apps.map((app) => {
    if (app.access === 'restricted')
      return {
        id: app.id,
        providerId: app.id,
        href: appHref(app.id),
        name: app.name,
        description: app.description,
        category: app.category,
        connected: false,
        requestAccess: () => setRequested(app),
      }
    const connected = credentials ? appCredentials(app, credentials) : []
    return {
      id: app.id,
      providerId: app.id,
      href: appHref(app.id),
      name: app.name,
      description: app.description,
      category: app.category,
      connected: connected.length > 0,
      credentialCount: connected.length,
      searchable: connected.map((credential) => credential.displayName).join(' '),
    }
  })
  const secretCredentials = (credentials ?? []).flatMap((credential): AppSummary[] => {
    if (credential.type === 'env_workspace') {
      const app = apps.find((item) => item.access !== 'restricted' && isAppSecret(item, credential))
      return [
        {
          id: credential.id,
          providerId: app?.id,
          href: app
            ? appCredentialHref(app.id, credential.id)
            : view.serialize(credentialsHref, { account: credential.id }),
          name: credential.envKey ?? credential.displayName,
          description: credential.description || app?.name || 'Standalone credential',
          category: app?.category ?? 'Credentials',
          connected: true,
          scope: 'shared',
        },
      ]
    }
    const app = apps.find(
      (item) =>
        item.access !== 'restricted' &&
        credential.providerId &&
        item.credentialProviders.includes(credential.providerId)
    )
    if (!app) return []
    const summary = pastedSecretSummary(credential, app, appCredentialHref(app.id, credential.id))
    return summary ? [summary] : []
  })
  return {
    workspace,
    view,
    connections,
    credentials,
    restrictions,
    /** Whether the viewer's permission group hides the workspace's apps and credentials. */
    integrationsWithheld,
    /** The workspace's skills, absent where the Skills tab is not offered. */
    skills: offersSkills ? skills : undefined,
    /** The workspace's MCP servers, absent where the MCPs tab is not offered. */
    mcps: offersMcps ? mcps : undefined,
    appHref,
    keep,
    summaries,
    /** The Credentials tab's rows, absent until the workspace's credentials have been read. */
    credentialLinks: credentials ? secretCredentials : undefined,
    /**
     * Whether the viewer may save a workspace secret, from the Credentials tab or as an app's API
     * key: they can write to the workspace and their permission group leaves its secrets open.
     */
    canAddSecrets: Boolean(workspace) && !restrictions.secrets && canEdit,
    requested,
    closeRequest: () => setRequested(null),
  }
}
