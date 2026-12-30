import { isRecordLike } from '@sim/utils/object'

/** Tool outputs whose `cost` is data the tool returned, not what the call cost. */
const outsideToolOutputs = new WeakSet<object>()

/**
 * Marks the output of a tool whose code or outputs a user defined. The model and the trace still
 * see its `cost`, which {@link toolOutputCost} never bills.
 */
export function markOutsideToolOutput(output: unknown): void {
  if (isRecordLike(output)) outsideToolOutputs.add(output)
}

/** What a tool call cost, as its handler or the hosted-key billing recorded on its output. */
export function toolOutputCost(output: unknown): number {
  if (!isRecordLike(output) || outsideToolOutputs.has(output) || !isRecordLike(output.cost)) {
    return 0
  }
  const { total } = output.cost
  return typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : 0
}
