'use client'

import dynamic from 'next/dynamic'
import {
  getOrganizationSettingsHref,
  ORGANIZATION_SETTINGS_ITEMS,
  type OrganizationSettingsSection,
} from '@/components/settings/navigation'
import { SettingsSectionProvider } from '@/components/settings/settings-panel'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'

const KnowledgeGraphs = dynamic(() =>
  import('@/app/o/[organizationId]/settings/components/knowledge-graphs').then(
    (m) => m.KnowledgeGraphs
  )
)

const OrganizationRecentlyDeleted = dynamic(() =>
  import('@/app/o/[organizationId]/settings/components/organization-recently-deleted').then(
    (m) => m.OrganizationRecentlyDeleted
  )
)

const LiveSearchSettings = dynamic(() =>
  import('@/ee/sim-search/components/integrations/live-search-settings').then(
    (m) => m.LiveSearchSettings
  )
)
const OrganizationSearchMcp = dynamic(() =>
  import('@/ee/sim-search/components/settings/organization-search-mcp').then(
    (m) => m.OrganizationSearchMcp
  )
)
const OrganizationConnectedAccounts = dynamic(() =>
  import('@/ee/credential-groups/components/organization-connected-accounts').then(
    (m) => m.OrganizationConnectedAccounts
  )
)
const OrganizationSearchSlack = dynamic(() =>
  import('@/ee/slack-search/components/organization-search-slack').then(
    (m) => m.OrganizationSearchSlack
  )
)

const OrganizationGeneral = dynamic(() =>
  import('@/app/o/[organizationId]/settings/components/organization-general/organization-general').then(
    (m) => m.OrganizationGeneral
  )
)

const TeamManagement = dynamic(() =>
  import('@/app/workspace/[workspaceId]/settings/components/team-management/team-management').then(
    (m) => m.TeamManagement
  )
)
const OrganizationWorkspaces = dynamic(() =>
  import('@/app/o/[organizationId]/settings/workspaces/organization-workspaces').then(
    (m) => m.OrganizationWorkspaces
  )
)
const Billing = dynamic(() =>
  import('@/app/workspace/[workspaceId]/settings/components/billing/billing').then((m) => m.Billing)
)
const AccessControl = dynamic(() =>
  import('@/ee/access-control/components/access-control').then((m) => m.AccessControl)
)
const AccessGrants = dynamic(() =>
  import('@/ee/access-grants/components/access-grants').then((m) => m.AccessGrants)
)
const AccessRequestsSettings = dynamic(() =>
  import('@/components/access-requests/access-requests-settings').then(
    (m) => m.AccessRequestsSettings
  )
)
const AuditLogs = dynamic(() =>
  import('@/ee/audit-logs/components/audit-logs').then((m) => m.AuditLogs)
)
const SSO = dynamic(() => import('@/ee/sso/components/sso-settings').then((m) => m.SSO))
const DataRetentionSettings = dynamic(() =>
  import('@/ee/data-retention/components/data-retention-settings').then(
    (m) => m.DataRetentionSettings
  )
)
const OrganizationMeetings = dynamic(() =>
  import('@/app/o/[organizationId]/settings/components/organization-meetings').then(
    (m) => m.OrganizationMeetings
  )
)
const DataDrainsSettings = dynamic(() =>
  import('@/ee/data-drains/components/data-drains-settings').then((m) => m.DataDrainsSettings)
)
const GleanImport = dynamic(() =>
  import('@/app/o/[organizationId]/settings/components/glean-import/glean-import').then(
    (m) => m.GleanImport
  )
)
const OrganizationApiKeys = dynamic(() =>
  import('@/app/o/[organizationId]/settings/components/organization-api-keys/organization-api-keys').then(
    (m) => m.OrganizationApiKeys
  )
)
const OrganizationSecuritySettings = dynamic(() =>
  import('@/components/settings/organization-security').then((m) => m.OrganizationSecuritySettings)
)
const UsageMonitoring = dynamic(() =>
  import('@/ee/organization-usage/components/usage-monitoring').then((m) => m.UsageMonitoring)
)

interface OrganizationSettingsProps {
  section: OrganizationSettingsSection
}

export function OrganizationSettings({ section }: OrganizationSettingsProps) {
  const { organization, viewer, meetingsAvailable } = useOrganizationContext()
  const organizationId = organization.id
  const meta = ORGANIZATION_SETTINGS_ITEMS.find(({ id }) => id === section)

  return (
    <SettingsSectionProvider section={section} meta={meta}>
      {section === 'recently-deleted' && (
        <OrganizationRecentlyDeleted
          key={organizationId}
          organizationId={organizationId}
          meetingsAvailable={meetingsAvailable}
        />
      )}
      {section === 'knowledge-graphs' && <KnowledgeGraphs organizationId={organizationId} />}
      {section === 'integrations' && <LiveSearchSettings />}
      {section === 'connected-accounts' && (
        <OrganizationConnectedAccounts organizationId={organizationId} />
      )}
      {section === 'search-mcp' && <OrganizationSearchMcp />}
      {section === 'search-slack' && <OrganizationSearchSlack />}
      {section === 'identity' && <OrganizationGeneral />}
      {section === 'members' && (
        <TeamManagement
          organizationId={organizationId}
          canInviteMembers={viewer.canInviteMembers}
          billingHref={getOrganizationSettingsHref(organizationId, 'billing')}
          memberHref={
            viewer.isAdmin
              ? (userId) => organizationRoutes(organizationId).member(userId)
              : undefined
          }
        />
      )}
      {section === 'workspaces' && <OrganizationWorkspaces organizationId={organizationId} />}
      {section === 'billing' && <Billing scope='organization' organizationId={organizationId} />}
      {section === 'access-control' && (
        <AccessControl organizationId={organizationId} isOrganizationAdmin={viewer.isAdmin} />
      )}
      {section === 'grants' && <AccessGrants organizationId={organizationId} />}
      {section === 'requests' && (
        <AccessRequestsSettings
          scope={{ kind: 'organization', organizationId }}
          reviewOrganizationId={viewer.isAdmin ? organizationId : undefined}
        />
      )}
      {section === 'audit-logs' && <AuditLogs organizationId={organizationId} />}
      {section === 'usage' && (
        <UsageMonitoring
          organizationId={organizationId}
          eventsHref={`${getOrganizationSettingsHref(organizationId, 'usage')}/events`}
          auditLogsHref={getOrganizationSettingsHref(organizationId, 'audit-logs')}
        />
      )}
      {section === 'sso' && <SSO organizationId={organizationId} />}
      {section === 'security' && <OrganizationSecuritySettings organizationId={organizationId} />}
      {section === 'data-retention' && <DataRetentionSettings organizationId={organizationId} />}
      {section === 'meetings' && <OrganizationMeetings organizationId={organizationId} />}
      {section === 'glean-import' && <GleanImport organizationId={organizationId} />}
      {section === 'data-drains' && <DataDrainsSettings organizationId={organizationId} />}
      {section === 'api-keys' && <OrganizationApiKeys organizationId={organizationId} />}
    </SettingsSectionProvider>
  )
}
