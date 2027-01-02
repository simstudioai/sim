import { isRecordLike, toRecord } from '@sim/utils/object'
import { buildMothershipErrorTag } from '@/lib/mothership/chat/error-tag'
import { resolveStreamToolOutcome } from '@/lib/mothership/chat/stream-tool-outcome'
import { reduceTaskState } from '@/lib/mothership/chat/task-state'
import {
  MothershipStreamV1CompletionStatus,
  MothershipStreamV1EventType,
  MothershipStreamV1RunKind,
  MothershipStreamV1SpanLifecycleEvent,
  MothershipStreamV1SpanPayloadKind,
  MothershipStreamV1ToolPhase,
} from '@/lib/mothership/generated/mothership-stream-v1'
import { ToolActivity } from '@/lib/mothership/generated/protocol'
import { CallIntegrationTool } from '@/lib/mothership/generated/tool-catalog-v1'
import {
  type PersistedStreamEventEnvelope,
  subagentSpanData,
} from '@/lib/mothership/request/session/contract'
import type { TaskBlockInfo } from '@/lib/mothership/request/types'
import { readFrameActivity } from '@/lib/mothership/tools/activity'
import {
  CONTEXT_COMPACTION_DISPLAY_TITLE,
  normalizeToolActivityDescription,
  refineStreamingCliToolName,
} from '@/lib/mothership/tools/display'
import { extractStreamingStringArgument } from '@/lib/mothership/tools/streaming-args'
import { INPUT_APPLIED_CODE } from '@/app/workspace/[workspaceId]/home/hooks/steer'

/**
 * The single deterministic model of one assistant turn, derived purely from the
 * worker wire stream. Every tool and subagent is a {@link LifecycleNode} with one
 * explicit terminal source, so rendering reads node status instead of inferring
 * it from transport, preview sessions, or a turn-complete sweep. Parallel
 * subagents are independent span lanes; nested subagents nest by `parentSpanId`.
 */

/** The root span lane id the worker stamps on main-agent (non-subagent) events. */
export const MAIN_SPAN = 'main'

/**
 * Terminal-bearing status for a single node. `running` and `awaiting_approval`
 * are the non-terminal values; everything else is read from an explicit wire
 * terminal (tool `result`, span `end`) or propagated from the turn terminal.
 */
export type NodeStatus =
  'running' | 'awaiting_approval' | 'success' | 'error' | 'cancelled' | 'skipped' | 'rejected'

/** Turn-level status. Terminal values come from the wire `complete`/`error`. */
export type TurnStatus = 'streaming' | 'complete' | 'error' | 'cancelled'

type TextChannel = 'assistant' | 'thinking'

interface NodeBase {
  /** Stable node id. Tools use `toolCallId`; agents use `spanId`; text/synthetic use a derived id. */
  id: string
  /** The span lane this node belongs to (`MAIN_SPAN` for the main agent). */
  spanId: string
  /** Arrival order key (wire `seq`), monotonic within a turn. */
  seq: number
  /**
   * Wall-clock (wire `ts`) the node opened. Serialized as the block `timestamp`
   * so it always means epoch-ms (never the wire seq), driving duration UI and
   * surviving the reconnect round-trip. Absent only when `ts` was unavailable.
   */
  startedAtMs?: number
}

export interface ToolNode extends NodeBase {
  kind: 'tool'
  name: string
  status: NodeStatus
  args?: Record<string, unknown>
  activity?: ToolActivity
  /** A gateway call rebound to its resolved operation, whose arguments are the operation's own. */
  resolvedOperation?: boolean
  streamingArgs?: string
  uiTitle?: string
  /** Model-authored activity text preserved across stream and snapshot replay. */
  activityDescription?: string
  /**
   * Model-authored activity phrase for a gateway-resolved integration call
   * (e.g. "Reading recent emails"). Captured when the authoritative resolved
   * frame rebinds the node's name to the exact operation, because the resolved
   * args no longer carry the gateway's `description` field.
   */
  integrationDescription?: string
  /** Per-call `ui.hidden` flag — the node is tracked for side effects but not rendered. */
  hidden?: boolean
  result?: { success: boolean; output?: unknown; error?: string }
}

export interface AgentNode extends NodeBase {
  kind: 'agent'
  /** Span lane of the run that invoked this one (`MAIN_SPAN` for a direct child). */
  parentSpanId: string
  /** Display id (e.g. `file`, `workflow`) — never a routing key (collides across siblings). */
  agentId: string
  /** The outer delegation tool_use that triggered this run; links the trigger tool node. */
  triggerToolCallId?: string
  /** Orchestrator-chosen display name for this delegation (falls back to the agent label). */
  displayName?: string
  status: NodeStatus
  /** Wire seq at which the run terminated (span end), for ordering the close marker. */
  endSeq?: number
  /** The terminal failure reported by this child, independent of its tools. */
  error?: string
}

interface TextNode extends NodeBase {
  kind: 'text'
  channel: TextChannel
  text: string
  /** Wall-clock (wire `ts`) the segment was superseded by the next lane content. */
  endedAtMs?: number
}

/**
 * A background task the turn armed (`run`/`task_armed`); resolves in place when the
 * task's notification is steered into this same turn (`run`/`task_delivered`). The
 * pill under the turn (mothership 21-background-tasks.md §6.4).
 */
interface TaskNode extends NodeBase {
  kind: 'task'
  task: TaskBlockInfo
}

type LifecycleNode = ToolNode | AgentNode | TextNode | TaskNode

export interface TurnModel {
  status: TurnStatus
  /** All nodes by id. */
  nodes: Map<string, LifecycleNode>
  /** Node ids in arrival order — the projection orders within a lane by this. */
  order: string[]
  /** spanId -> agent node id (always equal to spanId). */
  agentBySpanId: Map<string, string>
  /** `${spanId}::${channel}` -> currently-open text node id (cleared on a lane break). */
  openTextByKey: Map<string, string>
  /**
   * Results that arrived before their tool `call` (out-of-order), keyed by
   * toolCallId. Raw `status`/`output` are kept so the outcome (incl. output-based
   * cancellation) resolves identically to the in-order path when drained.
   */
  bufferedResults: Map<
    string,
    { success: boolean; output?: unknown; status?: unknown; error?: string }
  >
  /**
   * Maps a tool call id to another tool node it folds into. Used for the
   * `apply_file_edit` -> `prepare_file_edit` row merge so the write streams into the
   * single "writing" row rather than a second row.
   */
  toolAlias: Map<string, string>
  /** Highest applied wire seq; events at or below are no-ops (cursor-idempotent replay). */
  lastSeq: number
  /**
   * Turn admission refused this turn because its id names a steer a run already applied: the
   * message is in that run's turn, so the refusal is no failure and shows none.
   */
  inputApplied: boolean
}

export function createTurnModel(): TurnModel {
  return {
    status: 'streaming',
    nodes: new Map(),
    order: [],
    agentBySpanId: new Map(),
    openTextByKey: new Map(),
    bufferedResults: new Map(),
    toolAlias: new Map(),
    lastSeq: 0,
    inputApplied: false,
  }
}

const WORKSPACE_FILE_TOOL = 'prepare_file_edit'
const EDIT_CONTENT_TOOL = 'apply_file_edit'

/** Resolves a tool call id through the alias map (e.g. apply_file_edit -> its prepare_file_edit row). */
export function resolveToolId(model: TurnModel, id: string): string {
  return model.toolAlias.get(id) ?? id
}

/**
 * Finds the most recent `prepare_file_edit` tool node in a span so an `apply_file_edit`
 * write folds into it (the single "writing" row). Co-location in the file
 * subagent's span is the link — no coupling to preview phases. The caller
 * reopens whatever this returns, including an already-settled row (an edit after
 * a completed write is the same file operation continuing), which is the
 * intended single-row behavior, not the old preview-gated parent reuse.
 */
function findWorkspaceFileNodeInSpan(model: TurnModel, spanId: string): ToolNode | undefined {
  for (let i = model.order.length - 1; i >= 0; i--) {
    const node = model.nodes.get(model.order[i])
    if (node?.kind === 'tool' && node.spanId === spanId && node.name === WORKSPACE_FILE_TOOL) {
      return node
    }
  }
  return undefined
}

/**
 * The file agent writes a file as strictly sequential `prepare_file_edit` +
 * `apply_file_edit` section pairs, waiting for each to finish before the next. So
 * when a new section's `prepare_file_edit` opens, any earlier `prepare_file_edit` row
 * still `running` in the same span is a completed section whose closing
 * `apply_file_edit` result was reordered or dropped — finalize it as success so its
 * "writing" spinner resolves when the next section starts, instead of lingering
 * until the turn-terminal sweep. A no-op on the happy path (prior rows already
 * settled on their own result).
 */
function finalizeStaleWorkspaceFiles(model: TurnModel, spanId: string): void {
  for (const id of model.order) {
    const node = model.nodes.get(id)
    if (
      node?.kind === 'tool' &&
      node.spanId === spanId &&
      node.name === WORKSPACE_FILE_TOOL &&
      node.status === 'running'
    ) {
      node.status = 'success'
      node.streamingArgs = undefined
    }
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * The integration gateway intentionally emits a second authoritative call frame
 * under the SAME provider call id once the worker resolves the exact server-owned
 * operation (call_integration_tool -> e.g. gmail_read_v2). Rebind the node to
 * that operation so the row brands from the real integration (name -> block
 * registry) and keep only the model-authored `description` for presentation —
 * the caller then replaces args with the resolved operation args, which no
 * longer carry the gateway envelope fields.
 */
function rebindResolvedIntegrationCall(node: ToolNode, toolName: string): void {
  if (node.name !== CallIntegrationTool.id) return
  if (!toolName || toolName === CallIntegrationTool.id) return
  const description =
    asString(node.args?.description)?.trim() ||
    extractStreamingStringArgument(node.streamingArgs, 'description')?.trim()
  if (description) node.integrationDescription = description
  node.name = toolName
  node.streamingArgs = undefined
  node.resolvedOperation = true
}

/**
 * Reads a wire event payload as a generic record. The payload is a wide
 * discriminated union; the reducer accesses fields uniformly, so this narrows
 * through the `unknown`-typed {@link isRecordLike} guard rather than a double cast.
 */
function payloadRecord(payload: unknown): Record<string, unknown> {
  return toRecord(payload)
}

/** Parses a wire `ts` to epoch ms, or undefined when absent/unparseable. */
function tsToMs(ts: unknown): number | undefined {
  if (typeof ts !== 'string' || ts === '') return undefined
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? ms : undefined
}

const TERMINAL_NODE_STATUSES = new Set<NodeStatus>([
  'success',
  'error',
  'cancelled',
  'skipped',
  'rejected',
])

function isNodeTerminal(status: NodeStatus): boolean {
  return TERMINAL_NODE_STATUSES.has(status)
}

/** Maps the wire turn-completion status to the status propagated to open nodes. */
function turnTerminalNodeStatus(turn: Exclude<TurnStatus, 'streaming'>): NodeStatus {
  if (turn === 'cancelled') return 'cancelled'
  if (turn === 'error') return 'error'
  return 'success'
}

/** Closes a span's open text segment for `channel`, stamping its end time. */
function closeOpenText(
  model: TurnModel,
  spanId: string,
  channel: TextChannel,
  atMs?: number
): void {
  const key = `${spanId}::${channel}`
  const nodeId = model.openTextByKey.get(key)
  if (!nodeId) return
  if (atMs !== undefined) {
    const node = model.nodes.get(nodeId)
    if (node?.kind === 'text' && node.endedAtMs === undefined) node.endedAtMs = atMs
  }
  model.openTextByKey.delete(key)
}

/** Drops any open text segments in a lane so the next text starts a fresh node. */
function breakLane(model: TurnModel, spanId: string, atMs?: number): void {
  closeOpenText(model, spanId, 'assistant', atMs)
  closeOpenText(model, spanId, 'thinking', atMs)
}

function appendText(
  model: TurnModel,
  spanId: string,
  channel: TextChannel,
  text: string,
  seq: number,
  atMs?: number
): void {
  if (!text) return
  const key = `${spanId}::${channel}`
  const openId = model.openTextByKey.get(key)
  const open = openId ? model.nodes.get(openId) : undefined
  if (open && open.kind === 'text') {
    open.text += text
    return
  }
  // A new segment supersedes the other channel's open text (e.g. the answer
  // starts after thinking), which bounds the thinking segment's duration.
  closeOpenText(model, spanId, channel === 'thinking' ? 'assistant' : 'thinking', atMs)
  const node: TextNode = {
    kind: 'text',
    id: `text:${seq}`,
    spanId,
    channel,
    text,
    seq,
    ...(atMs !== undefined ? { startedAtMs: atMs } : {}),
  }
  model.nodes.set(node.id, node)
  model.order.push(node.id)
  model.openTextByKey.set(key, node.id)
}

/**
 * Applies a result that raced ahead of its tool `call` (buffered under `fromId`)
 * onto `node`, then clears the buffer. Used by the normal call path and by the
 * apply_file_edit -> prepare_file_edit merge, where the buffer is keyed by the
 * apply_file_edit id but folds into the prepare_file_edit row.
 */
function drainBufferedResult(model: TurnModel, fromId: string, node: ToolNode): void {
  const buffered = model.bufferedResults.get(fromId)
  if (!buffered) return
  model.bufferedResults.delete(fromId)
  node.status = resolveStreamToolOutcome({
    status: asString(buffered.status),
    success: buffered.success,
    output: buffered.output,
  })
  node.result = {
    success: buffered.success,
    output: buffered.output,
    ...(buffered.error ? { error: buffered.error } : {}),
  }
  node.streamingArgs = undefined
}

function upsertToolNode(
  model: TurnModel,
  id: string,
  spanId: string,
  name: string,
  seq: number,
  atMs?: number
): ToolNode {
  const existing = model.nodes.get(id)
  if (existing && existing.kind === 'tool') {
    // Fill blanks, and refine CLI names: the worker's partial frame names CLI rows
    // `sim_cli` (args unknowable mid-stream), streaming deltas may refine that to a
    // provisional `cli_*`, and the finalized frame carries the authoritative verb —
    // so any cli-family name accepts a different cli-family (or authoritative)
    // successor. Scoped to the cli family so the gateway rebind's model-authored
    // branding is never clobbered by a later frame.
    const cliFamily = existing.name === 'sim_cli' || existing.name.startsWith('cli_')
    if (name && (!existing.name || (cliFamily && name !== existing.name && name !== 'sim_cli'))) {
      existing.name = name
    }
    return existing
  }
  const node: ToolNode = {
    kind: 'tool',
    id,
    spanId,
    name,
    status: 'running',
    seq,
    ...(atMs !== undefined ? { startedAtMs: atMs } : {}),
  }
  model.nodes.set(id, node)
  model.order.push(id)
  // A tool starting (or any structural event) closes the current text run.
  breakLane(model, spanId, atMs)
  drainBufferedResult(model, id, node)
  return node
}

function applyToolResult(
  model: TurnModel,
  id: string,
  success: boolean,
  status: unknown,
  output: unknown,
  error: string | undefined
): void {
  const existing = model.nodes.get(id)
  if (existing && existing.kind === 'tool') {
    existing.status = resolveStreamToolOutcome({ status: asString(status), success, output })
    existing.result = { success, output, ...(error ? { error } : {}) }
    // The args have fully resolved; drop the partial stream so the title and
    // any re-serialization read the final args, not truncated streaming JSON.
    existing.streamingArgs = undefined
    return
  }
  // Result before call: buffer raw fields until the call materializes the node;
  // the outcome (incl. output-based cancellation) is resolved on drain.
  model.bufferedResults.set(id, { success, output, status, ...(error ? { error } : {}) })
}

/**
 * Materializes a subagent lane on first reference. Subagent-scoped content
 * (text/thinking/tool) can be reduced before its `subagent_start` under heavy
 * parallel bursts (many subagents streaming into one ordered channel); without
 * the owning `AgentNode` the serializer can't attribute the content, so it leaks
 * into the main lane and the subagent's thinking is dropped until the start
 * lands. The wire scope already carries the lane identity (the worker tags every
 * forwarded subagent event with its agent id/span), so the lane is rebuilt
 * deterministically from the content event itself — the symmetric counterpart to
 * buffering a result before its call. The later `subagent_start` finds this node
 * and no-ops.
 */
function ensureSubagentLane(
  model: TurnModel,
  spanId: string,
  scope: { agentId?: string; parentSpanId?: string; parentToolCallId?: string } | undefined,
  seq: number,
  atMs?: number
): void {
  if (spanId === MAIN_SPAN || model.agentBySpanId.has(spanId)) return
  const node: AgentNode = {
    kind: 'agent',
    id: spanId,
    spanId,
    parentSpanId: scope?.parentSpanId ?? MAIN_SPAN,
    agentId: scope?.agentId ?? '',
    status: 'running',
    seq,
    ...(atMs !== undefined ? { startedAtMs: atMs } : {}),
    ...(scope?.parentToolCallId ? { triggerToolCallId: scope.parentToolCallId } : {}),
  }
  model.nodes.set(node.id, node)
  model.order.push(node.id)
  model.agentBySpanId.set(spanId, node.id)
}

/**
 * Folds one wire envelope into the model. Pure accumulator: it mutates and
 * returns the same `model` (the streaming hot path keeps one model per turn).
 * `seq` is the monotonic wire cursor — the contract guarantees it is always a
 * finite number — so it is the sole ordering and idempotency key: an event at
 * or below the applied high-water mark is a replay and no-ops (reconnect replay
 * over a populated model is a no-op; replay into a fresh model rebuilds the
 * identical tree).
 */
export function reduceEvent(model: TurnModel, envelope: PersistedStreamEventEnvelope): TurnModel {
  const seq = envelope.seq
  if (seq <= model.lastSeq) return model
  model.lastSeq = seq
  const tsMs = tsToMs(envelope.ts)
  const scope = envelope.scope
  const spanId = scope?.spanId ?? MAIN_SPAN

  switch (envelope.type) {
    case MothershipStreamV1EventType.text: {
      const payload = envelope.payload
      ensureSubagentLane(model, spanId, scope, seq, tsMs)
      appendText(model, spanId, payload.channel as TextChannel, payload.text, seq, tsMs)
      break
    }
    case MothershipStreamV1EventType.tool: {
      const payload = payloadRecord(envelope.payload)
      // Preview phases are a separate panel concern (decoupled from tool status).
      if ('previewPhase' in payload) break
      const rawToolCallId = asString(payload.toolCallId)
      if (!rawToolCallId) break
      const toolName = asString(payload.toolName) ?? ''
      ensureSubagentLane(model, spanId, scope, seq, tsMs)
      const phase = payload.phase
      if (phase === MothershipStreamV1ToolPhase.call) {
        // apply_file_edit folds into its span's prepare_file_edit row (the write
        // continues in the single "writing" row), reopening it for the edit.
        if (toolName === EDIT_CONTENT_TOOL) {
          // A re-emitted apply_file_edit call (same tool call id — duplicate/replay)
          // must keep its ORIGINAL target row. Re-running the span lookup can
          // return a newer prepare_file_edit, and folding into that would leave the
          // first (already reopened) row running with no result ever closing it —
          // a spinner stuck until the turn-terminal sweep. So once aliased, reuse.
          const aliasedId = model.toolAlias.get(rawToolCallId)
          const aliasedParent = aliasedId ? model.nodes.get(aliasedId) : undefined
          const parent =
            aliasedParent?.kind === 'tool'
              ? aliasedParent
              : findWorkspaceFileNodeInSpan(model, spanId)
          if (parent) {
            model.toolAlias.set(rawToolCallId, parent.id)
            parent.status = 'running'
            parent.result = undefined
            // A result that raced ahead of this call was buffered under the
            // apply_file_edit id; fold it into the reopened prepare_file_edit row.
            drainBufferedResult(model, rawToolCallId, parent)
            break
          }
        }
        // A new file section opening settles any earlier still-running section row
        // in this span (the file agent writes sections sequentially).
        if (toolName === WORKSPACE_FILE_TOOL && !model.nodes.has(rawToolCallId)) {
          finalizeStaleWorkspaceFiles(model, spanId)
        }
        const node = upsertToolNode(
          model,
          resolveToolId(model, rawToolCallId),
          spanId,
          toolName,
          seq,
          tsMs
        )
        const args = isRecordLike(payload.arguments) ? payload.arguments : undefined
        const frameActivity = readFrameActivity({ toolName, args }, node)
        rebindResolvedIntegrationCall(node, toolName)
        node.activityDescription ??= normalizeToolActivityDescription(payload.activityDescription)
        // Sim stamps this onto the call frame for a tool it is holding behind a
        // permission prompt. Only ever moves a live node INTO the waiting state;
        // a node that already has a result stays terminal, so a replayed call
        // frame cannot reopen an answered prompt.
        const callStatus = asString(payload.status)
        if (callStatus === 'awaiting_approval' && !isNodeTerminal(node.status) && !node.result) {
          node.status = 'awaiting_approval'
        } else if (callStatus === 'executing' && node.status === 'awaiting_approval') {
          // The user allowed it; Sim re-emits the call frame so the card turns
          // back into an ordinary running row without waiting for the result.
          node.status = 'running'
          // It starts running now: the time spent waiting on the user is not its own.
          if (tsMs !== undefined) node.startedAtMs = tsMs
        }
        // Only the snapshot-replay path (contentBlocksToModel) carries `activity`
        // and `integrationDescription` — the live wire never does; they restore
        // the grouping and the rebound gateway description across a rebuild.
        const restoredActivity = isRecordLike(payload.activity)
          ? ToolActivity.safeParse(payload.activity)
          : undefined
        if (restoredActivity?.success) node.activity = restoredActivity.data
        const restoredDescription = asString(payload.integrationDescription)
        if (restoredDescription) node.integrationDescription = restoredDescription
        if (args) node.args = args
        node.activity ??= frameActivity
        const ui = isRecordLike(payload.ui) ? payload.ui : undefined
        if (ui?.hidden === true) node.hidden = true
      } else if (phase === MothershipStreamV1ToolPhase.args_delta) {
        const node = upsertToolNode(
          model,
          resolveToolId(model, rawToolCallId),
          spanId,
          toolName,
          seq,
          tsMs
        )
        const delta = asString(payload.argumentsDelta)
        if (delta) node.streamingArgs = (node.streamingArgs ?? '') + delta
        // Progressive CLI title: upgrade the row's placeholder to the specific verb
        // as soon as enough argv tokens have streamed to name the command — the
        // browser mirror of the server handler's refinement. The activity header
        // holds it back until the model's description arrives.
        if (delta && (node.name === 'sim_cli' || node.name.startsWith('cli_'))) {
          const refined = refineStreamingCliToolName(node.streamingArgs ?? '')
          if (refined && refined !== node.name) node.name = refined
        }
      } else if (phase === MothershipStreamV1ToolPhase.result) {
        applyToolResult(
          model,
          resolveToolId(model, rawToolCallId),
          payload.success === true,
          payload.status,
          payload.output,
          asString(payload.error)
        )
      }
      break
    }
    case MothershipStreamV1EventType.span: {
      const payload = envelope.payload
      if (payload.kind !== MothershipStreamV1SpanPayloadKind.subagent) break
      const data = subagentSpanData(payload.data)
      const triggerToolCallId = scope?.parentToolCallId
      const agentId = asString(payload.agent) ?? scope?.agentId ?? ''
      const displayName = data.name
      const resolvedSpanId =
        scope?.spanId ?? (triggerToolCallId ? `span:${triggerToolCallId}` : `span:${seq}`)
      const parentSpanId = scope?.parentSpanId ?? MAIN_SPAN

      if (payload.event === MothershipStreamV1SpanLifecycleEvent.start) {
        breakLane(model, parentSpanId, tsMs)
        const existingId = model.agentBySpanId.get(resolvedSpanId)
        const existing = existingId ? model.nodes.get(existingId) : undefined
        if (existing && existing.kind === 'agent') {
          // The lane was pre-created by ensureSubagentLane from a content event
          // that raced ahead of this start. That event's scope may omit agentId
          // (contract-optional) while only this start carries payload.agent —
          // an empty agentId makes the downstream parsers drop the whole lane.
          // Reconcile instead of ignoring the start — and overwrite a NONEMPTY
          // mismatched provisional owner too: a racing content event's
          // scope.agentId can name the forwarding caller (e.g. superagent),
          // while this start's payload.agent is the authoritative lane owner.
          if (agentId && existing.agentId !== agentId) existing.agentId = agentId
          if (displayName) existing.displayName = displayName
          if (!existing.triggerToolCallId && triggerToolCallId) {
            existing.triggerToolCallId = triggerToolCallId
          }
          if (existing.parentSpanId === MAIN_SPAN && parentSpanId !== MAIN_SPAN) {
            existing.parentSpanId = parentSpanId
          }
          if (existing.startedAtMs === undefined && tsMs !== undefined) {
            existing.startedAtMs = tsMs
          }
          break
        }
        const node: AgentNode = {
          kind: 'agent',
          id: resolvedSpanId,
          spanId: resolvedSpanId,
          parentSpanId,
          agentId,
          status: 'running',
          seq: seq,
          ...(tsMs !== undefined ? { startedAtMs: tsMs } : {}),
          ...(triggerToolCallId ? { triggerToolCallId } : {}),
          ...(displayName ? { displayName } : {}),
        }
        model.nodes.set(node.id, node)
        model.order.push(node.id)
        model.agentBySpanId.set(resolvedSpanId, node.id)
      } else if (payload.event === MothershipStreamV1SpanLifecycleEvent.end) {
        breakLane(model, resolvedSpanId, tsMs)
        const node = model.nodes.get(resolvedSpanId)
        const error = data.error
        const spanErrored = Boolean(error)
        if (node && node.kind === 'agent' && !isNodeTerminal(node.status)) {
          node.status = spanErrored ? 'error' : 'success'
          node.endSeq = seq
          if (error) node.error = error
        }
        // The lane is over: settle any tool row still `running` in it (its
        // result was dropped or reordered past the end). Left open, the row
        // pins the whole group expanded and shimmering for the rest of the
        // turn even though the subagent already returned. A late result event
        // still corrects this — applyToolResult overwrites unconditionally.
        for (const id of model.order) {
          const stale = model.nodes.get(id)
          if (stale?.kind === 'tool' && stale.spanId === resolvedSpanId) {
            if (stale.status === 'running') {
              stale.status = spanErrored ? 'error' : 'success'
              stale.streamingArgs = undefined
            }
          }
        }
      }
      break
    }
    case MothershipStreamV1EventType.run: {
      const payload = envelope.payload
      const kind = payload.kind
      if (kind === 'task_armed' || kind === 'task_delivered') {
        const id = `task:${payload.taskId}`
        const node = model.nodes.get(id)
        const task = reduceTaskState(node?.kind === 'task' ? node.task : undefined, payload)
        if (!task) break
        if (node?.kind === 'task') {
          node.task = task
        } else {
          model.nodes.set(id, {
            id,
            kind: 'task',
            spanId,
            seq,
            ...(tsMs !== undefined ? { startedAtMs: tsMs } : {}),
            task,
          })
          model.order.push(id)
        }
      } else if (kind === MothershipStreamV1RunKind.compaction_start) {
        ensureSubagentLane(model, spanId, scope, seq, tsMs)
        const node = upsertToolNode(
          model,
          `compaction:${seq}`,
          spanId,
          'context_compaction',
          seq,
          tsMs
        )
        node.uiTitle = CONTEXT_COMPACTION_DISPLAY_TITLE
      } else if (kind === MothershipStreamV1RunKind.compaction_done) {
        ensureSubagentLane(model, spanId, scope, seq, tsMs)
        let finalized = false
        for (let i = model.order.length - 1; i >= 0; i--) {
          const node = model.nodes.get(model.order[i])
          if (
            node?.kind === 'tool' &&
            node.spanId === spanId &&
            node.name === 'context_compaction' &&
            node.status === 'running'
          ) {
            node.status = 'success'
            node.uiTitle = CONTEXT_COMPACTION_DISPLAY_TITLE
            finalized = true
            break
          }
        }
        if (!finalized) {
          const node = upsertToolNode(
            model,
            `compaction:${seq}`,
            spanId,
            'context_compaction',
            seq,
            tsMs
          )
          node.status = 'success'
          node.uiTitle = CONTEXT_COMPACTION_DISPLAY_TITLE
        }
      }
      break
    }
    case MothershipStreamV1EventType.error: {
      // The error tag is content (rendered inline by the error special-tag); turn
      // termination on error is applied by the stream loop's terminal handling,
      // not here, so a non-fatal mid-stream error event never settles the turn.
      if (envelope.payload.code === INPUT_APPLIED_CODE) {
        model.inputApplied = true
        break
      }
      const tag = buildMothershipErrorTag(envelope.payload)
      const key = `${spanId}::assistant`
      const openId = model.openTextByKey.get(key)
      const open = openId ? model.nodes.get(openId) : undefined
      if (open && open.kind === 'text') {
        if (!open.text.includes(tag)) {
          const prefix = open.text.length > 0 && !open.text.endsWith('\n') ? '\n' : ''
          open.text += prefix + tag
        }
      } else {
        appendText(model, spanId, 'assistant', tag, seq, tsMs)
      }
      break
    }
    case MothershipStreamV1EventType.complete: {
      const payload = payloadRecord(envelope.payload)
      // An async pause is not a turn terminal — the paused tools/subagents
      // legitimately stay open until a later resume leg completes them.
      const response = isRecordLike(payload.response) ? payload.response : undefined
      if (response && 'async_pause' in response) break
      const status = payload.status
      if (status === MothershipStreamV1CompletionStatus.cancelled) {
        applyTurnTerminal(model, 'cancelled')
      } else if (status === MothershipStreamV1CompletionStatus.error) {
        applyTurnTerminal(model, 'error')
      } else {
        applyTurnTerminal(model, 'complete')
      }
      break
    }
    default:
      break
  }
  return model
}

/**
 * Sets the turn terminal and propagates it to every still-running node. This is
 * the deterministic replacement for the old `interrupted` sweep: a clean
 * `complete` settles stragglers as `success` (the turn succeeded), a stop as
 * `cancelled`, an error as `error`. With explicit tool/span terminals there are
 * normally no stragglers, so this is the abort/disconnect safety net, not a
 * routine path.
 */
export function applyTurnTerminal(model: TurnModel, turn: Exclude<TurnStatus, 'streaming'>): void {
  model.status = turn
  const nodeStatus = turnTerminalNodeStatus(turn)
  for (const id of model.order) {
    const node = model.nodes.get(id)
    if (!node || node.kind === 'text' || node.kind === 'task') continue
    // An unanswered permission prompt is a straggler too: the turn ended, so
    // the card must stop offering actions rather than sit there forever.
    if (node.status === 'running' || node.status === 'awaiting_approval') {
      node.status = nodeStatus
      // Close a straggler subagent lane (no explicit span end) so the serializer
      // emits its `subagent_end` and the group resolves — otherwise the
      // delegating spinner spins forever after a model-driven terminal
      // (error/disconnect), the bug the snapshot path closes via `endedAt`.
      if (node.kind === 'agent' && node.endSeq === undefined) {
        node.endSeq = model.lastSeq
      }
    }
  }
  if (turn === 'error') endMainLaneOnError(model)
}

const ERROR_TAG_OPEN = '<mothership-error>'
const ERROR_TAG_CLOSE = '</mothership-error>'

/**
 * The node the serialized turn ends on: the entry with the highest seq, later entries winning ties
 * as the serializer's stable sort does (an agent's close marker sits at its `endSeq`).
 */
function lastSerializedNode(model: TurnModel): LifecycleNode | undefined {
  let last: LifecycleNode | undefined
  let lastSeq = Number.NEGATIVE_INFINITY
  for (const id of model.order) {
    const node = model.nodes.get(id)
    if (!node || (node.kind === 'text' && !node.text) || (node.kind === 'tool' && node.hidden)) {
      continue
    }
    const seq = node.kind === 'agent' ? Math.max(node.seq, node.endSeq ?? node.seq) : node.seq
    if (seq >= lastSeq) {
      last = node
      lastSeq = seq
    }
  }
  return last
}

/** The latest error tag the turn carried, in any lane. */
function latestErrorTag(model: TurnModel): string | undefined {
  for (let i = model.order.length - 1; i >= 0; i--) {
    const node = model.nodes.get(model.order[i])
    if (node?.kind !== 'text') continue
    const end = node.text.lastIndexOf(ERROR_TAG_CLOSE)
    const start = end < 0 ? -1 : node.text.lastIndexOf(ERROR_TAG_OPEN, end)
    if (start >= 0) return node.text.slice(start, end + ERROR_TAG_CLOSE.length)
  }
  return undefined
}

/**
 * A failed turn always ends on an error tag in the main lane, which the transcript shows as the
 * turn's failure notice with `Try again`. Without this, an error raised inside a subagent lane, or a
 * failure reported only by `complete{status: error}`, left the turn ending on no notice at all.
 * Reuses the latest error the turn carried, else the generic fallback.
 */
function endMainLaneOnError(model: TurnModel): void {
  if (model.inputApplied) return
  const last = lastSerializedNode(model)
  const endsOnMainText =
    last?.kind === 'text' && last.spanId === MAIN_SPAN && last.channel === 'assistant'
  if (endsOnMainText && last.text.trimEnd().endsWith(ERROR_TAG_CLOSE)) return
  const tag = latestErrorTag(model) ?? buildMothershipErrorTag({ message: '' })
  if (endsOnMainText) {
    last.text += (last.text.endsWith('\n') ? '' : '\n') + tag
    return
  }
  breakLane(model, MAIN_SPAN)
  const node: TextNode = {
    kind: 'text',
    id: `turn-error:${model.lastSeq}`,
    spanId: MAIN_SPAN,
    channel: 'assistant',
    text: tag,
    seq: model.lastSeq,
  }
  model.nodes.set(node.id, node)
  model.order.push(node.id)
}
