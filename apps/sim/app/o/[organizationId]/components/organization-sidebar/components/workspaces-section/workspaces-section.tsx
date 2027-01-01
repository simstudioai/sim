'use client'

import { useState } from 'react'
import { cn, Section } from '@sim/emcn'
import { Plus, Workspaces } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { WorkspaceList } from '@/app/o/[organizationId]/components/organization-sidebar/components/workspaces-section/workspace-list'
import { CollapsedSidebarMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import { SidebarRowAction } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-row-actions'
import { CreateWorkspaceModal } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workspace-header/components/create-workspace-modal/create-workspace-modal'
import { SIDEBAR_ITEM_GAP_CLASS } from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useHoverMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks/use-hover-menu'
import { useCreateWorkspace, useWorkspaceCreationPolicy } from '@/hooks/queries/workspace'
import { useSidebarSectionCollapse } from '@/hooks/use-sidebar-section-collapse'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

interface WorkspacesSectionProps {
  organizationId: string
  isCollapsed: boolean
  pathname: string | null
}

export function WorkspacesSection({
  organizationId,
  isCollapsed,
  pathname,
}: WorkspacesSectionProps) {
  const router = useRouter()
  const hover = useHoverMenu()
  const sectionCollapse = useSidebarSectionCollapse(isCollapsed)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const { data: creationPolicy } = useWorkspaceCreationPolicy()
  const { mutateAsync: createWorkspace, isPending: isCreating } = useCreateWorkspace()
  const canCreate = creationPolicy?.canCreate && creationPolicy.organizationId === organizationId
  const createDisabledReason = creationPolicy?.reason ?? 'Workspace creation is unavailable'

  const openCreate = () => {
    if (!canCreate || isCreating) return
    useSettingsDirtyStore.getState().requestLeave(() => {
      hover.close()
      setIsCreateOpen(true)
    })
  }

  return (
    <>
      <Section
        label='Workspaces'
        labelClassName='sidebar-collapse-hide'
        empty={null}
        collapse={sectionCollapse('Workspaces')}
        className='shrink-0'
        actions={
          isCollapsed ? undefined : (
            <SidebarRowAction
              aria-label='New workspace'
              disabled={!canCreate || isCreating}
              disabledReason={canCreate ? undefined : createDisabledReason}
              onClick={openCreate}
            >
              <Plus className='size-4' />
            </SidebarRowAction>
          )
        }
      >
        {isCollapsed ? (
          <div className='px-2'>
            <CollapsedSidebarMenu
              icon={<Workspaces className='size-4 shrink-0 text-[var(--text-icon)]' />}
              hover={hover}
              ariaLabel='Workspaces'
              primaryAction={
                canCreate ? { label: 'New workspace', onSelect: openCreate } : undefined
              }
            >
              <WorkspaceList organizationId={organizationId} pathname={pathname} flyout={hover} />
            </CollapsedSidebarMenu>
          </div>
        ) : (
          <div className={cn(SIDEBAR_ITEM_GAP_CLASS, 'flex flex-col px-2')}>
            <WorkspaceList organizationId={organizationId} pathname={pathname} />
          </div>
        )}
      </Section>
      <CreateWorkspaceModal
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        isCreating={isCreating}
        onConfirm={async (name) => {
          if (!canCreate) throw new Error(createDisabledReason)
          const workspace = await createWorkspace({ name })
          setIsCreateOpen(false)
          router.push(`/workspace/${workspace.id}`)
        }}
      />
    </>
  )
}
