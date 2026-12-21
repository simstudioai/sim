import { searchSetupReturnParam } from '@/lib/knowledge/connectors/search-setup-params'
import { organizationRoutes } from '@/lib/navigation/paths'

/** Where an organization admin sets up Sim Search sources. */
export function organizationSearchSetupPath(organizationId: string): string {
  return organizationRoutes(organizationId).settingsSection('integrations')
}

/** Opens Slack account configuration and preserves the organization setup form. */
export function slackSearchSetupHref(organizationId: string, source: 'slack' | 'search'): string {
  const params = new URLSearchParams({
    [searchSetupReturnParam.key]: source,
    connectedAccounts: 'slack',
  })
  return `${organizationSearchSetupPath(organizationId)}?${params}`
}
