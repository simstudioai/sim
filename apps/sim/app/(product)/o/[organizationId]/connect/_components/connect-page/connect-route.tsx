'use client'

import { type ReactNode, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { FailureNotice } from '@sim/emcn/status'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { SavedAccountModal } from '@/app/(product)/_components/service-account-modal/saved-account-modal'
import { AccessRequired } from '@/app/(product)/_components/workspace/access-required/access-required'
import {
  defaultIntegrationPaths,
  useIntegrationActions,
  useIntegrationsOAuthReturn,
  useMemberIntegrations,
} from '@/app/(product)/_lib/data/integrations'
import {
  connectHref,
  connectPageParams,
  connectParams,
  serializeConnectPage,
} from '@/app/(product)/_lib/integrations/connect-navigation'
import {
  findWorkspaceApp,
  type WorkspaceAppDetail,
} from '@/app/(product)/_lib/integrations/workspace-catalog'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { GENERIC_SECRETS_SEGMENT } from '@/app/(product)/_lib/shared/integrations'
import { compareText } from '@/app/(product)/_lib/shared/time'
import type { LiveTab } from '@/app/(product)/o/[organizationId]/connect/_components/connect-directory/connect-directory'
import { ConnectMcp } from '@/app/(product)/o/[organizationId]/connect/_components/connect-mcp/connect-mcp'
import {
  ConnectHeading,
  ConnectPage,
} from '@/app/(product)/o/[organizationId]/connect/_components/connect-page/connect-page'
import { CreateSecretModal } from '@/app/(product)/o/[organizationId]/connect/_components/create-secret-modal/create-secret-modal'
import { IntegrationDetails } from '@/app/(product)/o/[organizationId]/connect/_components/integration-details/integration-details'
import { IntegrationList } from '@/app/(product)/o/[organizationId]/connect/_components/integration-list/integration-list'
import { McpDetails } from '@/app/(product)/o/[organizationId]/connect/_components/mcp-details/mcp-details'
import { MemberSecrets } from '@/app/(product)/o/[organizationId]/connect/_components/member-secrets/member-secrets'
import { ProviderHeading } from '@/app/(product)/o/[organizationId]/connect/_components/provider-heading/provider-heading'
import { LiveGroup } from '@/app/(product)/o/[organizationId]/connect/_components/resource-list/resource-list'
import { SkillDetails } from '@/app/(product)/o/[organizationId]/connect/_components/skill-details/skill-details'
import { ToolPermissionsPanel } from '@/app/(product)/o/[organizationId]/connect/_components/tool-permissions/tool-permissions-panel'
import {
  type ConnectWorkspaceScope,
  useWorkspaceDirectory,
} from '@/app/(product)/o/[organizationId]/connect/_components/workspace-directory/workspace-directory'
import {
  IntegrationAccessRequest,
  RestrictedIntegration,
} from '@/app/(product)/o/[organizationId]/connect/_components/workspace-integration-details/workspace-integration-details'
import { WorkspaceSecretPage } from '@/app/(product)/o/[organizationId]/connect/_components/workspace-integration-details/workspace-secret-page'

export interface ConnectRouteProps {
  organizationId: string
  /** Whether the organization keeps member-scoped accounts the viewer may connect. */
  member: boolean
  /** The `/connect/[provider]` segment; absent on the index. */
  section?: string
  /** The host's confirmation of a connection a link asked for. */
  connectionRequest?: ReactNode
  /** The host's handoff from Slack onboarding, beside the heading. */
  handoff?: ReactNode
  /** The workspace whose apps, credentials, skills and MCPs the page lists. */
  workspace: ConnectWorkspaceScope
  /** The app the `[provider]` segment names in that workspace's catalog. */
  workspaceDetail?: WorkspaceAppDetail
}

/**
 * Integrations on live data: one directory and one app page over the member's own accounts, where
 * the organization keeps them, and the chosen workspace's apps, credentials, skills and MCPs, with
 * a workspace secret that holds no app's key opening in place on the Credentials tab. Each source
 * reads, fails and retries on its own.
 */
export function ConnectRoute({
  organizationId,
  member,
  section,
  connectionRequest,
  handoff,
  workspace: workspaceScope,
  workspaceDetail,
}: ConnectRouteProps) {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const [pageView, setPageView] = useQueryStates(connectPageParams, {
    history: 'replace',
    shallow: true,
  })
  const [connectingMcp, setConnectingMcp] = useState(false)
  const [creatingSecret, setCreatingSecret] = useState(false)
  const [{ q, order, tab, resource }] = useQueryStates(connectParams)
  const memberIntegrations = useMemberIntegrations(member ? organizationId : undefined)
  const { genericSecrets, inventory, policies, secrets } = memberIntegrations
  // A member integration the workspace catalog also lists takes the catalog app's id, so the app
  // lists once and its page, which the server canonicalizes to that id, finds both kinds of credential.
  const integrations = memberIntegrations.integrations.map((item) => {
    const app = findWorkspaceApp(workspaceScope.apps, item.id)
    return app && app.id !== item.id ? { ...item, id: app.id } : item
  })
  const actions = useIntegrationActions(organizationId, { enabled: member })
  const defaults = defaultIntegrationPaths(organizationId)
  const directory = useWorkspaceDirectory(defaults.index, workspaceScope, section ? null : tab)
  const { workspace, connections, view, mcps, skills, restrictions } = directory
  useIntegrationsOAuthReturn(workspace?.id)
  const { account, clearAccount, serialize } = view
  const indexHref = directory.keep(connectHref(defaults.index, params))
  const memberSecretsHref = directory.keep(connectHref(defaults.memberSecrets, params))
  const accountHref = (id: string) => (credentialId: string) =>
    serialize(directory.appHref(id), { account: credentialId })
  const memberSettled = !member || Boolean(inventory.data || inventory.error)
  /** The access prompt where the viewer's permission group hides the workspace's Integrations. */
  const integrationsPrompt = directory.integrationsWithheld && workspace && (
    <AccessRequired
      workspaceId={workspace.id}
      configKey='hideIntegrationsTab'
      onRefresh={router.refresh}
    />
  )
  const memberPending = member && (inventory.isPending || policies.isPending)

  const failures = (
    <>
      {[
        { query: inventory, message: 'Could not load your connections' },
        { query: policies, message: 'Could not load Search connections' },
        { query: secrets, message: 'Could not load secret connections' },
        { query: connections.credentials, message: 'Could not load workspace credentials' },
      ].map(
        ({ query, message }) =>
          query.error && (
            <FailureNotice
              key={message}
              message={message}
              retrying={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          )
      )}
    </>
  )

  /** An MCP server opens in place on the MCPs tab, as a skill does on the Skills tab (L483). */
  const mcpLink = (resource: string | null) =>
    serializeConnectPage(hrefFor(pathname), { ...pageView, resource, resourceTab: null })
  const openMcp = (resource: string | null) =>
    void setPageView({ resource, resourceTab: null }, { history: 'push', scroll: false })
  if (!section && tab === 'mcps' && resource && mcps && workspace)
    return (
      <ConnectPage>
        <McpDetails
          key={`${workspace.id}:${resource}`}
          workspaceId={workspace.id}
          serverId={resource}
          backHref={mcpLink(null)}
          onBack={() => openMcp(null)}
        />
      </ConnectPage>
    )

  // A skill the URL opens waits for the permission group, so the index never shows first.
  if (!section && tab === 'skills' && resource && !restrictions.settled) return null

  if (!section && tab === 'credentials' && account && workspace && !directory.integrationsWithheld)
    return (
      <ConnectPage back={{ href: indexHref }}>
        {failures}
        <WorkspaceSecretPage
          workspace={workspace}
          credentialId={account}
          credentials={directory.credentials}
          credentialsHref={indexHref}
          onDelete={connections.disconnect}
          onLeft={clearAccount}
        />
      </ConnectPage>
    )

  if (!section && skills?.detail)
    return (
      <ConnectPage>
        <SkillDetails
          key={`${skills.detail.workspaceId}:${skills.detail.skillId ?? 'new'}`}
          workspaceId={skills.detail.workspaceId}
          skillId={skills.detail.skillId}
          backHref={skills.detailBackHref}
          onBack={skills.closeDetail}
          onCreated={skills.created}
        />
      </ConnectPage>
    )

  if (!section) {
    const term = q.trim().toLowerCase()
    const servers = (mcps?.servers ?? [])
      .filter((server) => `${server.name} ${server.description}`.toLowerCase().includes(term))
      .sort((a, b) => (order === 'asc' ? 1 : -1) * compareText(a.name, b.name))
    const skillsTab: LiveTab | undefined = skills && {
      actions: skills.canCreate && (
        <Button variant='outline' onClick={() => skills.open('new')}>
          Create skill
        </Button>
      ),
      content: skills.query.error ? (
        <FailureNotice
          message='Could not load skills'
          retrying={skills.query.isFetching}
          onRetry={() => void skills.query.refetch()}
        />
      ) : (
        <LiveGroup
          title='Shared'
          empty={q.trim() ? 'No matching skills' : 'No shared skills yet'}
          glyph='I044'
          rows={skills.rows}
          onOpen={(row) => skills.open(row.id)}
        />
      ),
    }
    const mcpTab: LiveTab | undefined = mcps && {
      actions: mcps.canConnect && (
        <Button variant='outline' onClick={() => setConnectingMcp(true)}>
          Connect MCP
        </Button>
      ),
      content: mcps.query.error ? (
        <FailureNotice
          message='Could not load MCP servers'
          retrying={mcps.query.isFetching}
          onRetry={() => void mcps.query.refetch()}
        />
      ) : (
        <LiveGroup
          title='Shared'
          empty={q.trim() ? 'No matching MCPs' : 'No shared MCPs yet'}
          glyph='I126'
          rows={servers.map((server) => ({ ...server, href: mcpLink(server.id) }))}
          onOpen={(server) => openMcp(server.id)}
        />
      ),
    }
    return (
      <ConnectPage>
        <ConnectHeading handoff={handoff} />
        {connectionRequest}
        {failures}
        {tab !== 'skills' && tab !== 'mcps' && integrationsPrompt}
        <IntegrationList
          integrations={integrations}
          workspaceApps={directory.summaries}
          workspaceCredentials={directory.credentialLinks}
          secrets={genericSecrets}
          integrationHref={directory.appHref}
          secretsHref={
            genericSecrets?.mode === 'member'
              ? memberSecretsHref
              : directory.appHref(GENERIC_SECRETS_SEGMENT)
          }
          skills={skillsTab}
          mcps={mcpTab}
          onCreateSecret={directory.canAddSecrets ? () => setCreatingSecret(true) : undefined}
          scope={
            workspace && {
              label: 'Workspace',
              choices: directory.workspaces.map((item) => ({ label: item.name, value: item.id })),
              selected: workspace.id,
              onChange: view.chooseWorkspace,
            }
          }
        />
        {connectingMcp && workspace && (
          <ConnectMcp workspaceId={workspace.id} onClose={() => setConnectingMcp(false)} />
        )}
        {creatingSecret && workspace && (
          <CreateSecretModal
            workspaceId={workspace.id}
            title='Create secret'
            confirmLabel='Create secret'
            describe
            onClose={() => setCreatingSecret(false)}
          />
        )}
        {directory.requested && workspace && (
          <IntegrationAccessRequest
            key={directory.requested.id}
            app={directory.requested}
            workspaceId={workspace.id}
            onClose={directory.closeRequest}
          />
        )}
      </ConnectPage>
    )
  }

  const integration = integrations.find((item) => item.id === section)
  const named = integration ?? workspaceDetail
  const back = account && named ? { href: directory.appHref(named.id) } : { href: indexHref }
  const disconnect = async (credentialId: string) => {
    if (integration?.accounts.some((item) => item.id === credentialId))
      await actions.disconnect(credentialId)
    else await connections.disconnect(credentialId)
    if (account === credentialId) clearAccount()
  }
  const unavailable = <EmptyState title='This integration is no longer available.' />

  if (section === GENERIC_SECRETS_SEGMENT)
    return (
      <ConnectPage back={back}>
        {failures}
        {genericSecrets ? (
          <>
            <ProviderHeading name={genericSecrets.name} description={genericSecrets.description} />
            <MemberSecrets source={genericSecrets} editorHref={memberSecretsHref} />
          </>
        ) : (
          !secrets.error && !secrets.isPending && unavailable
        )}
      </ConnectPage>
    )

  if (memberSettled && !integration && integrationsPrompt)
    return (
      <ConnectPage back={back}>
        {failures}
        {integrationsPrompt}
      </ConnectPage>
    )

  const workspaceApp =
    workspace &&
    workspaceDetail &&
    !directory.integrationsWithheld &&
    workspaceDetail.access !== 'restricted' &&
    !connections.credentials.error
      ? {
          app: workspaceDetail,
          workspace,
          credentials: directory.credentials,
          canAddSecret: directory.canAddSecrets,
        }
      : undefined
  const integrationHref = named ? directory.appHref(named.id) : indexHref
  const onConnect = () => {
    if (integration?.connectionTarget) actions.connect(integration.connectionTarget)
  }
  const renderToolPermissions = (credentialId: string) => (
    <ToolPermissionsPanel
      key={credentialId}
      organizationId={organizationId}
      credentialId={credentialId}
    />
  )

  const restricted = !integration && workspace && workspaceDetail?.access === 'restricted'

  return (
    <>
      <ConnectPage back={back}>
        {failures}
        {memberSettled &&
          (restricted ? (
            <RestrictedIntegration app={workspaceDetail} workspaceId={workspace.id} />
          ) : integration || workspaceApp ? (
            <IntegrationDetails
              key={`${workspace?.id ?? ''}:${named?.id ?? ''}`}
              integration={integration}
              workspaceApp={workspaceApp}
              accountId={account}
              integrationHref={integrationHref}
              accountHref={accountHref(named?.id ?? '')}
              pending={actions.pending || connections.pending}
              onConnect={onConnect}
              onReconnect={actions.reconnect}
              onDisconnect={disconnect}
              onLeave={clearAccount}
              renderToolPermissions={renderToolPermissions}
            />
          ) : (
            !memberPending &&
            !inventory.error &&
            !policies.error &&
            !connections.credentials.error &&
            unavailable
          ))}
      </ConnectPage>
      {actions.savedConnection && (
        <SavedAccountModal
          organizationId={organizationId}
          connection={actions.savedConnection}
          onClose={actions.closeSavedConnection}
        />
      )}
    </>
  )
}
