'use client'

import dynamic from 'next/dynamic'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { getSettingsPermissionConfigKey } from '@/components/settings/navigation'
import { SettingsSectionProvider } from '@/components/settings/settings-panel'
import { useSession } from '@/lib/auth/client'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { General } from '@/app/workspace/[workspaceId]/settings/components/general/general'
import {
  getSettingsSectionMeta,
  type SettingsSection,
} from '@/app/workspace/[workspaceId]/settings/navigation'
import { SECTION_MODULES } from '@/app/workspace/[workspaceId]/settings/section-warmers'
import { useCaptureWhenReady } from '@/hooks/use-capture-when-ready'

const Admin = dynamic(() => SECTION_MODULES.admin().then((m) => m.Admin))
const ApiKeys = dynamic(() => SECTION_MODULES.apikeys().then((m) => m.ApiKeys))
const BYOK = dynamic(() => SECTION_MODULES.byok().then((m) => m.BYOK))
const Forks = dynamic(() => SECTION_MODULES.forks().then((m) => m.Forks))
const SecretsManager = dynamic(() => SECTION_MODULES.secrets().then((m) => m.SecretsManager))
const Sandboxes = dynamic(() => SECTION_MODULES.sandboxes().then((m) => m.Sandboxes))
const CustomTools = dynamic(() => SECTION_MODULES['custom-tools']().then((m) => m.CustomTools))
const Inbox = dynamic(() => SECTION_MODULES.inbox().then((m) => m.Inbox))
const MCP = dynamic(() => SECTION_MODULES.mcp().then((m) => m.MCP))
const RecentlyDeleted = dynamic(() =>
  SECTION_MODULES['recently-deleted']().then((m) => m.RecentlyDeleted)
)
const Billing = dynamic(() => SECTION_MODULES.billing().then((m) => m.Billing))
const Teammates = dynamic(() => SECTION_MODULES.teammates().then((m) => m.Teammates))
const WorkflowMcpServers = dynamic(() =>
  SECTION_MODULES['workflow-mcp-servers']().then((m) => m.WorkflowMcpServers)
)
const AccessRequestsSettings = dynamic(() =>
  SECTION_MODULES.requests().then((m) => m.AccessRequestsSettings)
)
const CustomBlocks = dynamic(() => SECTION_MODULES['custom-blocks']().then((m) => m.CustomBlocks))
const Desktop = dynamic(() => SECTION_MODULES.desktop().then((m) => m.Desktop))
const Browser = dynamic(() => SECTION_MODULES.browser().then((m) => m.Browser))
const WorkspaceGeneral = dynamic(() => SECTION_MODULES.workspace().then((m) => m.WorkspaceGeneral))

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
  const effectiveSection =
    !billingEnabled && section === 'billing'
      ? 'general'
      : section === 'admin' && !sessionLoading && !isAdminRole
        ? 'general'
        : section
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
      />
    </SettingsSectionProvider>
  )
}

interface SettingsSectionBodyProps {
  section: SettingsSection
  organizationId: string | null
  workspaceId: string
  isHostOrganizationAdmin: boolean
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
}: SettingsSectionBodyProps) {
  switch (section) {
    case 'general':
      return <General />
    case 'workspace':
      return <WorkspaceGeneral />
    case 'desktop':
      return <Desktop />
    case 'browser':
      return <Browser />
    case 'secrets':
      return <SecretsManager />
    case 'requests':
      return organizationId ? (
        <AccessRequestsSettings
          scope={{ kind: 'workspace', workspaceId }}
          reviewOrganizationId={isHostOrganizationAdmin ? organizationId : undefined}
        />
      ) : null
    case 'custom-blocks':
      return <CustomBlocks />
    case 'apikeys':
      return <ApiKeys scope='workspace' />
    case 'billing':
      return (
        <Billing
          scope='account'
          creditUsageHref={`/workspace/${workspaceId}/settings/billing/credit-usage`}
        />
      )
    case 'teammates':
      return <Teammates />
    /**
     * Organization sections: in an organization's workspace the page redirects them to the
     * organization's own settings, and a personal workspace has no organization to show.
     */
    case 'connected-accounts':
    case 'access-control':
    case 'audit-logs':
    case 'usage':
    case 'organization':
    case 'sso':
    case 'data-retention':
    case 'data-drains':
    case 'security':
      return null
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
    case 'admin':
      return <Admin />
    default:
      section satisfies never
      return null
  }
}
