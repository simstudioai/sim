import type { Logger } from '@sim/logger'
import { NextResponse } from 'next/server'
import {
  asOrchestrationError,
  messageForOrchestrationError,
  statusForOrchestrationError,
} from '@/lib/core/orchestration/types'
import { FILE_CACHE_CONTROL } from '@/lib/uploads/server/delivery'

/** What a visitor reads for each machine code the shared deployment gate refuses with. */
const AUTH_CODE_COPY = new Map([
  ['auth_required_password', 'Enter the password to view this file.'],
  ['auth_required_email', 'Verify your email to view this file.'],
  ['auth_required_verified_email', 'Verify your email to view this file.'],
  ['otp_required', 'Enter the verification code sent to your email.'],
  ['auth_required_sso', 'Sign in with SSO to view this file.'],
])

/**
 * The public cookie endpoints' refusal, with its retry header. `error` is always copy a visitor can
 * read; a refusal the gate names by code (`auth_required_password`) carries it in `code`.
 */
export function publicFileAuthDenied(result: {
  error?: string
  status?: number
  retryAfterMs?: number
}) {
  const code = result.error ?? 'auth_required_password'
  const copy = AUTH_CODE_COPY.get(code)
  const response = NextResponse.json(copy ? { error: copy, code } : { error: code }, {
    status: result.status ?? 401,
    headers: { 'Cache-Control': FILE_CACHE_CONTROL.noStore, 'X-Content-Type-Options': 'nosniff' },
  })
  if (result.status === 429 && result.retryAfterMs !== undefined)
    response.headers.set('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)))
  return response
}

function classifyPublicFileError(error: unknown, fallback: string) {
  const classified = asOrchestrationError(error)
  return {
    code: classified?.code,
    status: statusForOrchestrationError(classified?.code),
    message:
      classified?.code === 'not_found'
        ? 'Not found'
        : messageForOrchestrationError(
            { errorCode: classified?.code, error: classified?.message },
            fallback
          ),
  }
}

/** A classified client failure, such as a missing share or the wrong auth mode, is only a warning. */
export function logPublicFileError(logger: Logger, message: string, error: unknown) {
  if (classifyPublicFileError(error, '').status < 500) logger.warn(message, error)
  else logger.error(message, error)
}

/** Conceal unavailable targets and driver failures while preserving classified domain failures. */
export function publicFileErrorResponse(error: unknown, fallback: string) {
  const result = classifyPublicFileError(error, fallback)
  return NextResponse.json(
    { error: result.message },
    {
      status: result.status,
      headers: { 'Cache-Control': FILE_CACHE_CONTROL.noStore, 'X-Content-Type-Options': 'nosniff' },
    }
  )
}

/** Binary URLs retain the legacy file-error envelope; pending artifacts use their existing challenge. */
export function publicFileBinaryErrorResponse(error: unknown, fallback: string) {
  const result = classifyPublicFileError(error, fallback)
  if (result.code === 'conflict')
    return NextResponse.json(
      { error: result.message },
      {
        status: result.status,
        headers: {
          'Cache-Control': FILE_CACHE_CONTROL.noStore,
          'X-Content-Type-Options': 'nosniff',
        },
      }
    )
  const name =
    result.code === 'not_found'
      ? 'FileNotFoundError'
      : result.code === 'payload_too_large'
        ? 'PayloadSizeLimitError'
        : 'Error'
  return NextResponse.json(
    { error: name, message: result.message },
    {
      status: result.status,
      headers: { 'Cache-Control': FILE_CACHE_CONTROL.noStore, 'X-Content-Type-Options': 'nosniff' },
    }
  )
}
