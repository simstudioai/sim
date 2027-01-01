import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { persistAppliedSteer } from '@/lib/mothership/chat/steered-messages'
import { reduceTaskState } from '@/lib/mothership/chat/task-state'
import {
  MothershipStreamV1RunKind,
  MothershipStreamV1ToolOutcome,
} from '@/lib/mothership/generated/mothership-stream-v1'
import type { ContentBlock, StreamEvent, StreamingContext } from '@/lib/mothership/request/types'
import { ContentBlockType } from '@/lib/mothership/request/types'
import { StreamContinuityError } from '@/lib/mothership/request/worker/parser'
import type { StreamHandler } from './types'
import { addContentBlock, getScopedSpanIdentity } from './types'

const logger = createLogger('CopilotRunHandler')
const CONTEXT_COMPACTION_TOOL = 'context_compaction'

function isSameCompactionLane(block: ContentBlock, event: StreamEvent): boolean {
  const spanId = event.scope?.spanId
  if (spanId) return block.spanId === spanId

  const parentToolCallId = event.scope?.parentToolCallId
  if (parentToolCallId) return block.parentToolCallId === parentToolCallId

  return !block.spanId && !block.parentToolCallId && !block.calledBy
}

function findActiveCompactionBlock(
  context: StreamingContext,
  event: StreamEvent
): ContentBlock | undefined {
  for (let i = context.contentBlocks.length - 1; i >= 0; i--) {
    const block = context.contentBlocks[i]
    if (
      block.type === 'tool_call' &&
      block.toolCall?.name === CONTEXT_COMPACTION_TOOL &&
      block.toolCall.status === 'executing' &&
      isSameCompactionLane(block, event)
    ) {
      return block
    }
  }
  return undefined
}

function addCompactionBlock(
  context: StreamingContext,
  event: StreamEvent,
  status: 'executing' | typeof MothershipStreamV1ToolOutcome.success
): void {
  const now = Date.now()
  const parentToolCallId = event.scope?.parentToolCallId
  const calledBy =
    (parentToolCallId ? context.toolCalls.get(parentToolCallId)?.name : undefined) ??
    event.scope?.agentId
  addContentBlock(context, {
    type: 'tool_call',
    toolCall: {
      id: `compaction-${generateShortId()}`,
      name: CONTEXT_COMPACTION_TOOL,
      status,
      startTime: now,
      ...(status === MothershipStreamV1ToolOutcome.success ? { endTime: now } : {}),
    },
    ...(calledBy ? { calledBy } : {}),
    ...(parentToolCallId ? { parentToolCallId } : {}),
    ...getScopedSpanIdentity(event),
    ...(status === MothershipStreamV1ToolOutcome.success ? { endedAt: now } : {}),
  })
}

export const handleRunEvent: StreamHandler = async (event, context) => {
  if (event.type !== 'run') {
    return
  }

  if (event.payload.kind === MothershipStreamV1RunKind.checkpoint_pause) {
    context.awaitingAsyncContinuation = {
      checkpointId: event.payload.checkpointId,
      executionId: event.payload.executionId || context.executionId,
      runId: event.payload.runId || context.runId,
      pendingToolCallIds: event.payload.pendingToolCallIds,
    }
    logger.info('Received checkpoint pause', {
      checkpointId: context.awaitingAsyncContinuation.checkpointId,
      executionId: context.awaitingAsyncContinuation.executionId,
      runId: context.awaitingAsyncContinuation.runId,
      pendingToolCallIds: context.awaitingAsyncContinuation.pendingToolCallIds,
    })
    context.streamComplete = true
    return
  }

  if (event.payload.kind === MothershipStreamV1RunKind.compaction_start) {
    if (!findActiveCompactionBlock(context, event)) {
      addCompactionBlock(context, event, 'executing')
    }
    return
  }

  const payload = event.payload
  if (payload.kind === MothershipStreamV1RunKind.steering_applied) {
    if (!context.chatId) return
    const steer = {
      chatId: context.chatId,
      streamId: context.messageId,
      steeringId: payload.steeringId,
    }
    try {
      await persistAppliedSteer(steer)
    } catch (error) {
      /* The model has it, so the transcript must too: reattach and replay this frame, as a
         resource the stream could not record is, rather than finish the turn without it. */
      logger.warn('Applied steer could not be saved to the transcript', {
        ...steer,
        error: getErrorMessage(error),
      })
      throw new StreamContinuityError('An applied steer could not be recorded.', { cause: error })
    }
    return
  }
  if (payload.kind === 'task_armed' || payload.kind === 'task_delivered') {
    const block = context.contentBlocks.find(
      (entry) => entry.type === ContentBlockType.task && entry.task?.taskId === payload.taskId
    )
    const task = reduceTaskState(block?.task, payload)
    if (!task) return
    if (block) {
      block.task = task
      if (payload.kind === 'task_delivered') block.endedAt ??= Date.now()
    } else {
      addContentBlock(context, { type: ContentBlockType.task, task })
    }
    return
  }

  if (event.payload.kind === MothershipStreamV1RunKind.compaction_done) {
    const active = findActiveCompactionBlock(context, event)
    if (!active?.toolCall) {
      addCompactionBlock(context, event, MothershipStreamV1ToolOutcome.success)
      return
    }

    const now = Date.now()
    active.toolCall.status = MothershipStreamV1ToolOutcome.success
    active.toolCall.endTime = now
    active.endedAt = now
  }
}
