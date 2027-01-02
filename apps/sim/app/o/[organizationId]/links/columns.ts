import { Globe, Plus } from '@sim/emcn/icons'
import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** Shared by the page and its loading chrome, so the chrome matches the table. */
export const SIM_LINK_COLUMNS = [
  { id: 'name', header: 'Name' },
  { id: 'destination', header: 'Destination', widthMultiplier: 2, dropOrder: 5 },
  { id: 'description', header: 'Description', widthMultiplier: 1.4, dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 3 },
  { id: 'access', header: 'Access', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 4 },
] as const satisfies readonly ResourceColumn[]

/** One wording for a link's access limits, in the form's options and the list's Access column. */
export const SIM_LINK_ACCESS_LABELS = {
  unlisted: 'Hidden from Links',
  restrictEdit: 'Only the creator and admins can edit',
} as const

export const SIM_LINKS_SEARCH_PLACEHOLDER = 'Search links…'

export const INSTALL_EXTENSION_ACTION = { label: 'Install Sim for Chrome', icon: Globe } as const
export const NEW_SIM_LINK_ACTION = { label: 'New link', icon: Plus } as const
