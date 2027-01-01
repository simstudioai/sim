import { isRecordLike, toArray } from '@sim/utils/object'
import { z } from 'zod'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import {
  type MailAttachmentContext,
  MailAttachmentMaterializationError,
  materializeAuthorizedMailAttachments,
} from '@/lib/internal/mail/attachment-materialization'
import { RawFileInputArraySchema } from '@/lib/uploads/utils/file-schemas'
import { brevoJsonHeaders, brevoUrl } from '@/tools/brevo/utils'

/**
 * Brevo caps a transactional email at 20 MB, content and attachments included
 * (https://help.brevo.com/hc/en-us/articles/4402811730962). Base64 adds a third, so the files
 * themselves stay under 14 MB.
 */
const MAX_ATTACHMENT_BYTES = 14 * 1024 * 1024

/** Brevo's 20 MB message cap, read as decimal megabytes to stay on the safe side. */
const MAX_MESSAGE_BYTES = 20 * 1000 * 1000

export const brevoSendEmailInputSchema = z.object({
  accessToken: z.string().min(1),
  body: z.record(z.string(), z.unknown()),
  files: RawFileInputArraySchema.nullish(),
})

type BrevoSendEmailInput = z.output<typeof brevoSendEmailInputSchema>

function tooLarge(): Response {
  return Response.json(
    { message: 'Attachments must total 14 MB or less, and the whole email 20 MB or less' },
    { status: 413 }
  )
}

/** Bytes of the base64 `content` attachments given inline, as Brevo will decode them. */
function inlineAttachmentBytes(attachment: unknown[]): number {
  return attachment.reduce<number>((total, entry) => {
    const content = isRecordLike(entry) ? entry.content : undefined
    return typeof content === 'string' ? total + Buffer.byteLength(content, 'base64') : total
  }, 0)
}

/**
 * Sends a transactional email, adding the picked files to its `attachment` list as base64
 * content. Brevo's reply is returned as is, so the tool reads its body and its error the usual way.
 * https://developers.brevo.com/reference/send-transac-email
 */
export async function executeBrevoSendEmail(
  input: BrevoSendEmailInput,
  context: MailAttachmentContext
): Promise<Response> {
  const body = { ...input.body }
  const attachment = [...toArray(body.attachment)]
  const inlineBytes = inlineAttachmentBytes(attachment)
  let payload = JSON.stringify(body)
  const messageBytes = Buffer.byteLength(payload)
  if (inlineBytes > MAX_ATTACHMENT_BYTES || messageBytes > MAX_MESSAGE_BYTES) return tooLarge()

  if (input.files?.length) {
    let files: Awaited<ReturnType<typeof materializeAuthorizedMailAttachments>>
    try {
      files = await materializeAuthorizedMailAttachments(input.files, context, {
        label: 'Attachments',
        // Base64 turns every 3 bytes of a file into 4 bytes of the message.
        maxTotalBytes: Math.min(
          MAX_ATTACHMENT_BYTES - inlineBytes,
          Math.floor(((MAX_MESSAGE_BYTES - messageBytes) * 3) / 4)
        ),
        preflightDeclaredSize: true,
      })
    } catch (error) {
      context.signal?.throwIfAborted()
      if (!(error instanceof MailAttachmentMaterializationError)) throw error
      if (error.kind === 'size') return tooLarge()
      return Response.json({ message: error.message }, { status: error.status })
    }
    if (files.length !== input.files.length) {
      return Response.json({ message: 'A file could not be read' }, { status: 400 })
    }
    for (const file of files) {
      attachment.push({ name: file.name, content: file.buffer.toString('base64') })
    }
    body.attachment = attachment
    // The file budget leaves out each attachment's JSON wrapping, so the final body is rechecked.
    payload = JSON.stringify(body)
    if (Buffer.byteLength(payload) > MAX_MESSAGE_BYTES) return tooLarge()
  }

  const response = await outboundFetch(brevoUrl('/smtp/email'), {
    method: 'POST',
    headers: brevoJsonHeaders(input),
    body: payload,
    redirect: 'error',
    signal: context.signal,
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    label: 'Brevo response',
    signal: context.signal,
    requestMethod: 'POST',
  })
  return new Response(text || null, {
    status: response.status,
    statusText: response.statusText,
    headers: { 'Content-Type': 'application/json' },
  })
}
