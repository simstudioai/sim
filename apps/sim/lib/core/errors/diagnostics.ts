import { describeError, findCause } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { sanitizeForLogging } from '@/lib/core/security/redaction'

const MAX_DIAGNOSTIC_FIELD_LENGTH = 100

export interface SafeErrorDiagnostics {
  name: string
  code: string | undefined
  errno: string | undefined
  syscall: string | undefined
  status: string | undefined
}

const isNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value)

/**
 * The first finite number at `key` along the error's cause chain, outermost first, as text. Numeric
 * codes (a JSON-RPC error code, an HTTP status) carry no content, and `describeError` keeps only
 * string ones, from the deepest cause.
 */
function numericField(error: unknown, key: 'code' | 'status' | 'statusCode'): string | undefined {
  const link = findCause(
    error,
    (value): value is Record<string, unknown> => isRecordLike(value) && isNumber(value[key])
  )
  return link ? String(link[key]) : undefined
}

/** Returns bounded structural error fields without messages, causes, or session identifiers. */
export function getSafeErrorDiagnostics(error: unknown): SafeErrorDiagnostics {
  const described = describeError(error)
  const sanitizeOptional = (value: string | undefined) =>
    value === undefined ? undefined : sanitizeForLogging(value, MAX_DIAGNOSTIC_FIELD_LENGTH)

  return {
    name: sanitizeForLogging(described.name, MAX_DIAGNOSTIC_FIELD_LENGTH),
    code: sanitizeOptional(described.code) ?? numericField(error, 'code'),
    errno: sanitizeOptional(described.errno),
    syscall: sanitizeOptional(described.syscall),
    status: numericField(error, 'status') ?? numericField(error, 'statusCode'),
  }
}
