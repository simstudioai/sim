import { createLogger, type Logger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { isPayloadSizeLimitError, readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'
import { docNotReadyMessage, isDocNotReadyError } from '@/lib/uploads/utils/doc-not-ready'
import { processFilesToUserFiles } from '@/lib/uploads/utils/file'
import { RawFileInputArraySchema } from '@/lib/uploads/utils/file-schemas'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import { withJsonContentType } from '@/tools/shared/freshworks'

/** A Freshdesk or Freshservice write that can carry files: a ticket, a reply or a note. */
const freshworksWriteInputSchema = z.object({
  domain: z.string().min(1),
  accessToken: z.string().min(1),
  ticketId: z.string().optional(),
  body: z.record(z.string(), z.unknown()),
  files: RawFileInputArraySchema.nullish(),
})

export type FreshworksWriteInput = z.output<typeof freshworksWriteInputSchema>

export interface FreshworksWriteContext {
  userId: string
  workspaceId: string | undefined
  fileReader: FileReader
  requestId: string
  signal?: AbortSignal
}

/** Where one product sends the write, and how it names itself in limits and logs. */
interface FreshworksWriteTarget {
  url: string
  /** Auth headers alone: a multipart body's boundary is set by the runtime, a JSON one here. */
  headers: Record<string, string>
  /**
   * The product's limit for all the files on one ticket. Only this request's files are counted
   * here; the product refuses a reply or note that would take the ticket past it.
   */
  maxAttachmentBytes: number
  label: string
  logger: Logger
}

/** Adds a body field the way the Freshworks form samples do: `name[]` for lists, `name[key]` for objects. */
function appendField(form: FormData, name: string, value: unknown): void {
  if (value === undefined || value === null) return
  if (Array.isArray(value)) {
    for (const entry of value) appendField(form, `${name}[]`, entry)
  } else if (isRecordLike(value)) {
    for (const [key, entry] of Object.entries(value)) appendField(form, `${name}[${key}]`, entry)
  } else {
    form.append(name, String(value))
  }
}

/**
 * Posts the body as JSON, or as multipart with the files attached when there are any. The
 * provider's reply is returned as is, so the tool reads its body and its error the usual way.
 */
export async function sendFreshworksWrite(
  target: FreshworksWriteTarget,
  input: Pick<FreshworksWriteInput, 'body' | 'files'>,
  context: FreshworksWriteContext
): Promise<Response> {
  const { logger, maxAttachmentBytes } = target
  const files = processFilesToUserFiles(input.files ?? [], context.requestId, logger)
  if (files.length !== (input.files?.length ?? 0)) {
    return Response.json({ message: 'A file could not be read' }, { status: 400 })
  }

  if (files.reduce((total, file) => total + file.size, 0) > maxAttachmentBytes) {
    return Response.json(
      { message: `Attachments must total ${maxAttachmentBytes / (1024 * 1024)} MB or less` },
      { status: 413 }
    )
  }

  let form: FormData | undefined
  if (files.length > 0) {
    const denials = await Promise.all(
      files.map((file) => assertToolFileAccess(file.key, context, context.requestId, logger))
    )
    if (denials.some((denied) => denied !== null)) {
      return Response.json({ message: 'File not found' }, { status: 404 })
    }
    form = new FormData()
    for (const [name, value] of Object.entries(input.body)) appendField(form, name, value)
    // Downloads stay sequential: each one may use only the bytes the earlier ones left.
    let remainingBytes = maxAttachmentBytes
    for (const file of files) {
      context.signal?.throwIfAborted()
      let downloaded: Awaited<ReturnType<typeof downloadServableFileFromStorage>>
      try {
        downloaded = await downloadServableFileFromStorage(file, context.requestId, logger, {
          reader: context.fileReader,
          maxBytes: remainingBytes,
          signal: context.signal,
        })
      } catch (error) {
        if (isDocNotReadyError(error)) {
          return Response.json({ message: docNotReadyMessage() }, { status: 409 })
        }
        throw error
      }
      remainingBytes -= downloaded.buffer.length
      form.append(
        'attachments[]',
        new Blob([new Uint8Array(downloaded.buffer)], {
          type: downloaded.contentType || file.type || 'application/octet-stream',
        }),
        file.name
      )
    }
  }

  const response = await outboundFetch(target.url, {
    method: 'POST',
    headers: form ? target.headers : withJsonContentType(target.headers),
    body: form ?? JSON.stringify(input.body),
    redirect: 'error',
    signal: context.signal,
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    label: `${target.label} response`,
    signal: context.signal,
    requestMethod: 'POST',
  })
  return new Response(text || null, {
    status: response.status,
    statusText: response.statusText,
    headers: { 'Content-Type': 'application/json' },
  })
}

/**
 * The internal tool handler of a Freshworks product's writes that can carry files, which are read
 * here rather than in the request.
 */
export function createFreshworksToolHandler({
  label,
  execute,
}: {
  label: string
  execute: (
    toolId: string,
    input: FreshworksWriteInput,
    context: FreshworksWriteContext
  ) => Promise<Response>
}): InternalToolOperationHandler {
  const logger = createLogger(`${label}ToolExecution`)
  return async (request) => {
    request.signal?.throwIfAborted()
    if (!request.context.userId) {
      return Response.json({ message: 'Unauthorized' }, { status: 401 })
    }
    const input = freshworksWriteInputSchema.safeParse(request.input)
    if (!input.success) {
      return Response.json({ message: 'Invalid request data' }, { status: 400 })
    }
    try {
      return await execute(request.toolId, input.data, {
        userId: request.context.userId,
        workspaceId: request.context.workspaceId,
        fileReader: createToolFileReader(request.context),
        requestId: request.requestId,
        signal: request.signal,
      })
    } catch (error) {
      request.signal?.throwIfAborted()
      const message = getErrorMessage(error, `${label} request failed`)
      logger.error('Freshworks attachment operation failed', {
        label,
        error: message,
        requestId: request.requestId,
        toolId: request.toolId,
      })
      return Response.json({ message }, { status: isPayloadSizeLimitError(error) ? 413 : 500 })
    }
  }
}
