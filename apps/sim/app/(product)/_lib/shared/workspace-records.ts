import type { IconName } from '@sim/emcn/catalog/icon-geometry'
import { getErrorMessage } from '@sim/utils/errors'

/**
 * The records the workspace's Logs pages show, shared by their views, the server-gated fixtures and
 * the live adapters in `lib/data`, which map the existing contracts onto them.
 */

/**
 * The workspace a tab names in its heading. Example data carries the name; a live page carries only
 * the id, and the frame reads the name from the viewer's workspaces.
 */
export type TabWorkspace =
  | { id: string; name: string; description?: string }
  | { id: string; live: true }

export type RunStatus = 'completed' | 'failed' | 'waiting' | 'running' | 'cancelled'

export interface RunTrigger {
  label: string
  icon?: IconName
  providerId?: string
}

export interface RunSummary {
  /** The immutable execution identifier. */
  id: string
  workflow: { id: string; name: string }
  status: RunStatus
  trigger: RunTrigger
  startedAt: number
  durationMs: number | null
  /** Compute Units. `null` is unknown, never zero. */
  cu: number | null
}

export interface RunsData {
  workspace: TabWorkspace
  referenceTime: number
  runs: readonly RunSummary[]
}

type TraceKind =
  | 'agent'
  | 'model'
  | 'tool'
  | 'mcp'
  | 'loop'
  | 'iteration'
  | 'parallel'
  | 'branch'
  | 'workflow'
  | 'block'

export type TracePayload =
  | { format: 'json' | 'text'; content: string }
  | { format: 'withheld'; reason: string }

export interface TraceSpan {
  id: string
  name: string
  kind: TraceKind
  /** Provider identity for model turns and integration calls. */
  providerId?: string
  status: 'success' | 'error' | 'handled' | 'running'
  /** Offset from the run's start, on the root clock. */
  startMs: number
  durationMs: number
  context: readonly { id: string; label: string; value: string }[]
  input?: TracePayload
  output?: TracePayload
  /** Data a step carries beyond its input and output, such as a model's thinking and tool calls. */
  extras?: readonly { id: string; label: string; payload: TracePayload }[]
  /** When the step started and ended on the wall clock, in epoch ms, where the trace recorded it. */
  startedAt?: number
  endedAt?: number
  notice?: { tone: 'neutral' | 'warning' | 'danger'; title: string; message: string }
  children?: readonly TraceSpan[]
}

/** A file the run produced, with where it downloads from. */
export interface RunFile {
  id: string
  name: string
  /** Size, type and the workspace file version the bytes came from, written for people. */
  detail: string
  href: string
}

/** What the run cost, line by line from its usage ledger; a run from before the ledger has its total alone. */
export interface RunCost {
  items: readonly { id: string; label: string; value: string }[]
  total: string
  /** Tokens in and out, when a model ran. */
  tokens?: string
  note: string
}

export interface RunDetail extends RunSummary {
  /** The deployment that ran; a draft run has none. */
  version?: string
  trace: readonly TraceSpan[]
  files?: readonly RunFile[]
  cost?: RunCost
}

interface LiveQuery {
  data: unknown
  status: 'pending' | 'error' | 'success'
  error: unknown
  isFetching: boolean
  refetch: () => unknown
}

/**
 * How a live query reads to a workspace page: data it already holds stays on screen while a refresh
 * fails, and a first read that fails offers Retry with `failure` when the error has no message.
 */
export function queryRead(query: LiveQuery, failure: string) {
  if (query.data !== undefined) return { status: 'ready' as const }
  if (query.status === 'error')
    return {
      status: 'error' as const,
      message: getErrorMessage(query.error, failure),
      retrying: query.isFetching,
      onRetry: () => void query.refetch(),
    }
  return { status: 'pending' as const }
}
