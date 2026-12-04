'use client'

import dynamic from 'next/dynamic'
import { getSettingsPermissionConfigKey } from '@/components/settings/navigation'
import { useSession } from '@/lib/auth/client'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { General } from '@/app/workspace/[workspaceId]/settings/components/general/general'
import { SettingsSectionProvider } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  getSettingsSectionMeta,
  type SettingsSection,
} from '@/app/workspace/[workspaceId]/settings/navigation'
import { SECTION_MODULES } from '@/app/workspace/[workspaceId]/settings/section-warmers'
import { PermissionAccessBoundary } from '@/ee/access-requests/components/permission-access-boundary'
import { useCaptureWhenReady } from '@/hooks/use-capture-when-ready'

const Admin = dynamic(() => SECTION_MODULES.admin().then((m) => m.Admin))
const ApiKeys = dynamic(() => SECTION_MODULES.apikeys().then((m) => m.ApiKeys))
const BYOK = dynamic(() => SECTION_MODULES.byok().then((m) => m.BYOK))
const Forks = dynamic(() => SECTION_MODULES.forks().then((m) => m.Forks))
const Secrets = dynamic(() => SECTION_MODULES.secrets().then((m) => m.Secrets))
const OrganizationConnectedAccounts = dynamic(() =>
  SECTION_MODULES['connected-accounts']().then((m) => m.OrganizationConnectedAccounts)
)
const Sandboxes = dynamic(() => SECTION_MODULES.sandboxes().then((m) => m.Sandboxes))
const CustomTools = dynamic(() => SECTION_MODULES['custom-tools']().then((m) => m.CustomTools))
const Inbox = dynamic(() => SECTION_MODULES.inbox().then((m) => m.Inbox))
const MCP = dynamic(() => SECTION_MODULES.mcp().then((m) => m.MCP))
const Mothership = dynamic(() => SECTION_MODULES.mothership().then((m) => m.Mothership))
const RecentlyDeleted = dynamic(() =>
  SECTION_MODULES['recently-deleted']().then((m) => m.RecentlyDeleted)
)
const SelfHost = dynamic(() => SECTION_MODULES['self-host']().then((m) => m.SelfHost))
const Billing = dynamic(() => SECTION_MODULES.billing().then((m) => m.Billing))
const Teammates = dynamic(() => SECTION_MODULES.teammates().then((m) => m.Teammates))
const TeamManagement = dynamic(() => SECTION_MODULES.organization().then((m) => m.TeamManagement))
const WorkflowMcpServers = dynamic(() =>
  SECTION_MODULES['workflow-mcp-servers']().then((m) => m.WorkflowMcpServers)
)
const AccessControl = dynamic(() =>
  SECTION_MODULES['access-control']().then((m) => m.AccessControl)
)
const AccessRequestsSettings = dynamic(() =>
  SECTION_MODULES.requests().then((m) => m.AccessRequestsSettings)
)
const CustomBlocks = dynamic(() => SECTION_MODULES['custom-blocks']().then((m) => m.CustomBlocks))
const AuditLogs = dynamic(() => SECTION_MODULES['audit-logs']().then((m) => m.AuditLogs))
const SSO = dynamic(() => SECTION_MODULES.sso().then((m) => m.SSO))
const DataRetentionSettings = dynamic(() =>
  SECTION_MODULES['data-retention']().then((m) => m.DataRetentionSettings)
)
const DataDrainsSettings = dynamic(() =>
  SECTION_MODULES['data-drains']().then((m) => m.DataDrainsSettings)
)
const OrganizationSecuritySettings = dynamic(() =>
  SECTION_MODULES.security().then((m) => m.OrganizationSecuritySettings)
)
const UsageMonitoring = dynamic(() => SECTION_MODULES.usage().then((m) => m.UsageMonitoring))
const Desktop = dynamic(() => SECTION_MODULES.desktop().then((m) => m.Desktop))
const Browser = dynamic(() => SECTION_MODULES.browser().then((m) => m.Browser))
const Terminal = dynamic(() => SECTION_MODULES.terminal().then((m) => m.Terminal))

interface SettingsPageProps {
  section: SettingsSection
}

export function SettingsPage(props: SettingsPageProps) {
  const configKey = getSettingsPermissionConfigKey(props.section)
  if (!configKey) return <SettingsPageContent {...props} />
  return (
    <PermissionAccessBoundary configKey={configKey}>
      <SettingsPageContent {...props} />
    </PermissionAccessBoundary>
  )
}

function SettingsPageContent({ section }: SettingsPageProps) {
  const { data: session, isPending: sessionLoading } = useSession()
  const hostContext = useWorkspaceHostContext()
  const { billingEnabled } = useDeploymentShape()

  const isAdminRole = session?.user?.role === 'admin'
  const normalizedSection: SettingsSection =
    (section as string) === 'subscription' ? 'billing' : section
  const effectiveSection =
    !billingEnabled && normalizedSection === 'billing'
      ? 'general'
      : normalizedSection === 'admin' && !sessionLoading && !isAdminRole
        ? 'general'
        : normalizedSection === 'mothership' && !sessionLoading && !isAdminRole
          ? 'general'
          : normalizedSection
  const organizationId = hostContext.hostOrganizationId
  const meta = getSettingsSectionMeta(effectiveSection)

  useCaptureWhenReady(
    'settings_tab_viewed',
    sessionLoading ? null : { plane: 'workspace', section: effectiveSection },
    effectiveSection
  )

  return (
    <SettingsSectionProvider section={effectiveSection} meta={meta ?? undefined}>
      <SettingsSectionBody
        section={effectiveSection}
        organizationId={organizationId}
        workspaceId={hostContext.workspace.id}
        isHostOrganizationAdmin={hostContext.viewer.isHostOrganizationAdmin}
        billingEnabled={billingEnabled}
      />
    </SettingsSectionProvider>
  )
}

interface SettingsSectionBodyProps {
  section: SettingsSection
  organizationId: string | null
  workspaceId: string
  isHostOrganizationAdmin: boolean
  billingEnabled: boolean
}

/**
 * The one place a section id becomes its page. Exhaustive over {@link SettingsSection}: a new
 * section fails compilation here until it renders something.
 */
function SettingsSectionBody({
  section,
  organizationId,
  workspaceId,
  isHostOrganizationAdmin,
  billingEnabled,
}: SettingsSectionBodyProps) {
  switch (section) {
    case 'general':
      return <General />
    case 'desktop':
      return <Desktop />
    case 'browser':
      return <Browser />
    case 'terminal':
      return <Terminal />
    case 'secrets':
      return <Secrets />
    case 'connected-accounts':
      return organizationId ? (
        <OrganizationConnectedAccounts organizationId={organizationId} />
      ) : null
    case 'access-control':
      return organizationId ? (
        <AccessControl
          organizationId={organizationId}
          isOrganizationAdmin={isHostOrganizationAdmin}
          requestsHref={`/workspace/${workspaceId}/settings/requests`}
        />
      ) : null
    case 'requests':
      return organizationId ? (
        <AccessRequestsSettings
          scope={{ kind: 'workspace', workspaceId }}
          reviewOrganizationId={isHostOrganizationAdmin ? organizationId : undefined}
        />
      ) : null
    case 'custom-blocks':
      return <CustomBlocks />
    case 'audit-logs':
      return organizationId ? <AuditLogs organizationId={organizationId} /> : null
    case 'usage':
      return organizationId ? (
        <UsageMonitoring
          organizationId={organizationId}
          eventsHref={`/workspace/${workspaceId}/settings/usage/events`}
          auditLogsHref={`/workspace/${workspaceId}/settings/audit-logs`}
        />
      ) : null
    case 'apikeys':
      return <ApiKeys scope='combined' />
    case 'billing':
      return billingEnabled ? (
        <Billing
          scope={organizationId ? 'organization' : 'account'}
          organizationId={organizationId ?? undefined}
          creditUsageHref={`/workspace/${workspaceId}/settings/billing/credit-usage`}
        />
      ) : null
    case 'teammates':
      return <Teammates />
    case 'organization':
      return organizationId ? (
        <TeamManagement
          organizationId={organizationId}
          billingHref={`/workspace/${workspaceId}/settings/billing`}
        />
      ) : null
    case 'sso':
      return organizationId ? <SSO organizationId={organizationId} /> : null
    case 'data-retention':
      return organizationId ? <DataRetentionSettings organizationId={organizationId} /> : null
    case 'data-drains':
      return organizationId ? <DataDrainsSettings organizationId={organizationId} /> : null
    case 'security':
      return organizationId ? (
        <OrganizationSecuritySettings organizationId={organizationId} />
      ) : null
    case 'byok':
      return <BYOK />
    case 'sandboxes':
      return <Sandboxes />
    case 'mcp':
      return <MCP />
    case 'forks':
      return <Forks />
    case 'custom-tools':
      return <CustomTools />
    case 'workflow-mcp-servers':
      return <WorkflowMcpServers />
    case 'inbox':
      return <Inbox />
    case 'recently-deleted':
      return <RecentlyDeleted />
    case 'self-host':
      return <SelfHost />
    case 'admin':
      return <Admin />
    case 'mothership':
      return <Mothership />
    default:
      section satisfies never
      return null
  }
}
