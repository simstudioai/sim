import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { approveCliAuthContract } from '@/lib/api/contracts'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { createApproval } from '@/lib/cli-auth/approval-store'
import { cliHandoffRefusal } from '@/lib/cli-auth/authorization'
import { enforceUserRateLimit } from '@/lib/core/rate-limiter'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { withoutExemptionListener } from '@/lib/permission-groups/exemption-use.server'

const logger = createLogger('CliAuthApproveAPI')

/**
 * Records a signed-in user's approval of a CLI handoff so the waiting terminal's
 * poll can complete.
 *
 * The approving user comes from the session and nothing else — a client-supplied
 * user id here would let any caller approve a request redeemable for someone
 * else's key. No key is generated until the CLI polls.
 *
 * Workspace binding, CLI access, and permission to mint the key are authorized
 * by {@link cliHandoffRefusal}, here and again at poll time.
 *
 * The approval record is the sole carrier of what was approved. The poll body
 * is a request id and a secret and nothing else, so it cannot assert a scope, a
 * workspace, a binding, an access level, or a lifetime of its own — a refusal
 * here writes no record, and a poll driven directly against the same request id
 * answers `pending` forever.
 */
export const POST = withRouteHandler(async (request: NextRequest) => {
  const session = await getSession()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const rateLimited = await enforceUserRateLimit('cli-auth-approve', session.user.id)
  if (rateLimited) return rateLimited

  const parsed = await parseRequest(approveCliAuthContract, request, {})
  if (!parsed.success) return parsed.response

  const {
    request: requestId,
    challenge,
    scope,
    workspaceId,
    bindKeyToWorkspace,
    access,
    expiresInDays,
  } = parsed.data.body

  if ((workspaceId || bindKeyToWorkspace) && scope !== 'platform') {
    return NextResponse.json(
      { error: 'workspaceId is only valid for the platform scope' },
      { status: 400 }
    )
  }

  // A copilot key has no access level or expiry to set; accepting either would
  // record a consent the mint cannot honor.
  if ((access !== 'write' || expiresInDays !== undefined) && scope !== 'platform') {
    return NextResponse.json(
      { error: 'access and expiresInDays are only valid for the platform scope' },
      { status: 400 }
    )
  }

  if (bindKeyToWorkspace && !workspaceId) {
    return NextResponse.json(
      { error: 'bindKeyToWorkspace requires a workspaceId' },
      { status: 400 }
    )
  }

  // Recorded at the poll's mint, not here.
  const refusal = await withoutExemptionListener(() =>
    cliHandoffRefusal({
      userId: session.user.id,
      scope,
      workspaceId: workspaceId ?? null,
      workspaceBound: bindKeyToWorkspace,
      access,
    })
  )
  if (refusal) {
    logger.warn('CLI authorization refused', {
      userId: session.user.id,
      scope,
      workspaceId: workspaceId ?? null,
      status: refusal.status,
    })
    return NextResponse.json({ error: refusal.error }, { status: refusal.status })
  }

  await createApproval(session.user.id, requestId, challenge, {
    scope,
    workspaceId,
    workspaceBound: bindKeyToWorkspace,
    access,
    expiresInDays,
  })
  logger.info('Recorded CLI authorization approval', {
    userId: session.user.id,
    scope,
    workspaceId: workspaceId ?? null,
    workspaceBound: bindKeyToWorkspace,
    access,
    expiresInDays: expiresInDays ?? null,
  })

  return NextResponse.json({ ok: true })
})
