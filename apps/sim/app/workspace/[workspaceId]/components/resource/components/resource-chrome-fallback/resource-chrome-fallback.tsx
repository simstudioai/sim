'use client'

import type { ComponentType, ReactNode } from 'react'
import type { MenuIcon } from '@sim/emcn'
import { noop } from '@sim/utils/helpers'
import type { SettingsAction } from '@/components/settings/settings-header'
import { LoadingStatus } from '@/components/ui/loading-status'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import {
  Resource,
  type ResourceColumn,
} from '@/app/workspace/[workspaceId]/components/resource/resource'

/**
 * The static visual shape of a header action chip. The loading fallback only
 * needs the chrome (label/icon/variant/active) — handlers are no-ops during a
 * route transition — so the dynamic `onSelect`/`disabled` are intentionally
 * omitted. The chrome fields of a {@link SettingsAction}.
 */
export type ChromeActionSpec = Pick<SettingsAction, 'label' | 'variant' | 'active'> & {
  icon: MenuIcon
}

interface ResourceChromeFallbackProps {
  /** Title-mode icon (list pages) or breadcrumb-root icon (detail pages). */
  icon?: ComponentType<{ className?: string }>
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
  /** The page's exact header action chips (handlers wired to a no-op). */
  actions?: readonly ChromeActionSpec[]
  /** The page's view tabs under the title, with a static value and a no-op handler. */
  tabs?: ReactNode
  /** Search placeholder. Omit to hide the search box (matches a page with no search). */
  searchPlaceholder?: string
  /** Hold the search at its fixed width, as a page passing `search.fixedWidth` does. */
  searchFixedWidth?: boolean
  /** The page's controls beside the search (`Resource.Options` `aside`), with no-op handlers. */
  aside?: ReactNode
  /** Paint the Sort chip (its menu never opens during the fallback, so the option list is irrelevant). */
  hasSort?: boolean
  /** Paint the Filter chip. */
  hasFilter?: boolean
  /** The options bar's trailing chips, as the page paints them while its record loads. */
  optionsTrailing?: ReactNode
}

/**
 * Route-transition fallback rendered by each resource route's `loading.tsx`. It
 * paints the REAL resource chrome — the header (icon/title or breadcrumbs + the
 * page's exact action chips), the options bar (search + the Filter/Sort chips),
 * and the table's column headers — with an empty body (or, without a table, the loading spinner)
 * and no-op handlers, so a navigation never shows a blank frame or a skeleton. Only the breadcrumb leaf
 * and the row data are unknown at load; everything else matches the loaded page.
 */
export function ResourceChromeFallback({
  icon,
  title,
  breadcrumbs,
  columns,
  loadingLabel,
  actions,
  tabs,
  searchPlaceholder,
  searchFixedWidth,
  aside,
  hasSort = false,
  hasFilter = false,
  optionsTrailing,
}: ResourceChromeFallbackProps) {
  return (
    <Resource>
      <Resource.Header
        icon={icon}
        title={title}
        breadcrumbs={breadcrumbs}
        actions={actions?.map((action) => ({
          label: action.label,
          icon: action.icon,
          variant: action.variant,
          active: action.active,
          onSelect: noop,
        }))}
        tabs={tabs}
      />
      <Resource.Options
        search={
          searchPlaceholder !== undefined
            ? {
                value: '',
                onChange: noop,
                placeholder: searchPlaceholder,
                fixedWidth: searchFixedWidth,
              }
            : undefined
        }
        aside={aside}
        sort={hasSort ? { options: [], active: null, onSort: noop } : undefined}
        filter={hasFilter ? { content: null } : undefined}
        trailing={optionsTrailing}
        inert={optionsTrailing !== undefined}
      />
      {columns ? (
        <Resource.Table columns={columns} rows={[]} />
      ) : (
        <LoadingStatus>{loadingLabel ?? 'Loading…'}</LoadingStatus>
      )}
    </Resource>
  )
}
