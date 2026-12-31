import { createLogger } from '@sim/logger'

const logger = createLogger('ToolCallParams')

/**
 * Thrown when a tool call must not run because its arguments could not be mapped onto the tool's
 * inputs: by a block's `tools.config.params` mapper, or by {@link mapToolCallParams} when the
 * mapper throws anything else.
 *
 * Running on the unmapped arguments instead would be unsafe. A value the person pinned under a
 * block-only field (`branchName`, a filter builder) only reaches the tool's own param through the
 * mapper, so without it the model's argument for that param would run in its place. The call is
 * reported as failed instead, and its message reaches the model, so it must never quote an
 * argument value.
 *
 * Deliberately a leaf module: blocks import it, and `@/blocks/utils` already imports
 * `@/providers/utils`.
 */
export class ToolCallParamsError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ToolCallParamsError'
  }
}

/**
 * What the model is told when a mapper rejects a tool call's arguments. A mapper's own message can
 * quote the value it rejected, or a fragment of it, and by then a model-written `{{SECRET}}`
 * placeholder has been resolved to plaintext, so only a mapper that throws
 * {@link ToolCallParamsError} itself chooses the message.
 */
export const TOOL_CALL_PARAMS_REJECTED_MESSAGE =
  'The tool was not run: its arguments could not be mapped to the tool inputs. Check the argument values and try again.'

/**
 * Runs a tool's params transform on one call's merged params, for every agent path
 * (`prepareToolExecution`, Pi's local tools). Any failure fails the call; see
 * {@link ToolCallParamsError} for why it never falls back to the unmapped params.
 */
export function mapToolCallParams(
  tool: {
    id?: string
    paramsTransform?: (params: Record<string, unknown>) => Record<string, unknown>
  },
  params: Record<string, unknown>
): Record<string, unknown> {
  if (!tool.paramsTransform) return params
  try {
    return tool.paramsTransform(params)
  } catch (error) {
    logger.warn('Tool call params could not be mapped', { toolId: tool.id, error })
    if (error instanceof ToolCallParamsError) throw error
    throw new ToolCallParamsError(TOOL_CALL_PARAMS_REJECTED_MESSAGE, { cause: error })
  }
}
