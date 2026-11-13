'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { TextField } from '@sim/emcn/field'
import type { MenuAction } from '@sim/emcn/menu/action-menu'
import { Modal } from '@sim/emcn/modal'
import { Section } from '@sim/emcn/section'
import { FailureNotice } from '@sim/emcn/status'
import { workspaceEntry } from '@/lib/navigation/paths'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { SidebarSortMenu } from '@/app/(product)/_components/sidebar/collection-order'
import { linkMenuActions, pinAction } from '@/app/(product)/_components/sidebar/row-links'
import { useSidebarLayout } from '@/app/(product)/_components/sidebar/sidebar-layout'
import type {
  ShellActions,
  ShellData,
  ShellWorkspace,
} from '@/app/(product)/_lib/data/models/shell'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { readFormText } from '@/app/(product)/_lib/shared/row-links'

const WORKSPACE_NAME_MAX_LENGTH = 100
const CREATE_UNAVAILABLE = 'Workspace creation is unavailable.'

interface WorkspacesSectionProps {
  data: ShellData | null
  actions: ShellActions
  /** The workspace whose page is open, marked current like any other destination. */
  activeWorkspace?: string
  navigate: (href: string) => void
}

/**
 * The sidebar's Workspaces (docs/platform-brief.md L169, L185–193): every workspace as a full-width
 * button in the order the shell sorted them (pinned first), with Pin, Rename, Copy link and Open in
 * new tab behind its options.
 */
export function WorkspacesSection({
  data,
  actions,
  activeWorkspace,
  navigate,
}: WorkspacesSectionProps) {
  const hrefFor = usePlatformHref()
  const { workspacesOpen, setWorkspacesOpen, workspaceOrder, setWorkspaceOrder } =
    useSidebarLayout()
  const [creating, setCreating] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const workspaces = data?.workspaces ?? []
  const renaming = workspaces.find((workspace) => workspace.id === renamingId)
  const { create, rename, retry, setPinned } = actions.workspaces
  const policy = data?.workspaceCreation
  const canCreate = policy?.canCreate && policy.organizationId === data?.organization.id

  function options(item: ShellWorkspace, href: string): MenuAction[] {
    return [
      pinAction(item, setPinned),
      ...(rename && item.permissions === 'admin'
        ? [
            {
              id: 'rename',
              label: 'Rename',
              icon: 'I036',
              onSelect: () => setRenamingId(item.id),
            } satisfies MenuAction,
          ]
        : []),
      ...linkMenuActions(href),
    ]
  }

  return (
    <>
      <Section
        label='Workspaces'
        collapse={{ open: workspacesOpen, onOpenChange: setWorkspacesOpen }}
        empty='No workspaces yet'
        actions={
          <>
            <SidebarSortMenu
              section='workspaces'
              order={workspaceOrder}
              onChange={setWorkspaceOrder}
            />
            {create && canCreate && (
              <Button
                size='sm'
                label='Add workspace'
                iconLeft='I074'
                onClick={() => actions.requestLeave(() => setCreating(true))}
              />
            )}
          </>
        }
      >
        {data?.status?.workspaces === 'error' ? (
          <FailureNotice message='Could not load workspaces' onRetry={retry} />
        ) : (
          workspaces.map((item) => {
            const href = hrefFor(item.href ?? workspaceEntry(item.id))
            return (
              <Button
                key={item.id}
                width='full'
                href={href}
                selected={item.id === activeWorkspace}
                indicator={item.isPinned ? 'pinned' : undefined}
                options={() => options(item, href)}
              >
                {item.name}
              </Button>
            )
          })
        )}
      </Section>
      {create && (
        <Modal
          open={creating}
          onOpenChange={setCreating}
          title='Create workspace'
          description='Give this workspace a name.'
          confirmLabel='Create workspace'
          onConfirm={async (values) => {
            const name = readFormText(values, 'name')
            if (!name) throw new Error('Enter a workspace name.')
            if (!canCreate) throw new Error(policy?.reason ?? CREATE_UNAVAILABLE)
            navigate(await create(name))
          }}
        >
          <TextField
            placeholder='Workspace name'
            label='Workspace name'
            name='name'
            required
            maxLength={WORKSPACE_NAME_MAX_LENGTH}
          />
        </Modal>
      )}
      {rename && (
        <RenameDialog
          target={renaming ?? null}
          noun='workspace'
          maxLength={WORKSPACE_NAME_MAX_LENGTH}
          onClose={() => setRenamingId(null)}
          onRename={rename}
        />
      )}
    </>
  )
}
