import { Globe, Plus } from '@sim/emcn/icons'
import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** Shared by the page and its loading chrome so the skeleton matches the table. */
export const SIM_LINK_COLUMNS = [
  { id: 'name', header: 'Name' },
  { id: 'destination', header: 'Destination', widthMultiplier: 2, dropOrder: 5 },
  { id: 'description', header: 'Description', widthMultiplier: 1.4, dropOrder: 2 },
  { id: 'owner', header: 'Created by', dropOrder: 1 },
  { id: 'access', header: 'Access', dropOrder: 3 },
  { id: 'updated', header: 'Updated', dropOrder: 4 },
] as const satisfies readonly ResourceColumn[]

export const SIM_LINKS_SEARCH_PLACEHOLDER = 'Search links…'

export const INSTALL_EXTENSION_ACTION = { label: 'Install Sim for Chrome', icon: Globe } as const
export const NEW_SIM_LINK_ACTION = { label: 'New link', icon: Plus, variant: 'primary' } as const
