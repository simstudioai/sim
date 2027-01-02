import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  copilotChatSteerContract,
  copilotChatSteerDispositionContract,
} from '@/lib/api/contracts/copilot'
import { startsTurn, turnOf } from '@/lib/mothership/chat/turn-start'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { withoutRequeueFields } from '@/app/workspace/[workspaceId]/home/hooks/send-queue-policy'
import {
  type ChatRequestMode,
  type ContentBlock,
  ToolCallStatus,
} from '@/app/workspace/[workspaceId]/home/types'
import type { QueuedMothershipMessage } from '@/stores/mothership-queue/types'

/**
 * A tool running longer than this is likely what the user wants to interrupt. A steer waits for
 * the tool in flight to finish, so Send now stops the turn instead.
 */
export const LONG_TOOL_MS = 10_000
/** Pending-queue refusals (429) a Send now outlasts before it stops the turn instead. */
export const STEER_CAPACITY_RETRIES = 3
/** Reads of a steer's disposition in one resolution, before it counts as unreadable. */
const DISPOSITION_READ_ATTEMPTS = 3
/**
 * Unreadable resolutions after its run ended before a steer goes out as a turn under its
 * steeringId, which admission refuses as `input_applied` if a run did apply it.
 */
export const STEER_RESOLUTION_ATTEMPTS = 3
/** The turn a Send now would steer: its stream, chat, and the mode it runs in. */
export interface LiveRun {
  streamId: string
  chatId: string
  requestMode: ChatRequestMode
}

/**
 * Whether Send now steers `message` into the live run rather than stopping it. A steer carries
 * only text into the running turn, so anything a turn would carry beyond it (attachments,
 * contexts, search filters, a different mode) stops and sends as before, as does a message that
 * may already be a turn under an earlier attempt's id. A turn held on the user (an approval, a
 * question) or busy in a long tool is interrupted, since a steer would wait behind it.
 */
export function shouldSteer(
  message: QueuedMothershipMessage,
  run: LiveRun | null,
  blocks: readonly ContentBlock[],
  now: number
): boolean {
  if (!run || !message.content.trim()) return false
  if (message.fileAttachments?.length || message.contexts?.length) return false
  if (message.assistantSearch || message.hasUnavailableContexts) return false
  if (message.resumeUserMessageId !== undefined) return false
  if ((message.requestMode ?? run.requestMode) !== run.requestMode) return false
  return !blocks.some(({ toolCall }) => {
    if (!toolCall) return false
    if (toolCall.status === ToolCallStatus.awaiting_approval) return true
    if (toolCall.status !== ToolCallStatus.executing) return false
    if (toolCall.name === WAIT_FOR_USER_TOOL) return true
    /** An age that is unknown counts as long. `startedAtMs` is the worker's clock: skew only shifts the 10s bound. */
    return toolCall.startedAtMs === undefined || now - toolCall.startedAtMs > LONG_TOOL_MS
  })
}

/**
 * What a Send now steer's answer means:
 * - `in-run`: the run holds it (`settled` once it confirmed applying it).
 * - `refused`: the run never took it and never will (`not_applied`, or a definite refusal: 404,
 *   409, 422, 429 once its retries are spent, 503 `steering_not_sent`). It goes out as a turn
 *   under its steeringId.
 * - `unclear`: a 502, a timeout or a lost response. The run may hold it, so nothing is stopped or
 *   sent until its disposition is read.
 * - `retry`: the run's pending queue is full (429) and attempts remain.
 */
type SteerAnswer =
  | { kind: 'in-run'; settled: boolean }
  | { kind: 'refused' }
  | { kind: 'unclear' }
  | { kind: 'retry' }

const DEFINITE_REFUSALS = new Set([404, 409, 422, 429, 503])

/** The answer for one steer attempt (1-based), from the route's response or its error. */
export function steerAnswer(
  outcome: { status: 'queued' | 'applied' | 'not_applied' } | { error: unknown },
  attempt: number
): SteerAnswer {
  if ('error' in outcome) {
    const { error } = outcome
    if (!isApiClientError(error) || !DEFINITE_REFUSALS.has(error.status)) return { kind: 'unclear' }
    return error.status === 429 && attempt <= STEER_CAPACITY_RETRIES
      ? { kind: 'retry' }
      : { kind: 'refused' }
  }
  if (outcome.status === 'not_applied') return { kind: 'refused' }
  return { kind: 'in-run', settled: outcome.status === 'applied' }
}

/** Steers the live run with `content`, waiting out a full pending queue a few times. */
export async function steerLiveRun(
  run: LiveRun,
  steeringId: string,
  content: string
): Promise<Exclude<SteerAnswer, { kind: 'retry' }>> {
  for (let attempt = 1; ; attempt++) {
    let answer: SteerAnswer
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort('steer_timeout'), STEER_REQUEST_TIMEOUT_MS)
    try {
      const { status } = await requestJson(copilotChatSteerContract, {
        body: { streamId: run.streamId, chatId: run.chatId, steeringId, content },
        signal: controller.signal,
      })
      answer = steerAnswer({ status }, attempt)
    } catch (error) {
      answer = steerAnswer({ error }, attempt)
    } finally {
      clearTimeout(timeout)
    }
    if (answer.kind !== 'retry') return answer
    await sleep(backoffWithJitter(attempt, null, { baseMs: 500, maxMs: 4000 }))
  }
}

type SteerDisposition = 'queued' | 'applied' | 'not_applied' | 'unknown' | 'gone'

/**
 * Reads what became of a steer without sending it, asking again a few times if the read fails.
 * Undefined when it stays unreadable. `unknown` means its run is live and holds nothing under the
 * id; once the run has ended the answer is `applied` or `not_applied`. `gone` is a definite 404 or
 * 403: the run or its chat is no longer there to ask.
 */
export async function readSteerDisposition(
  chatId: string,
  streamId: string,
  steeringId: string
): Promise<SteerDisposition | undefined> {
  for (let attempt = 1; attempt <= DISPOSITION_READ_ATTEMPTS; attempt++) {
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort('disposition_read_timeout'),
      DISPOSITION_READ_TIMEOUT_MS
    )
    try {
      const { status } = await requestJson(copilotChatSteerDispositionContract, {
        body: { streamId, chatId, steeringId },
        signal: controller.signal,
      })
      return status
    } catch (error) {
      if (isApiClientError(error) && (error.status === 404 || error.status === 403)) return 'gone'
    } finally {
      clearTimeout(timeout)
    }
    if (attempt < DISPOSITION_READ_ATTEMPTS) {
      await sleep(backoffWithJitter(attempt, null, { baseMs: 500, maxMs: 4000 }))
    }
  }
  return undefined
}

/** Bounds one disposition read, so a hung read neither holds a steer nor its queue for long. */
export const DISPOSITION_READ_TIMEOUT_MS = 10_000
/**
 * Bounds one steer request, so a hung one falls to the unclear path (asked again, then read when
 * its run ends) instead of holding Send now. Sim's own worker call gives up after 3s.
 */
export const STEER_REQUEST_TIMEOUT_MS = 10_000

/**
 * A queue entry that goes out, if at all, as a turn under `steeringId`. One waiting on the run it
 * was steered into (`steeredInto`) is shown in that run's turn, not the queue, and held out of the
 * drain until its fate is read. Send now is the user's say-so, so an earlier hold or retry wait no
 * longer applies.
 */
export function steeredEntry(
  message: QueuedMothershipMessage,
  steeringId: string,
  steeredInto?: string
): QueuedMothershipMessage {
  return {
    ...withoutRequeueFields(message),
    resumeUserMessageId: steeringId,
    steeringId,
    admissionUnknown: false,
    ...(steeredInto ? { steeredInto } : {}),
  }
}

interface TranscriptRow {
  id: string
  role: 'user' | 'assistant'
  streamId?: string
}

/**
 * Places a steered message in its turn, as the server stores it: after the turn's own message and
 * any earlier steer, ahead of the turn's reply. A transcript without the turn gets it at the end;
 * one that already holds it is returned as is.
 */
export function withSteer<T extends TranscriptRow>(messages: T[], steer: T): T[] {
  if (messages.some((message) => message.id === steer.id)) return messages
  const ownerIndex = messages.findIndex(
    (message) => message.role === 'user' && message.id === steer.streamId
  )
  if (ownerIndex === -1) return [...messages, steer]
  const index = afterTurnSteers(messages, ownerIndex, messages[ownerIndex].id)
  return [...messages.slice(0, index), steer, ...messages.slice(index)]
}

/**
 * The index just past turn `turnId`'s own message, at `ownerIndex`, and the steers stored after
 * it: where the turn's reply, or its next steer, goes.
 */
export function afterTurnSteers(
  messages: readonly TranscriptRow[],
  ownerIndex: number,
  turnId: string
): number {
  let index = ownerIndex + 1
  while (
    messages[index]?.role === 'user' &&
    !startsTurn(messages[index]) &&
    turnOf(messages[index]) === turnId
  )
    index++
  return index
}
