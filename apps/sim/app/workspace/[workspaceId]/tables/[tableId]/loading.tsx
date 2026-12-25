'use client'

import { Chip } from '@sim/emcn'
import { Columns3, Download, Upload } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { SettingsActionChip } from '@/components/settings/settings-header'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { VIEWS_MENU_PLACEHOLDER } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/views-menu'
import { usePermissionConfig } from '@/hooks/use-permission-config'

const BREADCRUMBS: BreadcrumbItem[] = [{ label: 'Tables', onClick: noop }, { label: '…' }]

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
 * placeholder, Filter, Sort and Columns, then Export CSV and Import CSV disabled. The trail's
 * commands wait for the leaf, as they do on the loaded page.
 */
export default function TableLoading() {
  const { isCapabilityAllowed } = usePermissionConfig()
  return (
    <ResourceChromeFallback
      breadcrumbs={BREADCRUMBS}
      aside={VIEWS_MENU_PLACEHOLDER}
      hasFilter
      hasSort
      asideEnd={COLUMNS_CHIP}
      optionsTrailing={isCapabilityAllowed('tables.export') ? PENDING_EXPORT_CHIP : undefined}
      actions={ACTIONS}
      loadingLabel='Loading table…'
    />
  )
}
