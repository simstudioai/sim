'use client'

import type { ComponentProps, ReactNode } from 'react'
import type { DataTable } from '@sim/emcn/data-display'
import type { MenuAction } from '@sim/emcn/menu'
import { Menu } from '@sim/emcn/menu'
import {
  DetailCell,
  PersonCell,
  RoleCell,
} from '@/app/(product)/_components/people-cells/people-cells'
import type { MembersActions } from '@/app/(product)/_lib/data/members'
import type {
  InvitationRowModel,
  MemberRowModel,
  WorkspaceInvitationRowModel,
  WorkspaceMemberRowModel,
} from '@/app/(product)/_lib/shared/members'
import {
  isAssignableOrganizationRole,
  isWorkspacePermission,
  ORGANIZATION_ROLE_LABELS,
  ORGANIZATION_ROLE_OPTIONS,
  WORKSPACE_ROLE_LABELS,
  WORKSPACE_ROLE_OPTIONS,
} from '@/app/(product)/_lib/shared/members'

type TableProps = ComponentProps<typeof DataTable>
type MemberTableRow = TableProps['rows'][number]

/** The roster's columns: the role column is the organization role, or a workspace's access. */
export function memberColumns(scope: 'organization' | 'workspace'): TableProps['columns'] {
  return [
    { key: 'person', label: 'Name', kind: 'text', primary: true, width: 'regular' },
    { key: 'email', label: 'Email', kind: 'text', showFrom: 'compact' },
    {
      key: 'role',
      label: scope === 'workspace' ? 'Access' : 'Role',
      kind: 'status',
      width: 'compact',
    },
  ]
}

interface RowParts {
  id: string
  name: string
  email: string
  image?: string
  role: string
  /** A state the row is in, such as Invited, read after the email as Teammates reads External. */
  note?: string
  /** A picker for a role the viewer may change; a fixed role reads as the column's plain value. */
  roleCell?: ReactNode
  menuLabel: string
  actions: () => readonly MenuAction[]
}

function toRow({
  id,
  name,
  email,
  image,
  role,
  note,
  roleCell,
  menuLabel,
  actions,
}: RowParts): MemberTableRow {
  const detail = note ? `${email} · ${note}` : email
  return {
    id,
    values: { person: name, email: detail, role },
    cells: {
      person: <PersonCell name={name} image={image} detail={detail} />,
      email: <DetailCell text={detail} />,
      ...(roleCell ? { role: roleCell } : {}),
    },
    menu: { label: menuLabel, actions },
  }
}

interface RowContext {
  actions: MembersActions
  canManage: boolean
  copy: (text: string) => void
}

const copyEmail = (copy: RowContext['copy'], email: string): MenuAction => ({
  id: 'copy',
  label: 'Copy email',
  icon: 'I006' as const,
  onSelect: () => copy(email),
})

interface MemberRowHandlers extends RowContext {
  onRemove: (row: MemberRowModel) => void
  onManageCredits: (row: MemberRowModel) => void
  onTransfer: () => void
  /** Opens the member's member workspace; absent when the organization has none active. */
  onOpenWorkspace?: (row: MemberRowModel) => void
}

export function memberRow(row: MemberRowModel, context: MemberRowHandlers): MemberTableRow {
  const { actions, copy } = context
  const role = ORGANIZATION_ROLE_LABELS[row.role]
  return toRow({
    id: row.key,
    name: row.name,
    email: row.email,
    image: row.image,
    role,
    note: row.deactivated ? 'Deactivated' : undefined,
    roleCell: row.canEditRole ? (
      <RoleCell>
        <Menu
          label={`Role for ${row.name}`}
          triggerSize='default'
          options={ORGANIZATION_ROLE_OPTIONS}
          value={row.role}
          disabled={actions.rolePending || row.roleLockReason !== null}
          disabledReason={row.roleLockReason ?? undefined}
          onValueChange={(next) => {
            if (isAssignableOrganizationRole(next)) void actions.changeRole(row.userId, next)
          }}
        />
      </RoleCell>
    ) : undefined,
    menuLabel: 'Member actions',
    actions: () => [
      ...(row.canManageCredits
        ? [
            {
              id: 'credits',
              label: 'Manage credits',
              icon: 'I138' as const,
              onSelect: () => context.onManageCredits(row),
            },
          ]
        : []),
      ...(row.canTransfer
        ? [
            {
              id: 'transfer',
              label: 'Transfer ownership and leave',
              icon: 'arrow-right' as const,
              onSelect: context.onTransfer,
            },
          ]
        : []),
      copyEmail(copy, row.email),
      ...(context.onOpenWorkspace && row.role !== 'external'
        ? [
            {
              id: 'member-workspace',
              label: 'Open member workspace',
              icon: 'I030' as const,
              onSelect: () => context.onOpenWorkspace?.(row),
            },
          ]
        : []),
      ...(row.canRemove
        ? [
            {
              id: 'remove',
              label: 'Remove',
              icon: 'I105' as const,
              destructive: true,
              separatorBefore: true,
              onSelect: () => context.onRemove(row),
            },
          ]
        : []),
    ],
  })
}

interface InvitationRowHandlers extends RowContext {
  onRevoke: (row: InvitationRowModel) => void
}

function invitationMenu(
  row: InvitationRowModel,
  { actions, canManage, copy, onRevoke }: InvitationRowHandlers
) {
  return (): readonly MenuAction[] => [
    ...(canManage
      ? [
          {
            id: 'resend',
            label: 'Resend invite',
            icon: 'I065' as const,
            onSelect: () => void actions.resendInvitation(row.id),
          },
          copyEmail(copy, row.email),
          {
            id: 'revoke',
            label: 'Revoke invite',
            icon: 'I105' as const,
            destructive: true,
            separatorBefore: true,
            onSelect: () => onRevoke(row),
          },
        ]
      : [copyEmail(copy, row.email)]),
  ]
}

export function invitationRow(
  row: InvitationRowModel,
  context: InvitationRowHandlers
): MemberTableRow {
  const { actions, canManage } = context
  const role = row.isExternal ? 'External' : ORGANIZATION_ROLE_LABELS[row.role]
  return toRow({
    id: row.key,
    name: row.name,
    email: row.email,
    image: row.image,
    role,
    note: 'Invited',
    roleCell:
      row.isExternal || !canManage ? undefined : (
        <RoleCell>
          <Menu
            label={`Role for ${row.email}`}
            triggerSize='default'
            options={ORGANIZATION_ROLE_OPTIONS}
            value={row.role}
            disabled={actions.invitationPending}
            onValueChange={(next) => {
              if (isAssignableOrganizationRole(next))
                void actions.changeInvitationRole(row.id, next)
            }}
          />
        </RoleCell>
      ),
    menuLabel: 'Invite actions',
    actions: invitationMenu(row, context),
  })
}

interface WorkspaceMemberRowHandlers extends RowContext {
  workspaceId: string
  onRemove: (row: WorkspaceMemberRowModel) => void
}

export function workspaceMemberRow(
  row: WorkspaceMemberRowModel,
  context: WorkspaceMemberRowHandlers
): MemberTableRow {
  const { actions, copy, workspaceId } = context
  return toRow({
    id: row.key,
    name: row.name,
    email: row.email,
    image: row.image,
    role: WORKSPACE_ROLE_LABELS[row.permission],
    note: row.deactivated ? 'Deactivated' : undefined,
    roleCell: (
      <RoleCell>
        <Menu
          label={`Workspace access for ${row.name}`}
          triggerSize='default'
          options={WORKSPACE_ROLE_OPTIONS}
          value={row.permission}
          disabled={!row.canEditPermission || actions.permissionPending}
          disabledReason={row.lockReason ?? undefined}
          onValueChange={(next) => {
            if (isWorkspacePermission(next)) actions.changePermission(row.userId, workspaceId, next)
          }}
        />
      </RoleCell>
    ),
    menuLabel: 'Member actions',
    actions: () => [
      copyEmail(copy, row.email),
      ...(row.canRemoveFromWorkspace
        ? [
            {
              id: 'remove',
              label: 'Remove from workspace',
              icon: 'I105' as const,
              destructive: true,
              separatorBefore: true,
              onSelect: () => context.onRemove(row),
            },
          ]
        : []),
    ],
  })
}

interface WorkspaceInvitationRowHandlers extends InvitationRowHandlers {
  workspaceId: string
}

export function workspaceInvitationRow(
  row: WorkspaceInvitationRowModel,
  context: WorkspaceInvitationRowHandlers
): MemberTableRow {
  const { actions, canManage, workspaceId } = context
  return toRow({
    id: row.key,
    name: row.name,
    email: row.email,
    image: row.image,
    role: WORKSPACE_ROLE_LABELS[row.permission],
    note: 'Invited',
    roleCell: (
      <RoleCell>
        <Menu
          label={`Workspace access for ${row.email}`}
          triggerSize='default'
          options={WORKSPACE_ROLE_OPTIONS}
          value={row.permission}
          disabled={!canManage || actions.invitationPending}
          onValueChange={(next) => {
            if (isWorkspacePermission(next))
              void actions.changeInvitationPermission(row.id, workspaceId, next)
          }}
        />
      </RoleCell>
    ),
    menuLabel: 'Invite actions',
    actions: invitationMenu(row, context),
  })
}
