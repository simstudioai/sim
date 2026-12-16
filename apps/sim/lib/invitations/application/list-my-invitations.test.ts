import { user } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { queueTableRows } from '@sim/testing/mocks/database.mock'
import {
  invitationsCoreMock,
  invitationsCoreMockFns,
} from '@sim/testing/mocks/invitations-core.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/invitations/core', () => invitationsCoreMock)

import { listMyInvitations } from '@/lib/invitations/application/list-my-invitations'

const { mockGetInvitationJoinPreview, mockListPendingInvitationsForInvitee } =
  invitationsCoreMockFns

describe('listMyInvitations', () => {
  /**
   * The preview is disclosure-only, so one failing row degrades to `null` rather than hiding
   * the invitation — which is what makes the bounded mapper safe, since it fails
   * all-or-nothing on a throwing mapper.
   */
  it('degrades a failing preview to null without dropping the invitation', async () => {
    queueTableRows(user, [{ email: 'invitee@example.com' }])
    mockListPendingInvitationsForInvitee.mockResolvedValueOnce({
      invitations: [{ id: 'a' }, { id: 'b' }],
      withheldCount: 0,
    })
    mockGetInvitationJoinPreview.mockImplementation(async (_userId, inv) => {
      if (inv.id === 'a') throw new Error('preview blew up')
      return { for: inv.id }
    })

    const { invitations } = await listMyInvitations.execute({
      principal: createSessionPrincipal(),
      input: {},
    })

    expect(invitations.map((inv) => [inv.id, inv.joinPreview])).toEqual([
      ['a', null],
      ['b', { for: 'b' }],
    ])
  })
})
