'use client'
import { useCallback, useMemo } from 'react'
import {
  AddPeopleModal as SharedAddPeopleModal,
  type AddPeopleTarget,
  type MemberRole,
} from '@/components/permissions'
import {
  useUpsertWorkspaceCredentialMember,
  useWorkspaceCredentialMembers,
} from '@/hooks/queries/credentials'

interface AddPeopleModalProps {
  credentialId: string
  kind: 'secret' | 'integration'
  name: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Share dialog for a credential: wires the shared modal to credential
 * membership. Active explicit members count as already having access. A workspace
 * admin listed only through their inherited role can still be added, which Chat
 * needs before it uses someone else's OAuth connection for them; they join as
 * Admin, the only role a workspace admin can hold.
 */
export function AddPeopleModal({
  credentialId,
  kind,
  name,
  open,
  onOpenChange,
}: AddPeopleModalProps) {
  const { data: members = [] } = useWorkspaceCredentialMembers(credentialId)
  const { mutateAsync: upsertMemberAsync } = useUpsertWorkspaceCredentialMember()

  const { existingMemberEmails, inheritedAdminIds } = useMemo(() => {
    const existing = new Set<string>()
    const inherited = new Set<string>()
    for (const member of members) {
      if (member.status !== 'active') continue
      if (member.roleSource === 'workspace-admin' && !member.explicitAdmin) {
        inherited.add(member.userId)
        continue
      }
      const email = (member.userEmail ?? '').toLowerCase()
      if (email) existing.add(email)
    }
    return { existingMemberEmails: existing, inheritedAdminIds: inherited }
  }, [members])

  const addMember = useCallback(
    (target: AddPeopleTarget, role: MemberRole) =>
      upsertMemberAsync({
        credentialId,
        userId: target.userId,
        role: inheritedAdminIds.has(target.userId) ? 'admin' : role,
      }),
    [upsertMemberAsync, credentialId, inheritedAdminIds]
  )

  return (
    <SharedAddPeopleModal
      open={open}
      kind={kind}
      name={name}
      onOpenChange={onOpenChange}
      existingMemberEmails={existingMemberEmails}
      addMember={addMember}
    />
  )
}
