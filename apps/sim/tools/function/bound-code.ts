import { isRecordLike, omit } from '@sim/utils/object'

/**
 * The params that carry a Function tool's code once its references are bound: `code` reads each
 * value from `contextVariables`, and `sourceCode` is the copy people see.
 */
export interface BoundFunctionCode {
  code: string
  sourceCode: string
  contextVariables: Record<string, unknown>
}

/** Shows a Function tool's code as {@link BoundFunctionCode.sourceCode}, without its bindings. */
export function projectBoundFunctionParams(
  params: Record<string, unknown>
): Record<string, unknown> {
  if (typeof params.sourceCode !== 'string' || !isRecordLike(params.contextVariables)) return params
  return { ...omit(params, ['contextVariables', 'sourceCode']), code: params.sourceCode }
}
