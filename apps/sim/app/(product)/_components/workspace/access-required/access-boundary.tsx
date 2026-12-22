'use client'

import type { ComponentProps, ReactNode } from 'react'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { AccessRequired } from '@/app/(product)/_components/workspace/access-required/access-required'
import {
  LiveWorkspacePage,
  WorkspaceRecordPage,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import { useResourceListAccess } from '@/app/(product)/_lib/data/folders'
import { WORKSPACE_TABS } from '@/app/(product)/_lib/workspace-navigation'

interface AccessBoundaryProps {
  workspaceId: string
  /** The permission-group config key that closes this page. */
  configKey: Parameters<typeof useResourceListAccess>[1]
  /** The tab whose frame holds the prompt. */
  current: ComponentProps<typeof LiveWorkspacePage>['current']
  layout: ComponentProps<typeof WorkspaceRecordPage>['layout']
  children: ReactNode
}

/**
 * Legacy's `PermissionAccessBoundary` for a page that opens one record: until the viewer's permission
 * group answers it is the record's frame with its trail's root, which the record then continues, and a
 * group that hides the tab gets the tab's frame with the access prompt instead, so a hidden record's
 * reads never start.
 */
export function AccessBoundary({
  workspaceId,
  configKey,
  current,
  layout,
  children,
}: AccessBoundaryProps) {
  const access = useResourceListAccess(workspaceId, configKey)
  if (!access.settled)
    return (
      <WorkspaceRecordPage
        trail={
          <Breadcrumbs
            label='Location'
            items={WORKSPACE_TABS.filter((tab) => tab.section === current).map((tab) => ({
              id: 'root',
              label: tab.label,
            }))}
          />
        }
        controls={null}
        read={{ status: 'pending' }}
        layout={layout}
      >
        {null}
      </WorkspaceRecordPage>
    )
  if (access.hidden)
    return (
      <LiveWorkspacePage workspaceId={workspaceId} current={current} layout={layout}>
        <AccessRequired
          workspaceId={workspaceId}
          configKey={configKey}
          onRefresh={access.refresh}
        />
      </LiveWorkspacePage>
    )
  return children
}
