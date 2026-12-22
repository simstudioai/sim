'use client'

import { type ReactNode, useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { useIntegrationViewer } from '@/app/(product)/_lib/data/integration-credentials'
import { toMemberAccountCredential } from '@/app/(product)/_lib/data/integration-credentials-model'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'
import { UNCONFIGURED_APP_REASON } from '@/app/(product)/_lib/integrations/workspace-catalog'
import {
  isConnectable,
  type OrganizationIntegration,
} from '@/app/(product)/_lib/shared/integrations'
import { ConnectionAccess } from '@/app/(product)/o/[organizationId]/connect/_components/connection-access/connection-access'
import { CredentialDetail } from '@/app/(product)/o/[organizationId]/connect/_components/credential-detail/credential-detail'
import {
  type ConnectMethod,
  LiveIntegrationDetails,
} from '@/app/(product)/o/[organizationId]/connect/_components/live-integration-details/live-integration-details'
import { WorkspaceCapabilities } from '@/app/(product)/o/[organizationId]/connect/_components/workspace-capabilities/workspace-capabilities'
import {
  useWorkspaceAppCredentials,
  WorkspaceAppDialogs,
  type WorkspaceAppScope,
  WorkspaceCredentialPage,
} from '@/app/(product)/o/[organizationId]/connect/_components/workspace-integration-details/workspace-app-credentials'

interface IntegrationDetailsProps {
  /** The member's own accounts for this app, where the organization keeps member accounts. */
  integration?: OrganizationIntegration
  /**
   * The app in the chosen workspace's catalog, whose credentials the page lists too. The page shows
   * an app from either source, so it renders nothing with neither.
   */
  workspaceApp?: WorkspaceAppScope
  accountId: string | null
  integrationHref: string
  /** A credential's own page on this app. */
  accountHref: (credentialId: string) => string
  pending: boolean
  onConnect: () => void
  onReconnect: (accountId: string) => void
  /** Removes a member account or a workspace credential, whichever the id names. */
  onDisconnect: (credentialId: string) => Promise<unknown>
  /** Closes an open workspace credential, to where it opened, once the viewer leaves it. */
  onLeave: () => void
  renderToolPermissions: (accountId: string) => ReactNode
}

/**
 * An app's page: its heading and ways to connect, at once; the member's own accounts and the chosen
 * workspace's credentials in one list once both read, each opening to its details, access and tool
 * permissions; and the workspace's suggested skills and templates for the app.
 */
export function IntegrationDetails({
  integration,
  workspaceApp,
  accountId,
  integrationHref,
  accountHref,
  pending,
  onConnect,
  onReconnect,
  onDisconnect,
  onLeave,
  renderToolPermissions,
}: IntegrationDetailsProps) {
  const viewer = useIntegrationViewer()
  const workspace = useWorkspaceAppCredentials(workspaceApp, accountId)
  const [connecting, setConnecting] = useState(false)
  const accounts = integration?.accounts ?? []
  const accountById = new Map(accounts.map((account) => [account.id, account]))
  const memberCredentials = integration
    ? viewer &&
      accounts.map((account) =>
        toMemberAccountCredential(account, {
          providerId: integration.providerId,
          viewerId: viewer.id,
        })
      )
    : []
  const credentials =
    memberCredentials && workspace.credentials
      ? [...memberCredentials, ...workspace.credentials]
      : undefined
  const memberMethods: ConnectMethod[] =
    integration?.connectionTarget && isConnectable(integration)
      ? [
          {
            id: 'member-account',
            label: 'Personal account',
            oauth: !('savedProviderId' in integration.connectionTarget),
            onSelect: () => setConnecting(true),
          },
        ]
      : []
  const workspaceMethods: ConnectMethod[] = workspace.methods.map((method) => ({
    ...method,
    label:
      memberMethods.length && workspaceApp
        ? `${method.label} (${workspaceApp.workspace.name})`
        : method.label,
  }))
  const memberReason =
    integration?.availability === 'managed'
      ? `Managed by your organization. ${integration.accessDescription}`
      : integration?.status
  const app = integration
    ? {
        providerId: integration.providerId,
        icon: integration.icon,
        name: integration.name,
        description: integration.description,
        docsUrl: integration.setupGuideUrl,
      }
    : workspaceApp && {
        providerId: workspaceApp.app.id,
        name: workspaceApp.app.name,
        description: workspaceApp.app.description,
        docsUrl: workspaceApp.app.docsUrl,
      }
  if (!app) return null

  const renderCredential = (
    credential: IntegrationCredential,
    disconnect: (() => void) | undefined
  ) => {
    const account = accountById.get(credential.id)
    if (account && viewer)
      return (
        <CredentialDetail
          key={credential.id}
          credential={credential}
          integrationName={app.name}
          providerId={app.providerId}
          viewer={viewer}
          onReconnect={account.canReconnect ? () => onReconnect(account.id) : undefined}
          onDisconnect={disconnect}
          permissions={account.hasToolPermissions ? renderToolPermissions(account.id) : undefined}
          sites={account.sites}
        />
      )
    if (!workspaceApp) return null
    return (
      <WorkspaceCredentialPage
        key={credential.id}
        workspaceId={workspaceApp.workspace.id}
        credential={credential}
        appName={workspaceApp.app.name}
        providerId={workspaceApp.app.id}
        onReconnect={credential.canReconnect ? () => workspace.reconnect(credential) : undefined}
        onDisconnect={disconnect}
        onLeft={onLeave}
      />
    )
  }

  return (
    <>
      <LiveIntegrationDetails
        app={app}
        credentials={credentials}
        accountId={accountId}
        integrationHref={integrationHref}
        credentialHref={(credential) => accountHref(credential.id)}
        methods={[...memberMethods, ...workspaceMethods]}
        unavailableReason={
          integration
            ? integration.connectionTarget && memberReason
            : workspaceUnavailableReason(workspaceApp)
        }
        emptyNotice={
          integration && !isConnectable(integration) && !workspaceMethods.length
            ? memberReason
            : undefined
        }
        pending={pending}
        renderCredential={renderCredential}
        onDisconnect={(credential) => onDisconnect(credential.id)}
        capabilities={
          workspaceApp && (
            <WorkspaceCapabilities
              appId={workspaceApp.app.id}
              workspaceId={workspaceApp.workspace.id}
              skills={workspaceApp.app.skills}
              templates={workspaceApp.app.templates}
            />
          )
        }
      />
      {workspaceApp && (
        <WorkspaceAppDialogs
          app={workspaceApp.app}
          workspaceId={workspaceApp.workspace.id}
          dialogs={workspace.dialogs}
        />
      )}
      {integration && connecting && (
        <Dialog
          open
          title={`Connect ${app.name}`}
          leading={<BrandMark providerId={app.providerId} icon={app.icon} />}
          description={`Review access before continuing to ${app.name}.`}
          confirmLabel='Continue'
          confirmDisabled={pending || !isConnectable(integration)}
          onOpenChange={setConnecting}
          onConfirm={onConnect}
        >
          <ConnectionAccess
            permissions={integration.requestedScopes ?? integration.searchReads}
            title={
              integration.requestedScopes?.length ? 'Requested permissions' : 'Connection access'
            }
          />
        </Dialog>
      )}
    </>
  )
}

/**
 * Why a workspace app offers no way to connect, on its disabled Connect: one this deployment has not
 * configured, one whose catalog lists connections this page cannot complete, or one that takes an
 * API key the viewer may not save as a workspace secret.
 */
function workspaceUnavailableReason(scope: WorkspaceAppScope | undefined) {
  if (!scope) return undefined
  if (scope.app.access === 'unconfigured') return UNCONFIGURED_APP_REASON
  return scope.app.credentialProviders.length
    ? 'This app has no connection you can add here.'
    : 'You can’t add secrets in this workspace.'
}
