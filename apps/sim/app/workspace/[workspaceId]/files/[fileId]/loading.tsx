'use client'

import { Download, File as FileIcon } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { SettingsActionChip } from '@/components/settings/settings-header'
import { FOLDERED_RESOURCE_HEADERS } from '@/app/workspace/[workspaceId]/components/folders/foldered-resources'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

const FILES_HEADER = FOLDERED_RESOURCE_HEADERS.file

/** The same disabled Download chip `files.tsx` paints while the file record loads. */
const PENDING_DOWNLOAD_CHIP = (
  <SettingsActionChip
    action={{ label: 'Download', icon: Download, onSelect: noop, disabled: true }}
    mobileIconOnly
  />
)

/**
 * Transcribes the trail the loaded page shows while its record resolves (`loadingBreadcrumbs` in
 * `files.tsx`): the root crumb plus a trailing `…`, with no icon on the leaf — so the fallback and
 * the page paint the same two crumbs and only the label changes.
 */
const BREADCRUMBS: BreadcrumbItem[] = [
  { label: FILES_HEADER.rootLabel, icon: FileIcon, onClick: noop },
  { label: '…' },
]

/**
 * Fallback for the file DETAIL route. Without it the segment inherits the Files list fallback, which
 * paints a search, filters and a table header row that a document page does not have — chrome that
 * has to be torn down a frame later. It paints what the page paints while its record loads: the
 * header and an options bar holding only the disabled Download chip.
 *
 * Header actions are deliberately omitted: they are a function of the open file (a previewable
 * non-markdown file gets a mode toggle, an editable one gets Share/Delete), which is exactly what is
 * not yet known here. Chips appearing beside the title reads as content arriving; chips appearing
 * and then changing reads as a glitch.
 */
export default function FilesFileLoading() {
  return (
    <ResourceChromeFallback
      icon={FileIcon}
      breadcrumbs={BREADCRUMBS}
      loadingLabel='Loading file…'
      optionsTrailing={PENDING_DOWNLOAD_CHIP}
    />
  )
}
