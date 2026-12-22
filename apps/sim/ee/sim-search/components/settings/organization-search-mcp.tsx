'use client'

import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { OrganizationSearchApps } from '@/ee/sim-search/components/settings/organization-search-apps'
import { SearchMcpConnection } from '@/ee/sim-search/components/settings/search-mcp-connection'
import { getSearchMcpUrl } from '@/ee/sim-search/lib/mcp/urls'

export function OrganizationSearchMcp() {
  const { organization, viewer } = useOrganizationContext()

  return (
    <div className='flex max-w-xl flex-col gap-8'>
      {viewer.canUseSearchMcp ? (
        <div className='flex flex-col gap-4'>
          <SearchMcpConnection
            key={organization.id}
            endpoint={getSearchMcpUrl(organization.id)}
            allowedApps={viewer.allowedOAuthApps}
          />
        </div>
      ) : (
        <p className='text-sm text-[var(--text-muted)]'>
          Search MCP is turned off for your organization. Contact an organization admin to turn it
          on.
        </p>
      )}
      {viewer.isAdmin && <OrganizationSearchApps organizationId={organization.id} />}
    </div>
  )
}
