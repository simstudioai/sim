'use client'

import type { ReactNode } from 'react'
import type { MenuIcon } from '@sim/emcn'
import { noop } from '@sim/utils/helpers'
import type { SettingsAction } from '@/components/settings/settings-header'
import { LoadingStatus } from '@/components/ui'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import {
  Resource,
  type ResourceColumn,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'

/**
 * The chrome fields of a {@link SettingsAction}: the static visual shape of a control-bar action
 * chip. The loading fallback only needs label/icon/variant, and `disabled` for a chip the page
 * draws disabled while its record loads; handlers are no-ops during a route transition.
 */
export type ChromeActionSpec = Pick<SettingsAction, 'label' | 'variant' | 'disabled'> & {
  icon: MenuIcon
}

interface ResourceChromeFallbackProps {
  /** Title-mode label. Omit when `breadcrumbs` is supplied. */
  title?: string
  /**
   * Static breadcrumb trail for detail-route fallbacks. The live leaf name is
   * unknown at load, so pass the known root crumb(s) plus a trailing `…`
   * placeholder; it fills in once the page mounts.
   */
  breadcrumbs?: BreadcrumbItem[]
  /** Table column headers. Omit on bodies that don't render `Resource.Table` (the table editor). */
  columns?: readonly ResourceColumn[]
  /** Screen-reader label for the spinner of a body without `columns`, naming what loads: `Loading table…`. */
  loadingLabel?: string
  /** The page's control-bar action chips (handlers wired to a no-op); every one is an editor's, so a reader gets none. */
  actions?: readonly ChromeActionSpec[]
  /**
   * Whether the viewer gets `actions`. Defaults to the workspace edit role; a route outside a
   * workspace (an organization list), whose actions every member gets, passes `true`.
   */
  showActions?: boolean
  /** The page's view tabs under the title, with a static value and a no-op handler. */
  tabs?: ReactNode
  /** Search placeholder. Omit to hide the search box (matches a page with no search). */
  searchPlaceholder?: string
  /** The page's controls beside the search (`Resource.Options` `aside`), with no-op handlers. */
  aside?: ReactNode
  /** The page's controls after Filter and Sort (`Resource.Options` `asideEnd`), with no-op handlers. */
  asideEnd?: ReactNode
  /** Paint the Sort chip (the bar is inert during the fallback, so the option list is irrelevant). */
  hasSort?: boolean
  /** Paint the Filter chip. */
  hasFilter?: boolean
  /** The options bar's trailing chips, as the page paints them while its record loads. */
  optionsTrailing?: ReactNode
}

/**
 * Route-transition fallback rendered by each resource route's `loading.tsx`. It
 * paints the REAL resource chrome — the header (title or breadcrumbs), the options bar
 * (search, the Filter/Sort chips and the page's exact action chips),
 * and the table's column headers — with an empty body (or, without a table, the loading spinner)
 * and no-op handlers, so a navigation never shows a blank frame or a skeleton. Only the breadcrumb leaf
 * and the row data are unknown at load; everything else matches the loaded page.
 */
export function ResourceChromeFallback({
  title,
  breadcrumbs,
  columns,
  loadingLabel,
  actions,
  showActions,
  tabs,
  searchPlaceholder,
  aside,
  asideEnd,
  hasSort = false,
  hasFilter = false,
  optionsTrailing,
}: ResourceChromeFallbackProps) {
  const { hasEditRole } = useUserPermissionsContext()
  return (
    <Resource>
      <Resource.Header title={title} breadcrumbs={breadcrumbs} tabs={tabs} />
      <Resource.Options
        search={
          searchPlaceholder !== undefined
            ? { value: '', onChange: noop, placeholder: searchPlaceholder }
            : undefined
        }
        aside={aside}
        asideEnd={asideEnd}
        sort={hasSort ? { options: [], active: null, onSort: noop } : undefined}
        filter={hasFilter ? { content: null } : undefined}
        trailing={optionsTrailing}
        actions={((showActions ?? hasEditRole) ? actions : undefined)?.map((action) => ({
          label: action.label,
          icon: action.icon,
          variant: action.variant,
          disabled: action.disabled,
          onSelect: noop,
        }))}
        inert
      />
      {columns ? (
        <Resource.Table columns={columns} rows={[]} />
      ) : (
        <LoadingStatus>{loadingLabel ?? 'Loading…'}</LoadingStatus>
      )}
    </Resource>
  )
}
