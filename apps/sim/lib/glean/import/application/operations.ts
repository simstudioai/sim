import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'

const member = { minimumRole: 'member', principalKinds: ['session'] } as const
const admin = { minimumRole: 'admin', principalKinds: ['session'] } as const

/**
 * A person imports only their own Glean, so membership admits the caller and everything else is
 * found through their own import. Admins set it up for everyone and see counts, never items.
 */
export const gleanImportOperations = {
  // permission-group-exempt: people reach only their own import, whose writer checks what each kind of thing it makes needs.
  read: defineOrganizationOperation({
    id: 'organization.glean_import.read',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people reach only their own import, whose writer checks what each kind of thing it makes needs.
  start: defineOrganizationOperation({
    id: 'organization.glean_import.start',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people choose only what their own import brings over.
  updateSelection: defineOrganizationOperation({
    id: 'organization.glean_import.selection.update',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: people tick off only what their own import left them to do.
  updateItem: defineOrganizationOperation({
    id: 'organization.glean_import.item.update',
    capability: 'none',
    ...member,
  }),
  // permission-group-exempt: setting up the organization's import takes administrator authority.
  readSettings: defineOrganizationOperation({
    id: 'organization.glean_import.settings.read',
    capability: 'none',
    ...admin,
  }),
  // permission-group-exempt: setting up the organization's import takes administrator authority.
  updateSettings: defineOrganizationOperation({
    id: 'organization.glean_import.settings.update',
    capability: 'none',
    ...admin,
  }),
  // permission-group-exempt: who has imported is counts per member, under administrator authority.
  readAdoption: defineOrganizationOperation({
    id: 'organization.glean_import.adoption.read',
    capability: 'none',
    ...admin,
  }),
  // permission-group-exempt: reminding members takes administrator authority.
  remind: defineOrganizationOperation({
    id: 'organization.glean_import.adoption.remind',
    capability: 'none',
    ...admin,
  }),
  // permission-group-exempt: the organization's import brings only what its administrators choose.
  readOrganization: defineOrganizationOperation({
    id: 'organization.glean_import.organization.read',
    capability: 'none',
    ...admin,
  }),
  // permission-group-exempt: the organization's import brings only what its administrators choose.
  startOrganization: defineOrganizationOperation({
    id: 'organization.glean_import.organization.start',
    capability: 'none',
    ...admin,
  }),
} as const
