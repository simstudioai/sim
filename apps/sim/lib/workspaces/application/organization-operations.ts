import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

export const organizationWorkspaceOperations = {
  list: defineOrganizationOperation({
    id: 'organization.workspaces.list',
    pageRead: true,
    contentDelivery: 'none',
    minimumRole: 'member',
    capability: 'copilot.use',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:workspaces',
    delegatedServices: ['copilot'],
  }),
  create: defineOrganizationOperation({
    id: 'organization.workspaces.create',
    contentDelivery: 'none',
    minimumRole: 'member',
    requiresSeat: true,
    capability: 'workspace.create',
    principalKinds: ['organization_delegated'],
    delegationAudience: 'sim:workspaces',
    delegatedServices: ['copilot'],
  }),
} as const

export type OrganizationWorkspaceOperation =
  (typeof organizationWorkspaceOperations)[keyof typeof organizationWorkspaceOperations]
