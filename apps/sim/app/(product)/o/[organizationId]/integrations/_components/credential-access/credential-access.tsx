'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { DataTable, TableLabel } from '@sim/emcn/data-display'
import { Menu } from '@sim/emcn/menu'
import { OverflowText } from '@sim/emcn/overflow-text'
import { Tooltip } from '@sim/emcn/tooltip'
import { useQueryStates } from 'nuqs'
import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/center-model'
import {
  canShareCredential,
  validCredentialMembers,
} from '@/app/(product)/_lib/integrations/credential-access'
import type {
  CredentialMember,
  IntegrationCredential,
} from '@/app/(product)/_lib/integrations/credential-model'
import { credentialAccessParams } from '@/app/(product)/_lib/integrations/credential-navigation'
import { compareText } from '@/app/(product)/_lib/shared/time'
import styles from '@/app/(product)/o/[organizationId]/integrations/_components/credential-access/credential-access.module.css'
import {
  CredentialAccessControls,
  CredentialAccessSearch,
} from '@/app/(product)/o/[organizationId]/integrations/_components/credential-access/credential-access-controls'

/** Who a credential can be shared with and the edits its Access tab proposes. */
export interface CredentialAccessActions {
  people: readonly IntegrationPerson[]
  onChange: (credential: IntegrationCredential) => void
  onLeave: () => void
}

interface CredentialAccessProps {
  credential: IntegrationCredential
  viewer: IntegrationPerson
  /** Absent where nothing here can change who uses the credential. */
  access?: CredentialAccessActions
}

const ROLES = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
] as const

function roleLabel(member: CredentialMember) {
  if (member.roleSource === 'organization-admin') return 'Organization admin'
  if (member.roleSource === 'workspace-admin') return 'Workspace admin'
  return member.role === 'admin' ? 'Admin' : 'Member'
}

export function CredentialAccess({ credential, viewer, access }: CredentialAccessProps) {
  const onChange = (next: IntegrationCredential) => access?.onChange(next)
  const onLeave = () => access?.onLeave()
  const [view, setView] = useQueryStates(credentialAccessParams)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [removingIds, setRemovingIds] = useState<readonly string[]>([])
  const retained = credential.members.filter((member) => member.status !== 'revoked')
  const members: readonly CredentialMember[] =
    !retained.length &&
    credential.scope.kind === 'personal' &&
    credential.scope.ownerId === viewer.id
      ? [
          {
            ...viewer,
            userId: viewer.id,
            role: 'admin',
            roleSource: 'explicit',
            explicitAdmin: true,
            status: 'active',
          },
        ]
      : retained
  const shareable = canShareCredential(credential)
  const editable = Boolean(access) && shareable && credential.role === 'admin'
  const admins = members.filter(
    (member) => member.status === 'active' && member.explicitAdmin
  ).length
  const term = view.accessQ.trim().toLowerCase()
  const visible = members
    .filter(
      (member) =>
        `${member.name} ${member.email ?? ''}`.toLowerCase().includes(term) &&
        (view.accessRole === 'all' ||
          (view.accessRole.endsWith('-admin')
            ? member.roleSource === view.accessRole
            : member.role === view.accessRole && member.roleSource === 'explicit'))
    )
    .sort((a, b) => (view.accessOrder === 'asc' ? 1 : -1) * compareText(a.name, b.name))

  function lockReason(member: CredentialMember) {
    if (!shareable)
      return credential.scope.kind === 'organization-managed'
        ? 'Access is managed by your organization.'
        : 'This credential cannot be shared.'
    if (member.roleSource === 'organization-admin')
      return 'Access is inherited from organization administration.'
    if (member.roleSource === 'workspace-admin')
      return 'Access is inherited from workspace administration.'
    if (member.status === 'active' && member.explicitAdmin && admins <= 1)
      return 'This is the last directly assigned admin. Make someone else an admin first.'
    return undefined
  }

  const selected = visible.filter(
    (member) => selectedIds.includes(member.id) && !lockReason(member)
  )
  const removing = members.filter((member) => removingIds.includes(member.id))
  const ownRemoval = removing.length === 1 && removing[0].userId === viewer.id

  function proposed(ids: readonly string[], role: CredentialMember['role'] | null) {
    const targets = members.filter((member) => ids.includes(member.id))
    if (!targets.length || targets.some((member) => lockReason(member))) return null
    if (!editable && !(role === null && targets.every((member) => member.userId === viewer.id)))
      return null
    const next = credential.members.map((member) =>
      ids.includes(member.id)
        ? role
          ? { ...member, role, explicitAdmin: role === 'admin' }
          : { ...member, status: 'revoked' as const }
        : member
    )
    return validCredentialMembers(credential, next) ? next : null
  }

  function update(ids: readonly string[], role: CredentialMember['role']) {
    const next = proposed(ids, role)
    if (!editable || !next) return
    const own = next.find((member) => member.userId === viewer.id && member.status === 'active')
    onChange({ ...credential, members: next, role: own?.role ?? credential.role })
    setSelectedIds([])
  }

  const selectedKeys = selected.map((member) => member.id)
  return (
    <section className={styles.section} aria-label='Credential access'>
      <DataTable
        title='People with access'
        titleHidden
        rowActions={shareable}
        empty={
          term || view.accessRole !== 'all' ? 'No matching people' : 'No people with access yet'
        }
        toolbar={
          <CredentialAccessSearch
            value={view.accessQ}
            onChange={(accessQ) => {
              setSelectedIds([])
              void setView({ accessQ })
            }}
          />
        }
        toolbarEnd={
          <CredentialAccessControls
            view={view}
            onRoleChange={(accessRole) => {
              setSelectedIds([])
              void setView({ accessRole })
            }}
            onOrderChange={(accessOrder) => void setView({ accessOrder })}
          />
        }
        columns={[
          { key: 'person', label: 'Name', kind: 'text', primary: true, width: 'regular' },
          { key: 'email', label: 'Email', kind: 'text', showFrom: 'compact' },
          { key: 'role', label: 'Role', kind: 'status', width: 'compact' },
        ]}
        selection={
          editable
            ? {
                selectedIds: selectedKeys,
                onChange: setSelectedIds,
                rowLabel: (row) => String(row.values.person ?? ''),
                actions: (
                  <>
                    <Button
                      variant='destructive'
                      disabled={!proposed(selectedKeys, null)}
                      disabledReason='Keep at least one directly assigned admin with access.'
                      onClick={() => setRemovingIds(selectedKeys)}
                    >
                      Remove access
                    </Button>
                    <Menu
                      label='Change access'
                      icon={null}
                      triggerSize='default'
                      disabled={!selected.length}
                      actions={ROLES.map(({ value, label }) => ({
                        id: value,
                        label,
                        disabled: !proposed(selectedKeys, value),
                        disabledReason: selectedKeys.length
                          ? 'Keep at least one directly assigned admin with access.'
                          : 'Select people to change their access.',
                        onSelect: () => update(selectedKeys, value),
                      }))}
                    />
                  </>
                ),
              }
            : undefined
        }
        rows={visible.map((member) => {
          const reason = lockReason(member)
          const label = member.status === 'pending' ? 'Invited' : roleLabel(member)
          const own = member.userId === viewer.id
          return {
            id: member.id,
            values: { person: member.name, email: member.email, role: label },
            selectionDisabled: Boolean(reason),
            selectionDisabledReason: reason,
            cells: {
              // One line, as a button reads (L467, L491): where the email column hides, the
              // email follows the name on its line and both fade together.
              person: (
                <TableLabel leading={<Avatar name={member.name} src={member.src} size='inline' />}>
                  <OverflowText text={member.name}>
                    <span>{member.name}</span>
                    {member.email && <span className={styles.compactEmail}>{member.email}</span>}
                  </OverflowText>
                </TableLabel>
              ),
              email: (
                <span className={styles.detail}>
                  <OverflowText text={member.email ?? '—'}>{member.email ?? '—'}</OverflowText>
                </span>
              ),
              role:
                member.roleSource === 'explicit' && member.status === 'active' ? (
                  <span className={styles.role}>
                    <Menu
                      label={`Role for ${member.name}`}
                      triggerSize='default'
                      value={member.role}
                      options={ROLES}
                      disabled={!editable || Boolean(reason)}
                      disabledReason={reason ?? 'Only credential admins can change access.'}
                      onValueChange={(value) =>
                        update([member.id], value === 'admin' ? 'admin' : 'member')
                      }
                    />
                  </span>
                ) : reason ? (
                  <Tooltip label={reason}>
                    <span className={styles.detail}>
                      <OverflowText text={label}>{label}</OverflowText>
                    </span>
                  </Tooltip>
                ) : (
                  <span className={styles.detail}>
                    <OverflowText text={label}>{label}</OverflowText>
                  </span>
                ),
            },
            action:
              access && shareable && (own || editable) ? (
                <Menu
                  label={`Manage access for ${member.name}`}
                  icon='I108'
                  triggerSize='default'
                  align='end'
                  actions={[
                    {
                      id: own ? 'leave' : 'remove',
                      label: own
                        ? 'Leave'
                        : member.status === 'pending'
                          ? 'Cancel invitation'
                          : 'Remove',
                      destructive: true,
                      disabled: !proposed([member.id], null),
                      disabledReason:
                        reason ?? 'Keep at least one directly assigned admin with access.',
                      onSelect: () => setRemovingIds([member.id]),
                    },
                  ]}
                />
              ) : undefined,
          }
        })}
      />
      {removing.length > 0 && (
        <AlertDialog
          target={removing}
          onClose={() => setRemovingIds([])}
          title={
            ownRemoval
              ? 'Leave credential'
              : removing.length === 1
                ? 'Remove member'
                : 'Remove members'
          }
          description={
            ownRemoval
              ? 'You will lose access until an admin adds you back.'
              : removing.length === 1
                ? `${removing[0].name} will lose access to this credential.`
                : `${removing.length} people will lose access to this credential.`
          }
          confirmLabel={ownRemoval ? 'Leave' : 'Remove'}
          pendingLabel={ownRemoval ? 'Leaving…' : 'Removing…'}
          onConfirm={() => {
            const next = proposed(removingIds, null)
            if (!next) return false
            if (editable) onChange({ ...credential, members: next })
            if (removing.some((member) => member.userId === viewer.id)) onLeave()
            setSelectedIds([])
            setRemovingIds([])
          }}
        />
      )}
    </section>
  )
}
