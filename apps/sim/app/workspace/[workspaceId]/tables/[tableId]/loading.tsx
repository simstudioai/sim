'use client'

import { Chip } from '@sim/emcn'
import { Columns3, Download, Upload } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { SettingsActionChip } from '@/components/settings/settings-header'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import {
  type BreadcrumbItem,
  PENDING_CRUMB_LABEL,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { VIEWS_MENU_PLACEHOLDER } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/views-menu'

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: 'Tables', onClick: noop },
  { label: PENDING_CRUMB_LABEL },
]

const ACTIONS: ChromeActionSpec[] = [{ label: 'Import CSV', icon: Upload, disabled: true }]

const COLUMNS_CHIP = (
  <Chip leftIcon={Columns3} mobileIconOnly>
    Columns
  </Chip>
)

const PENDING_EXPORT_CHIP = (
  <SettingsActionChip
    action={{ label: 'Export CSV', icon: Download, onSelect: noop, disabled: true }}
    mobileIconOnly
  />
)

/**
 * Paints the bar the table editor draws while its record loads (`table.tsx`): the Views
 * placeholder, Filter, Sort and Columns, then Export CSV and Import CSV disabled (the
 * permission read that may hide Export stays out of this chunk). The trail's
 * commands wait for the leaf, as they do on the loaded page.
 */
export default function TableLoading() {
  return (
    <ResourceChromeFallback
      breadcrumbs={BREADCRUMBS}
      aside={VIEWS_MENU_PLACEHOLDER}
      hasFilter
      hasSort
      asideEnd={COLUMNS_CHIP}
      optionsTrailing={PENDING_EXPORT_CHIP}
      actions={ACTIONS}
      loadingLabel='Loading table…'
    />
  )
}
