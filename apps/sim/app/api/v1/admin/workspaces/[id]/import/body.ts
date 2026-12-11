import type { NextRequest } from 'next/server'
import type { AdminWorkspaceImportSource } from '@/lib/admin/workspaces/import'
import { adminV1WorkspaceImportBodySchema } from '@/lib/api/contracts/v1/admin'
import { parseJsonBody } from '@/lib/api/server/validation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * Body cap for Admin bulk workflow imports, which can carry many serialized workflows and
 * legitimately exceed the default contract-route limit.
 */
const ADMIN_IMPORT_MAX_BODY_BYTES = 100 * 1024 * 1024

const INVALID_JSON_BODY = 'Invalid JSON body. Expected { workflows: [...] }'

/** An import body over the byte cap; answered as the JSON parser's own bare `{ error }` 413. */
export class AdminImportBodyTooLargeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AdminImportBodyTooLargeError'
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
    const rawBody = await parseJsonBody(request, 'response', ADMIN_IMPORT_MAX_BODY_BYTES)
    if (!rawBody.success) {
      if (rawBody.reason === 'too_large') {
        const body: { error: string } = await rawBody.response.json()
        throw new AdminImportBodyTooLargeError(body.error)
      }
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
    const file = (await request.formData()).get('file')
    if (!(file instanceof File)) {
      throw new OrchestrationError(
        'validation',
        'No file provided in form data. Use field name "file".'
      )
    }
    return { kind: 'zip', archive: await file.arrayBuffer() }
  }

  if (contentType.includes('application/zip')) {
    return { kind: 'zip', archive: await request.arrayBuffer() }
  }

  throw new OrchestrationError(
    'validation',
    'Unsupported Content-Type. Use application/json or application/zip.'
  )
}
