import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { HttpError } from '@/lib/core/utils/http-error'
import {
  createTrustedCopilotPrincipal,
  createTrustedOrganizationCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import { WORKER_TURN_IS_ACTING } from '@/lib/mothership/auth/internal'
import {
  LIVE_REFERENCES_AUDIENCE,
  readLiveReferences,
} from '@/lib/mothership/chat/application/read-live-references'
import {
  readRecallChats,
  RECALL_CHATS_AUDIENCE,
} from '@/lib/mothership/chat/application/read-recall-chats'
import { readWorkspaceContext } from '@/lib/mothership/chat/application/workspace-context'
import { WORKSPACE_TARGET_AUDIENCE } from '@/lib/mothership/chat/application/workspace-target'
import type {
  SimControlKind,
  SimControlRequest,
  SimControlResult,
} from '@/lib/mothership/generated/sim-transport'
import {
  INTEGRATION_CATALOG_AUDIENCE,
  readIntegrationCatalog,
} from '@/lib/mothership/integrations/application/catalog'
import {
  MEMORY_NOTES_ACCESS_AUDIENCE,
  resolveMemoryNotesAccess,
} from '@/lib/mothership/memories/application/resolve-access'
import {
  MEMORY_SCOPE_AUDIENCE,
  readMemoryScope,
} from '@/lib/mothership/memory/application/read-scope'
import {
  readRunControl,
  RUN_CONTROL_AUDIENCE,
} from '@/lib/mothership/request/application/read-control'
import { TASK_DELEGATION_AUDIENCE } from '@/lib/mothership/tasks/application/context'
import { prepareTaskWake } from '@/lib/mothership/tasks/application/prepare-wake'
import { readWatchedWorkflowStatus } from '@/lib/mothership/tasks/application/read-workflow-status'
import { runWakeTurn } from '@/lib/mothership/tasks/wake'

const logger = createLogger('MothershipControlTransport')

const CONTROL_AUDIENCES: Readonly<Record<SimControlKind, string>> = {
  integration_catalog: INTEGRATION_CATALOG_AUDIENCE,
  live_references: LIVE_REFERENCES_AUDIENCE,
  memory_notes_access: MEMORY_NOTES_ACCESS_AUDIENCE,
  memory_scope: MEMORY_SCOPE_AUDIENCE,
  recall_chats: RECALL_CHATS_AUDIENCE,
  run_control: RUN_CONTROL_AUDIENCE,
  wake: TASK_DELEGATION_AUDIENCE,
  workflow_status: TASK_DELEGATION_AUDIENCE,
  workspace_context: WORKSPACE_TARGET_AUDIENCE,
}

/** The outbound receiver invokes the same authorized use cases as the HTTP routes. */
export async function executeSimControl(request: SimControlRequest): Promise<SimControlResult> {
  if (request.expiresAt <= Date.now()) return { status: 410, body: '{"error":"Request expired"}' }
  const { scope, operation } = request
  if (Boolean(scope.workspaceId) === Boolean(scope.organizationId))
    return { status: 403, body: '{"error":"Invalid owner scope"}' }
  if ('chatId' in operation.input && operation.input.chatId !== scope.chatId)
    return { status: 403, body: '{"error":"Chat scope mismatch"}' }
  const principal = scope.organizationId
    ? createTrustedOrganizationCopilotPrincipal(
        {
          userId: scope.userId,
          userIsActing: WORKER_TURN_IS_ACTING,
          organizationId: scope.organizationId,
          chatId: scope.chatId,
          delegationId: `transport:${request.id}`,
        },
        {
          audience: CONTROL_AUDIENCES[operation.kind],
          ttlMs: 60_000,
        }
      )
    : createTrustedCopilotPrincipal(
        {
          ...scope,
          userIsActing: WORKER_TURN_IS_ACTING,
          workspaceId: scope.workspaceId!,
          delegationId: `transport:${request.id}`,
        },
        {
          audience: CONTROL_AUDIENCES[operation.kind],
          ttlMs: 60_000,
        }
      )
  try {
    switch (operation.kind) {
      case 'memory_notes_access':
        return {
          status: 200,
          body: JSON.stringify(
            await resolveMemoryNotesAccess.execute({ principal, input: operation.input })
          ),
        }
      case 'recall_chats':
        return {
          status: 200,
          body: JSON.stringify(
            await readRecallChats.execute({ principal, input: operation.input })
          ),
        }
      case 'live_references':
        if (!scope.organizationId)
          return { status: 403, body: '{"error":"Live references belong to organization chats"}' }
        return {
          status: 200,
          body: JSON.stringify(
            await readLiveReferences.execute({
              principal,
              input: { ...operation.input, organizationId: scope.organizationId },
            })
          ),
        }
      case 'memory_scope':
        return {
          status: 200,
          body: JSON.stringify(
            await readMemoryScope.execute({ principal, input: operation.input })
          ),
        }
      case 'integration_catalog':
        return {
          status: 200,
          body: JSON.stringify(
            await readIntegrationCatalog.execute({ principal, input: operation.input })
          ),
        }
      case 'workspace_context':
        return {
          status: 200,
          body: JSON.stringify(
            await readWorkspaceContext.execute({ principal, input: operation.input })
          ),
        }
      case 'run_control':
        return {
          status: 200,
          body: JSON.stringify(await readRunControl.execute({ principal, input: operation.input })),
        }
      case 'workflow_status':
        return {
          status: 200,
          body: JSON.stringify(
            await readWatchedWorkflowStatus.execute({ principal, input: operation.input })
          ),
        }
      case 'wake': {
        const result = await prepareTaskWake.execute({ principal, input: operation.input })
        void runWakeTurn(operation.input)
        return { status: 200, body: JSON.stringify(result) }
      }
    }
  } catch (error) {
    if (error instanceof HttpError) {
      return { status: error.statusCode, body: JSON.stringify({ error: error.message }) }
    }
    const classified = asOrchestrationError(error)
    if (!classified || classified.code === 'internal') {
      logger.error('Sim control failed', { kind: operation.kind, error: getErrorMessage(error) })
    }
    return {
      status: statusForOrchestrationError(classified?.code),
      body: JSON.stringify({
        error:
          classified && classified.code !== 'internal'
            ? classified.message
            : 'Internal server error',
      }),
    }
  }
}
