import { UserFailure } from '@/lib/core/errors/user-failure'

const MESSAGE =
  "Approvals and async waits aren't supported inside a called workflow yet. Move this block into the parent workflow."

/**
 * Thrown when a block would pause a run that another workflow called (a Workflow block or a
 * custom block). A called workflow has no resume path: its pause is never saved, so no approval
 * or timer could ever continue it, and the caller would otherwise carry on as if it had finished.
 *
 * Pass `blockName` only where the block executor will not prefix it, i.e. outside a handler.
 */
export class ChildWorkflowPauseError extends UserFailure {
  constructor(blockName?: string) {
    super(blockName ? `${blockName}: ${MESSAGE}` : MESSAGE)
    this.name = 'ChildWorkflowPauseError'
  }
}

export function isChildWorkflowPauseError(error: unknown): error is ChildWorkflowPauseError {
  return error instanceof ChildWorkflowPauseError
}
