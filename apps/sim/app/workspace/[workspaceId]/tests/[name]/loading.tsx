'use client'

import { ChipSwitch } from '@sim/emcn'
import { PlayOutline } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import {
  type ChromeActionSpec,
  ResourceChromeFallback,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import {
  type BreadcrumbItem,
  PENDING_CRUMB_LABEL,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { previewModeOptions } from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-mode-options'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: 'Tests', onClick: noop },
  { label: PENDING_CRUMB_LABEL },
]

const ACTIONS: readonly ChromeActionSpec[] = [{ label: 'Run', icon: PlayOutline }]

/** Paints what `TestDetail` paints while its test loads: the trail, the view switch at rest and Run. */
export default function TestLoading() {
  const { hasEditRole } = useUserPermissionsContext()
  return (
    <ResourceChromeFallback
      breadcrumbs={BREADCRUMBS}
      loadingLabel='Loading test…'
      aside={
        <ChipSwitch
          aria-label='View mode'
          options={previewModeOptions({ canEdit: hasEditRole, split: true })}
          value='preview'
          onChange={noop}
        />
      }
      actions={ACTIONS}
    />
  )
}
