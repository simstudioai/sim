import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import { docNotReadyMessage, isDocNotReadyError } from '@/lib/uploads/utils/doc-not-ready'
import { processFilesToUserFiles } from '@/lib/uploads/utils/file'
import { RawFileInputArraySchema } from '@/lib/uploads/utils/file-schemas'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import {
  freshserviceHeaders,
  freshserviceId,
  freshserviceJsonHeaders,
  freshserviceUrl,
} from '@/tools/freshservice/utils'

const logger = createLogger('FreshserviceOperation')

/** Freshservice's limit for all the files on one ticket. */
const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024

export const freshserviceWriteInputSchema = z.object({
  domain: z.string().min(1),
  accessToken: z.string().min(1),
  ticketId: z.string().optional(),
  body: z.record(z.string(), z.unknown()),
  files: RawFileInputArraySchema.nullish(),
})

type FreshserviceWriteInput = z.output<typeof freshserviceWriteInputSchema>

interface FreshserviceOperationContext {
  userId: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
  requestId: string
  signal?: AbortSignal
}

function writePath(toolId: string, ticketId: string | undefined): string {
  switch (toolId) {
    case 'freshservice_create_ticket':
      return '/tickets'
    case 'freshservice_reply_to_ticket':
      return `/tickets/${freshserviceId(ticketId, 'ticketId')}/reply`
    case 'freshservice_add_ticket_note':
      return `/tickets/${freshserviceId(ticketId, 'ticketId')}/notes`
    default:
      throw new Error(`Unsupported Freshservice tool: ${toolId}`)
  }
}

/** Adds a body field the way Freshservice's form samples do: `name[]` for lists, `name[key]` for objects. */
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

/** The provider's reply is returned as is, so the tool reads its body and its error the usual way. */
export async function executeFreshserviceWrite(
  toolId: string,
  input: FreshserviceWriteInput,
  context: FreshserviceOperationContext
): Promise<Response> {
  const url = freshserviceUrl(input.domain, writePath(toolId, input.ticketId))
  const files = processFilesToUserFiles(input.files ?? [], context.requestId, logger)
  if (files.length !== (input.files?.length ?? 0)) {
    return Response.json({ message: 'A file could not be read' }, { status: 400 })
  }

  if (files.reduce((total, file) => total + file.size, 0) > MAX_ATTACHMENT_BYTES) {
    return Response.json({ message: 'Attachments must total 40 MB or less' }, { status: 413 })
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
    let remainingBytes = MAX_ATTACHMENT_BYTES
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

  const response = await outboundFetch(url, {
    method: 'POST',
    headers: form ? freshserviceHeaders(input) : freshserviceJsonHeaders(input),
    body: form ?? JSON.stringify(input.body),
    redirect: 'error',
    signal: context.signal,
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    label: 'Freshservice response',
    signal: context.signal,
    requestMethod: 'POST',
  })
  return new Response(text || null, {
    status: response.status,
    statusText: response.statusText,
    headers: { 'Content-Type': 'application/json' },
  })
}
