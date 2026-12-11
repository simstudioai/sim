import { createLogger } from '@sim/logger'
import { assertFolderMutable, FolderLockedError } from '@sim/platform-authz/workflow'
import { type NextRequest, NextResponse } from 'next/server'
import {
  createWorkflowContract,
  listWorkflowsContract,
  workflowListQuerySchema,
} from '@/lib/api/contracts/workflows'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import type { CursorKey } from '@/lib/api/list-query'
import { parseRequest } from '@/lib/api/server'
import { checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { captureServerEvent } from '@/lib/posthog/server'
import { performCreateWorkflow } from '@/lib/workflows/orchestration'
import { listWorkflowsPageForUser } from '@/lib/workflows/queries'
import { getUserEntityPermissions, workspaceExists } from '@/lib/workspaces/permissions/utils'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'
import { verifyWorkspaceMembership } from '@/app/api/workflows/utils'

const logger = createLogger('WorkflowAPI')

export const GET = withRouteHandler(async (request: NextRequest) => {
  const startTime = Date.now()
  const url = new URL(request.url)
  const query = workflowListQuerySchema.safeParse(Object.fromEntries(url.searchParams.entries()))
  if (!query.success) {
    return NextResponse.json(
      { error: 'Invalid query parameters', details: query.error.issues },
      { status: 400 }
    )
  }
  const { workspaceId, scope, limit, cursor } = query.data

  // The list is keyset-paged in workspace (position) order. The cursor is
  // stamped with the sort and filters it was minted under, so replaying it
  // under different filters is a 400, not a page from a nonsense position.
  // `scope` carries `.default('active')`, so it is always present on the
  // parsed query; binding it unconditionally would put a constant in every
  // fingerprint and reject every cursor minted before the field existed.
  // Decoded before the handler body: `readSortedCursor` throws an
  // `OrchestrationError`, which is not an `HttpError`, so letting it bubble
  // would surface a bad cursor as a 500.
  const workflowCursorScope = cursorScopeKey(cursorRoute(listWorkflowsContract), {
    workspaceId,
    scope: scope === 'active' ? undefined : scope,
  })
  let cursorKeys: CursorKey[] | undefined
  try {
    cursorKeys = readSortedCursor(cursor, 'position', 'asc', workflowCursorScope)
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    throw error
  }

  try {
    const auth = await checkSessionOrInternalAuth(request, { requireWorkflowId: false })
    if (!auth.success || !auth.userId) {
      logger.warn('Unauthorized workflow access attempt')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = auth.userId

    if (workspaceId) {
      const wsExists = await workspaceExists(workspaceId)

      if (!wsExists) {
        logger.warn(`Attempt to fetch workflows for non-existent workspace: ${workspaceId}`)
        return NextResponse.json(
          { error: 'Workspace not found', code: 'WORKSPACE_NOT_FOUND' },
          { status: 404 }
        )
      }

      const userRole = await verifyWorkspaceMembership(userId, workspaceId)

      if (!userRole) {
        logger.warn(
          `User ${userId} attempted to access workspace ${workspaceId} without membership`
        )
        return NextResponse.json(
          { error: 'Access denied to this workspace', code: 'WORKSPACE_ACCESS_DENIED' },
          { status: 403 }
        )
      }
    }

    // `resumeKeyset` throws an `OrchestrationError` for a cursor whose
    // keys do not fit this sort, and that throw reaches here, not the
    // decode step above — map it to a 400 the same way, so a bad cursor
    // is never a 500. Anything else rethrows into the outer catch.
    let page
    try {
      page = await listWorkflowsPageForUser({
        userId,
        workspaceId,
        scope,
        limit,
        cursorKeys,
      })
    } catch (error) {
      if (error instanceof OrchestrationError) {
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      throw error
    }

    return NextResponse.json(
      {
        data: page.data,
        nextCursor: writeSortedCursor(page.nextCursorKeys, 'position', 'asc', workflowCursorScope),
      },
      { status: 200 }
    )
  } catch (error: any) {
    const elapsed = Date.now() - startTime
    logger.error(`Workflow fetch error after ${elapsed}ms`, error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
})

// POST /api/workflows - Create a new workflow
export const POST = withRouteHandler(async (req: NextRequest) => {
  const requestId = generateRequestId()
  const auth = await checkSessionOrInternalAuth(req, { requireWorkflowId: false })
  if (!auth.success || !auth.userId) {
    logger.warn('Unauthorized workflow creation attempt')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const userId = auth.userId

  try {
    const parsed = await parseRequest(createWorkflowContract, req, {})
    if (!parsed.success) return parsed.response
    const {
      id: clientId,
      name: requestedName,
      description,
      workspaceId,
      folderId,
      sortOrder: providedSortOrder,
      deduplicate,
    } = parsed.data.body

    if (!workspaceId) {
      logger.warn('Workflow creation blocked: missing workspaceId')
      return NextResponse.json(
        {
          error:
            'workspaceId is required. Personal workflows are deprecated and cannot be created.',
        },
        { status: 400 }
      )
    }

    const workspacePermission = await getUserEntityPermissions(userId, 'workspace', workspaceId)

    if (!workspacePermission || workspacePermission === 'read') {
      logger.warn(
        `User ${userId} attempted to create workflow in workspace ${workspaceId} without write permissions`
      )
      return NextResponse.json(
        { error: 'Write or Admin access required to create workflows in this workspace' },
        { status: 403 }
      )
    }

    await assertFolderMutable(folderId ?? null)

    const result = await performCreateWorkflow({
      id: clientId,
      name: requestedName,
      description,
      workspaceId,
      folderId,
      sortOrder: providedSortOrder,
      deduplicate,
      userId,
      requestId,
    })

    if (!result.success || !result.workflow) {
      const status =
        result.errorCode === 'conflict' ? 409 : result.errorCode === 'validation' ? 400 : 500
      return NextResponse.json({ error: result.error }, { status })
    }

    const createdWorkflow = result.workflow

    import('@/lib/core/telemetry')
      .then(({ PlatformEvents }) => {
        PlatformEvents.workflowCreated({
          workflowId: createdWorkflow.id,
          name: createdWorkflow.name,
          workspaceId: workspaceId || undefined,
          folderId: folderId || undefined,
        })
      })
      .catch(() => {
        // Silently fail
      })

    logger.info(`Successfully created workflow ${createdWorkflow.id} with default blocks`)

    captureServerEvent(
      userId,
      'workflow_created',
      {
        workflow_id: createdWorkflow.id,
        workspace_id: workspaceId ?? '',
        name: createdWorkflow.name,
      },
      {
        groups: workspaceId ? { workspace: workspaceId } : undefined,
        setOnce: { first_workflow_created_at: new Date().toISOString() },
      }
    )

    return NextResponse.json({
      id: createdWorkflow.id,
      name: createdWorkflow.name,
      description: createdWorkflow.description,
      workspaceId: createdWorkflow.workspaceId,
      folderId: createdWorkflow.folderId,
      sortOrder: createdWorkflow.sortOrder,
      createdAt: createdWorkflow.createdAt,
      updatedAt: createdWorkflow.updatedAt,
      startBlockId: createdWorkflow.startBlockId,
      subBlockValues: createdWorkflow.subBlockValues,
    })
  } catch (error) {
    if (error instanceof FolderLockedError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    logger.error('Error creating workflow', error)
    return NextResponse.json({ error: 'Failed to create workflow' }, { status: 500 })
  }
})
