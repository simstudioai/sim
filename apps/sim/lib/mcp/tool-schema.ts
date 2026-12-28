import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv'
import Ajv2020 from 'ajv/dist/2020'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { McpToolSchema } from '@/lib/mcp/types'

/** Requires a synchronous, locally verifiable MCP input schema before exposure or execution. */
export function compileMcpToolSchema(schema: McpToolSchema): ValidateFunction {
  if (!schema || schema.type !== 'object') {
    throw new OrchestrationError('validation', 'MCP operation has no valid object input schema')
  }
  const Validator = schema.$schema === 'http://json-schema.org/draft-07/schema#' ? Ajv : Ajv2020
  try {
    const validate = new Validator({
      strict: false,
      validateFormats: false,
    }).compile(schema)
    if ('$async' in validate && validate.$async)
      throw new Error('Asynchronous schemas are not supported')
    return validate
  } catch {
    throw new OrchestrationError('validation', 'MCP operation schema could not be validated')
  }
}

/** Names the failing argument so the caller can correct it; the schema and arguments are not secret. */
export function describeMcpArgumentError(error: ErrorObject): string {
  const extra =
    error.keyword === 'additionalProperties' && typeof error.params.additionalProperty === 'string'
      ? ` '${error.params.additionalProperty}'`
      : ''
  return [error.instancePath, `${error.message ?? 'is invalid'}${extra}`].filter(Boolean).join(' ')
}
