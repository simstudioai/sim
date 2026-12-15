import type { SearchIntegrationStatus } from '@/lib/api/contracts/knowledge/search-integrations'

/** An integration's Search approval and policy, as the policy dialog edits it. */
export type SearchIntegrationApproval = Pick<
  SearchIntegrationStatus,
  'connectorType' | 'approved' | 'policy'
>
