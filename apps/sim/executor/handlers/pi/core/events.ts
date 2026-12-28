/**
 * Normalization layer for the Pi agent event stream. Both backends produce the
 * same logical events — the local backend via the SDK `session.subscribe`
 * callback, the cloud backend via `pi --mode json` stdout lines — so this module
 * maps either source into a single {@link PiEvent} union and accumulates the
 * run totals (final text, token usage, tool calls) the handler reports.
 */

import { toRecordOrNull } from '@sim/utils/object'

/** A single normalized event emitted during a Pi run. */
export type PiEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_start'; toolName: string }
  | { type: 'tool_end'; toolName: string; isError: boolean }
  | ({ type: 'usage' } & PiTurnUsage)
  | { type: 'final'; text?: string }
  | { type: 'error'; message: string }
  | { type: 'other' }

/** A tool invocation observed during the run. */
interface PiToolCallRecord {
  name: string
  isError?: boolean
}

/**
 * Token usage of one model call, in Pi's cache-exclusive shape: `inputTokens` excludes cache reads
 * and writes, and `cacheWriteOneHourTokens` is the subset of `cacheWriteTokens` written with
 * 1-hour retention.
 */
export interface PiTurnUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheWriteOneHourTokens: number
}

/** Running totals accumulated across a Pi run. */
export interface PiRunTotals {
  finalText: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Per-call usage, kept so each call is priced at the rates of its own prompt size. */
  turns: PiTurnUsage[]
  toolCalls: PiToolCallRecord[]
  errorMessage?: string
}

/** Creates an empty totals accumulator. */
export function createPiTotals(): PiRunTotals {
  return {
    finalText: '',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    turns: [],
    toolCalls: [],
  }
}

/** Adds another run's token usage and tool calls into `total`. */
export function addPiRunUsage(total: PiRunTotals, run: PiRunTotals): void {
  total.inputTokens += run.inputTokens
  total.outputTokens += run.outputTokens
  total.cacheReadTokens += run.cacheReadTokens
  total.cacheWriteTokens += run.cacheWriteTokens
  total.turns.push(...run.turns)
  total.toolCalls.push(...run.toolCalls)
}

/**
 * Folds a normalized event into the totals. Text deltas accumulate into
 * `finalText`; usage events sum (Pi reports per-turn usage on `turn_end`).
 */
export function applyPiEvent(totals: PiRunTotals, event: PiEvent): void {
  switch (event.type) {
    case 'text':
      totals.finalText += event.text
      break
    case 'final':
      if (event.text && totals.finalText.length === 0) {
        totals.finalText = event.text
      }
      break
    case 'usage': {
      const turn: PiTurnUsage = {
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cacheReadTokens: event.cacheReadTokens,
        cacheWriteTokens: event.cacheWriteTokens,
        cacheWriteOneHourTokens: event.cacheWriteOneHourTokens,
      }
      totals.inputTokens += turn.inputTokens
      totals.outputTokens += turn.outputTokens
      totals.cacheReadTokens += turn.cacheReadTokens
      totals.cacheWriteTokens += turn.cacheWriteTokens
      totals.turns.push(turn)
      break
    }
    case 'tool_end':
      totals.toolCalls.push({ name: event.toolName, isError: event.isError })
      break
    case 'error':
      totals.errorMessage = event.message
      break
    default:
      break
  }
}

/** Returns the text to enqueue onto the content stream for an event, if any. */
export function streamTextForEvent(event: PiEvent): string | null {
  return event.type === 'text' ? event.text : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function extractAssistantText(message: Record<string, unknown>): string {
  if (!Array.isArray(message.content)) return ''
  return message.content
    .map((block) => toRecordOrNull(block))
    .filter((block): block is Record<string, unknown> => block !== null)
    .filter((block) => asString(block.type) === 'text')
    .map((block) => asString(block.text))
    .filter(Boolean)
    .join('\n')
}

/**
 * Pulls token usage from a `turn_end` event. Pi reports `{ input, output, cacheRead, cacheWrite,
 * cacheWrite1h }` with `input` already excluding cache reads and writes; the other names are the
 * shapes some provider payloads use, checked on the event and on a nested `message`/`usage` object.
 */
function extractUsage(ev: Record<string, unknown>): PiTurnUsage | null {
  const candidates: Array<Record<string, unknown>> = []
  const direct = toRecordOrNull(ev.usage)
  if (direct) candidates.push(direct)
  const message = toRecordOrNull(ev.message)
  if (message) {
    const messageUsage = toRecordOrNull(message.usage)
    if (messageUsage) candidates.push(messageUsage)
  }

  for (const usage of candidates) {
    const inputTokens =
      asNumber(usage.input) || asNumber(usage.inputTokens) || asNumber(usage.prompt_tokens)
    const outputTokens =
      asNumber(usage.output) || asNumber(usage.outputTokens) || asNumber(usage.completion_tokens)
    const cacheReadTokens = asNumber(usage.cacheRead)
    const cacheWriteTokens = asNumber(usage.cacheWrite)
    const cacheWriteOneHourTokens = Math.min(asNumber(usage.cacheWrite1h), cacheWriteTokens)
    if (inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0 || cacheWriteTokens > 0) {
      return {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cacheWriteOneHourTokens,
      }
    }
  }

  return null
}

/**
 * Normalizes a raw Pi/SDK event object into a {@link PiEvent}.
 *
 * The cloud backends feed this from a stream the sandbox already reduced to the fields read below
 * (`cloud/event-filter-source.ts`), so a field added here has to be added there too — otherwise it
 * arrives only on the local and review paths and the cloud ones silently lose it.
 */
export function normalizePiEvent(raw: unknown): PiEvent | null {
  const ev = toRecordOrNull(raw)
  if (!ev) return null

  switch (asString(ev.type)) {
    case 'message_update': {
      const assistantEvent = toRecordOrNull(ev.assistantMessageEvent)
      const deltaType = assistantEvent ? asString(assistantEvent.type) : ''
      const delta = assistantEvent ? asString(assistantEvent.delta) : ''
      if (deltaType === 'text_delta') return { type: 'text', text: delta }
      if (deltaType === 'thinking_delta') return { type: 'thinking', text: delta }
      return { type: 'other' }
    }
    case 'tool_execution_start':
      return { type: 'tool_start', toolName: asString(ev.toolName) }
    case 'tool_execution_end':
      return { type: 'tool_end', toolName: asString(ev.toolName), isError: ev.isError === true }
    case 'turn_end': {
      const usage = extractUsage(ev)
      return usage ? { type: 'usage', ...usage } : { type: 'other' }
    }
    case 'agent_end': {
      if (ev.willRetry === true) return { type: 'other' }
      const messages = Array.isArray(ev.messages) ? ev.messages : []
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = toRecordOrNull(messages[index])
        if (!message || asString(message.role) !== 'assistant') continue
        const stopReason = asString(message.stopReason)
        if (stopReason === 'error' || stopReason === 'aborted') {
          return {
            type: 'error',
            message: asString(message.errorMessage) || `Pi request ${stopReason}`,
          }
        }
        const text = extractAssistantText(message)
        return text ? { type: 'final', text } : { type: 'final' }
      }
      return { type: 'final' }
    }
    case 'error':
      return {
        type: 'error',
        message: asString(ev.error) || asString(ev.message) || 'Pi run failed',
      }
    default:
      return { type: 'other' }
  }
}

/** Parses one `pi --mode json` stdout line into a {@link PiEvent}. */
export function parseJsonLine(line: string): PiEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    return normalizePiEvent(JSON.parse(trimmed))
  } catch {
    return null
  }
}
