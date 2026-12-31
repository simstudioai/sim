import { createLogger } from '@sim/logger'
import { omit } from '@sim/utils/object'
import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { listInvitationsForWorkspaces } from '@/lib/invitations/core'
import { accessibleWorkspaceIdsQuery, listAdministeredWorkspaceIds } from '@/lib/workspaces/utils'

export const dynamic = 'force-dynamic'

const logger = createLogger('WorkspaceInvitationsAPI')

export const GET = withRouteHandler(async () => {
  const session = await getSession()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const rows = await listInvitationsForWorkspaces(accessibleWorkspaceIdsQuery(session.user.id))

    /**
     * The token stands in for being the invitee or a workspace admin on
     * `GET /api/invitations/[id]`, which answers with the invitee's address, the organization, and
     * every workspace the invitation grants. Its one use in the product is the admin-only "Copy
     * invite link" — yet every reader received it, for every invitation in every workspace they
     * could see. Org admins count as admins of their organization's workspaces here too.
     */
    const manageableWorkspaceIds = await listAdministeredWorkspaceIds(
      session.user.id,
      rows.map((invitation) => invitation.workspaceId)
    )
    const invitations = rows.map((invitation) =>
      manageableWorkspaceIds.has(invitation.workspaceId) ? invitation : omit(invitation, ['token'])
    )

    return NextResponse.json({ invitations })
  } catch (error) {
    logger.error('Error fetching workspace invitations:', error)
    return NextResponse.json({ error: 'Failed to fetch invitations' }, { status: 500 })
  }
})
