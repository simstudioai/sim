import 'server-only'
import type { Scenario } from '@/app/(product)/_fixtures'
import type { CredentialGroupsFixture } from '@/app/(product)/_lib/data/models/connected-accounts'
import {
  credentialGroupCatalog,
  credentialTypeCatalog,
} from '@/app/(product)/_lib/integrations/metadata.generated'
export function credentialGroupsData(scenario: Scenario): CredentialGroupsFixture {
  return {
    setup: scenario !== 'empty',
    canManage: true,
    catalog: [...credentialGroupCatalog],
    configured:
      scenario === 'empty'
        ? []
        : ['oauth:gmail', 'oauth:google-calendar', 'oauth:slack', 'mcp:fireflies'],
    credentialTypes: [...credentialTypeCatalog],
    slackTeams:
      scenario === 'empty'
        ? []
        : scenario === 'stress'
          ? ['Customer operations', 'Engineering', 'Product']
          : ['Sim Enterprise'],
    workspaces: [
      { id: 'operations', name: 'Workspace' },
      { id: 'revenue', name: 'Revenue operations' },
      { id: 'research', name: 'Research' },
    ],
    grants:
      scenario === 'empty'
        ? []
        : [
            { workspaceId: 'operations', types: 'all' },
            { workspaceId: 'research', types: ['oauth:gmail'] },
          ],
    people:
      scenario === 'empty'
        ? []
        : [
            {
              id: 'emir',
              email: 'emir@example.com',
              status: 'connected',
              accounts: ['Gmail', 'Fireflies'],
              requestedByWorkflow: false,
              emailed: true,
              remindable: false,
            },
            {
              id: 'jo',
              email: 'jo@example.test',
              status: 'invited',
              accounts: [],
              requestedByWorkflow: false,
              emailed: true,
              remindable: true,
            },
            ...(scenario === 'stress'
              ? Array.from({ length: 64 }, (_, i) => ({
                  id: `operations-member-${i + 1}`,
                  email: `operations.member.${i + 1}@example.test`,
                  status: 'requested' as const,
                  accounts: [],
                  requestedByWorkflow: true,
                  emailed: false,
                  remindable: true,
                }))
              : []),
          ],
  }
}
