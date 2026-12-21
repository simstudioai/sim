import type { NextRequest } from 'next/server'
import type { AdminWorkspaceImportSource } from '@/lib/admin/workspaces/import'
import { adminV1WorkspaceImportBodySchema } from '@/lib/api/contracts/v1/admin'
import { bodyTooLargeMessage, parseJsonBody } from '@/lib/api/server/validation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { PROXY_CLIENT_MAX_BODY_BYTES } from '@/lib/core/utils/proxied-body'
import {
  assertContentLengthWithinLimit,
  isMultipartFieldValidationError,
  isPayloadSizeLimitError,
  readFormDataWithLimit,
  readStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'

/**
 * The proxy cuts every body to its limit before this route reads it, so all three import formats
 * share that ceiling and refuse a larger body with a 413 instead of parsing a truncated one.
 */
const ADMIN_IMPORT_BODY_LIMIT = {
  maxBytes: PROXY_CLIENT_MAX_BODY_BYTES,
  label: 'Admin workspace import body',
}

const INVALID_JSON_BODY = 'Invalid JSON body. Expected { workflows: [...] }'

/** An import body over the byte cap; answered as the JSON parser's own bare `{ error }` 413. */
export class AdminImportBodyTooLargeError extends Error {
  constructor() {
    super(bodyTooLargeMessage(ADMIN_IMPORT_BODY_LIMIT.maxBytes))
    this.name = 'AdminImportBodyTooLargeError'
  }
}

function refuseUnreadableBody(error: unknown): never {
  if (isPayloadSizeLimitError(error)) throw new AdminImportBodyTooLargeError()
  if (isMultipartFieldValidationError(error)) {
    throw new OrchestrationError('validation', error.message)
  }
  throw error
}

async function readZipUpload(request: NextRequest): Promise<Blob> {
  let form: FormData
  try {
    form = await readFormDataWithLimit(request, ADMIN_IMPORT_BODY_LIMIT)
  } catch (error) {
    return refuseUnreadableBody(error)
  }
  const file = form.get('file')
  if (!(file instanceof File)) {
    throw new OrchestrationError(
      'validation',
      'No file provided in form data. Use field name "file".'
    )
  }
  return file
}

async function readZipBody(request: NextRequest): Promise<Blob> {
  try {
    assertContentLengthWithinLimit(
      request.headers,
      ADMIN_IMPORT_BODY_LIMIT.maxBytes,
      ADMIN_IMPORT_BODY_LIMIT.label
    )
    const body = await readStreamToBufferWithLimit(request.body, ADMIN_IMPORT_BODY_LIMIT)
    return new Blob([new Uint8Array(body)])
  } catch (error) {
    return refuseUnreadableBody(error)
  }
}

/**
 * Reads the workspace import body by its Content-Type: a JSON `{ workflows }` document, a raw
 * ZIP, or a multipart form whose `file` field is the ZIP.
 */
export async function readAdminWorkspaceImportSource(
  request: NextRequest
): Promise<AdminWorkspaceImportSource> {
  const contentType = request.headers.get('content-type') || ''

  if (contentType.includes('application/json')) {
    const rawBody = await parseJsonBody(request, 'response', ADMIN_IMPORT_BODY_LIMIT.maxBytes)
    if (!rawBody.success) {
      if (rawBody.reason === 'too_large') throw new AdminImportBodyTooLargeError()
      throw new OrchestrationError('validation', INVALID_JSON_BODY)
    }
    const validation = adminV1WorkspaceImportBodySchema.safeParse(rawBody.data)
    if (!validation.success) throw new OrchestrationError('validation', INVALID_JSON_BODY)
    return {
      kind: 'workflows',
      workflows: validation.data.workflows.map((entry) => ({
        content: typeof entry.content === 'string' ? entry.content : JSON.stringify(entry.content),
        name: entry.name || 'Imported Workflow',
        folderPath: entry.folderPath || [],
      })),
    }
  }

  if (contentType.includes('multipart/form-data')) {
    return { kind: 'zip', archive: await readZipUpload(request) }
  }

  if (contentType.includes('application/zip')) {
    return { kind: 'zip', archive: await readZipBody(request) }
  }

  throw new OrchestrationError(
    'validation',
    'Unsupported Content-Type. Use application/json or application/zip.'
  )
}
