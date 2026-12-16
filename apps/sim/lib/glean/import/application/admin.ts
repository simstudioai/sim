import { AuditAction, AuditResourceType } from '@sim/audit'
import type { CursorKey } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import {
  type GleanAdoptionState,
  listAdoptionMembers,
  readAdoption,
  remindMembers,
} from '@/lib/glean/import/adoption'
import { type OrganizationInput, requireEnabled } from '@/lib/glean/import/application/inputs'
import { gleanImportOperations } from '@/lib/glean/import/application/operations'
import { notSetUp } from '@/lib/glean/import/errors'
import { readSettings, saveSettings } from '@/lib/glean/import/settings'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import { areMemberWorkspacesEnabled } from '@/lib/workspaces/member-workspaces/find'

/** What the settings page also has to know, which other settings decide. */
async function readSurroundings(organizationId: string) {
  const [registered, personalWorkspacesEnabled] = await Promise.all([
    gleanImportWiring.source.isRegistered(organizationId),
    areMemberWorkspacesEnabled(organizationId),
  ])
  return { registered, personalWorkspacesEnabled }
}

export const getGleanImportSettings = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.readSettings,
  authorizeResource: requireEnabled,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    const [surroundings, settings] = await Promise.all([
      readSurroundings(input.organizationId),
      readSettings(input.organizationId),
    ])
    return { ...surroundings, settings }
  },
})

interface SettingsInput extends OrganizationInput {
  enabled?: boolean
  syncIntervalMinutes?: number
}

export const updateGleanImportSettings = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.updateSettings,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<SettingsInput>) {
    const { organizationId, enabled, syncIntervalMinutes } = input
    const settings = await saveSettings(organizationId, context.userId, {
      enabled,
      syncIntervalMinutes,
    })
    return { ...(await readSurroundings(organizationId)), settings }
  },
  projectAudit: ({ input: { organizationId, enabled, syncIntervalMinutes } }) => ({
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: 'Updated the import from Glean',
    metadata: { changes: { enabled, syncIntervalMinutes } },
  }),
})

export const getGleanImportAdoption = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.readAdoption,
  authorizeResource: requireEnabled,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    const [registered, adoption] = await Promise.all([
      gleanImportWiring.source.isRegistered(input.organizationId),
      readAdoption(input.organizationId),
    ])
    return { ...adoption, registered }
  },
})

interface MembersInput extends OrganizationInput {
  state?: GleanAdoptionState
  cursorKeys?: CursorKey[]
}

export const listGleanImportAdoptionMembers = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.readAdoption,
  authorizeResource: requireEnabled,
  execute: ({ input }: OrganizationUseCaseContext<MembersInput>) =>
    listAdoptionMembers(input.organizationId, input),
})

export const remindGleanImportMembers = defineAuthorizedOrganizationUseCase({
  operation: gleanImportOperations.remind,
  authorizeResource: requireEnabled,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput & { userIds?: string[] }>) {
    /** Nobody reminded now could sign in. */
    if (!(await gleanImportWiring.source.isRegistered(input.organizationId))) throw notSetUp()
    return remindMembers(input.organizationId, input.userIds)
  },
  projectAudit: ({ input: { organizationId }, result: { reminded } }) =>
    reminded === 0
      ? []
      : {
          action: AuditAction.ORGANIZATION_UPDATED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: organizationId,
          description: 'Reminded members to import from Glean',
          metadata: { reminded },
        },
})
