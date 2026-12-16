/**
 * @vitest-environment node
 *
 * A shared credential keeps at least one active, directly assigned admin: the Access tab proposes
 * every role change and removal through `validCredentialMembers`, and a refused proposal leaves
 * the control disabled. Failure modes: the last direct admin demoted to member or revoked, leaving
 * no one who can manage the credential; and the floor over-firing, so a credential with a second
 * direct admin cannot hand administration over.
 */
import { describe, expect, it } from 'vitest'
import { validCredentialMembers } from '@/app/(product)/_lib/integrations/credential-access'
import type {
  CredentialMember,
  IntegrationCredential,
} from '@/app/(product)/_lib/integrations/credential-model'

function member(userId: string, role: CredentialMember['role']): CredentialMember {
  return {
    id: `member-${userId}`,
    userId,
    name: userId,
    role,
    roleSource: 'explicit',
    explicitAdmin: role === 'admin',
    status: 'active',
  }
}

function credential(members: readonly CredentialMember[]): IntegrationCredential {
  return {
    id: 'credential-1',
    providerId: 'github',
    type: 'oauth',
    displayName: 'GitHub',
    description: '',
    role: 'admin',
    status: 'active',
    canReconnect: true,
    scope: { kind: 'workspace', id: 'workspace-1', name: 'Workspace' },
    members,
  }
}

const demote = (target: CredentialMember): CredentialMember => ({
  ...target,
  role: 'member',
  explicitAdmin: false,
})
const revoke = (target: CredentialMember): CredentialMember => ({ ...target, status: 'revoked' })

describe('validCredentialMembers: last direct admin', () => {
  const admin = member('ada', 'admin')
  const viewer = member('bo', 'member')

  it('refuses demoting the only direct admin to member', () => {
    const shared = credential([admin, viewer])
    expect(validCredentialMembers(shared, [demote(admin), viewer])).toBe(false)
  })

  it('refuses revoking the only direct admin', () => {
    const shared = credential([admin, viewer])
    expect(validCredentialMembers(shared, [revoke(admin), viewer])).toBe(false)
  })

  it('lets one admin step down or leave while another direct admin stays', () => {
    const second = member('cy', 'admin')
    const shared = credential([admin, second, viewer])
    expect(validCredentialMembers(shared, [demote(admin), second, viewer])).toBe(true)
    expect(validCredentialMembers(shared, [revoke(admin), second, viewer])).toBe(true)
  })
})
