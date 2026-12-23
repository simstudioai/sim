'use client'

import { EmptyLine } from '@sim/emcn'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { OrganizationSearchApps } from '@/ee/sim-search/components/settings/organization-search-apps'
import { SearchMcpConnection } from '@/ee/sim-search/components/settings/search-mcp-connection'
import { getSearchMcpUrl } from '@/ee/sim-search/lib/mcp/urls'

export function OrganizationSearchMcp() {
  const { organization, viewer } = useOrganizationContext()

  return (
    <SettingsPanel>
      {viewer.canUseSearchMcp ? (
        <SettingsSection label='Connect an app'>
          <SearchMcpConnection
            key={organization.id}
            endpoint={getSearchMcpUrl(organization.id)}
            allowedApps={viewer.allowedOAuthApps}
          />
        </SettingsSection>
      ) : (
        <EmptyLine>An organization admin has turned off Search MCP</EmptyLine>
      )}
      {viewer.isAdmin && <OrganizationSearchApps organizationId={organization.id} />}
    </SettingsPanel>
  )
}
