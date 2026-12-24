import type { QueryClient } from '@tanstack/react-query'
import { personalCredentialKeys } from '@/hooks/queries/personal-credentials'
import { gleanImportKeys } from '@/hooks/queries/utils/glean-import-keys'
import { mcpKeys } from '@/hooks/queries/utils/mcp-keys'
import { organizationAccountsKeys } from '@/hooks/queries/utils/organization-accounts-keys'
import { personalSearchIntegrationKeys } from '@/hooks/queries/utils/personal-search-integration-keys'
import { resetOrganizationSearchAccess } from '@/hooks/queries/utils/reset-organization-search-access'
import { invalidateSelectorQueries } from '@/hooks/queries/utils/selector-keys'

/** Refreshes every view of an organization's connected accounts after some were disconnected. */
export async function invalidateDisconnectedAccounts(
  queryClient: QueryClient,
  organizationId: string
) {
  await Promise.all([
    resetOrganizationSearchAccess(queryClient, organizationId),
    queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
    queryClient.invalidateQueries({ queryKey: personalSearchIntegrationKeys.lists() }),
    queryClient.invalidateQueries({ queryKey: mcpKeys.managedCatalog() }),
    invalidateSelectorQueries(queryClient),
    queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.detail(organizationId) }),
    queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.personal() }),
    queryClient.invalidateQueries({ queryKey: gleanImportKeys.organization(organizationId) }),
  ])
}
