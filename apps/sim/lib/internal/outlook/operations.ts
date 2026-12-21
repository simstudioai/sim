import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type {
  OutlookCopyBody,
  OutlookDeleteBody,
  OutlookDraftBody,
  OutlookMarkReadBody,
  OutlookMarkUnreadBody,
  OutlookMoveBody,
  OutlookSendBody,
} from '@/lib/api/contracts/tools/microsoft'
import { assertKnownSizeWithinLimit, isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  GraphUploadSessionError,
  OUTLOOK_UPLOAD_FRAGMENT_BYTES,
  uploadToGraphSession,
} from '@/lib/internal/microsoft-graph/upload-session'
import { OutlookClient, type OutlookJsonObject } from '@/lib/internal/outlook/client'
import { OutlookOperationError } from '@/lib/internal/outlook/errors'
import type { OutlookGetAttachmentInput } from '@/lib/internal/outlook/get-attachment-input'
import { createInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { docNotReadyMessage, isDocNotReadyError } from '@/lib/uploads/utils/doc-not-ready'
import { processFilesToUserFiles } from '@/lib/uploads/utils/file'
import { downloadServableFilesWithinBudget } from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import type { CleanedOutlookAttachmentMetadata } from '@/tools/outlook/types'

const logger = createLogger('OutlookOperations')
/** Largest total attachment size sent inline with the message in one request. */
const OUTLOOK_INLINE_SEND_MAX_BYTES = 3 * 1024 * 1024
const OUTLOOK_INLINE_DRAFT_MAX_BYTES = 4 * 1024 * 1024
/**
 * Graph adds attachments under 3 MB with one POST and larger ones (3–150 MB) through an upload
 * session.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/message-post-attachments
 * @see https://learn.microsoft.com/en-us/graph/api/attachment-createuploadsession
 */
const OUTLOOK_SIMPLE_ATTACHMENT_MAX_BYTES = 3 * 1024 * 1024
const OUTLOOK_ATTACHMENT_METADATA_FIELDS = 'id,name,contentType,size,isInline,lastModifiedDateTime'

interface OutlookMailOperationContext {
  requestId: string
  signal?: AbortSignal
  userId?: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
}

interface OutlookRecipient {
  emailAddress: { address: string }
}

interface OutlookFileAttachment {
  '@odata.type': '#microsoft.graph.fileAttachment'
  name: string
  contentType: string
  contentBytes: string
}

interface OutlookAttachmentFile {
  name: string
  contentType: string
  buffer: Buffer
}

interface OutlookMessagePayload {
  subject: string
  body: { contentType: 'text' | 'html'; content: string }
  toRecipients: OutlookRecipient[]
  ccRecipients?: OutlookRecipient[]
  bccRecipients?: OutlookRecipient[]
  replyTo?: OutlookRecipient[]
  importance?: 'low' | 'normal' | 'high'
  attachments?: OutlookFileAttachment[]
}

function optionalString(data: OutlookJsonObject, key: string): string | undefined {
  return typeof data[key] === 'string' ? data[key] : undefined
}

function optionalBoolean(data: OutlookJsonObject, key: string): boolean | undefined {
  return typeof data[key] === 'boolean' ? data[key] : undefined
}

function recipients(value: string): OutlookRecipient[] {
  return value.split(',').map((email) => ({ emailAddress: { address: email.trim() } }))
}

function requireUser(context: OutlookMailOperationContext): string {
  context.signal?.throwIfAborted()
  if (!context.userId) throw new OutlookOperationError('Authentication required', 401)
  return context.userId
}

function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2)
}

function attachmentBudgetError(observedBytes: number): OutlookOperationError {
  return new OutlookOperationError(
    `Total attachment size (${formatMegabytes(observedBytes)}MB) exceeds the ${formatMegabytes(MAX_BUFFERED_TRANSFER_BYTES)}MB limit for Outlook attachments`,
    400
  )
}

/** Exchange rejects a message over the mailbox's size limit with `ErrorMessageSizeExceeded`. */
function isMessageSizeError(error: unknown): boolean {
  if (!(error instanceof OutlookOperationError) && !(error instanceof GraphUploadSessionError)) {
    return false
  }
  return error.status === 413 || /ErrorMessageSizeExceeded|exceeds the maximum/i.test(error.message)
}

function toOutlookError(error: unknown, fallback: string): unknown {
  if (isMessageSizeError(error)) {
    return new OutlookOperationError(
      "The email exceeds your mailbox's maximum message size (35 MB by default in Exchange). Send fewer or smaller attachments.",
      413
    )
  }
  if (error instanceof GraphUploadSessionError) {
    return new OutlookOperationError(`${fallback}: ${error.message}`, error.status)
  }
  return error
}

async function resolveAttachments(
  rawAttachments: OutlookSendBody['attachments'] | OutlookDraftBody['attachments'],
  context: OutlookMailOperationContext
): Promise<OutlookAttachmentFile[]> {
  if (!rawAttachments?.length) return []
  const userId = requireUser(context)
  const attachments = processFilesToUserFiles(rawAttachments, context.requestId, logger)
  if (attachments.length === 0) return []
  const declaredSize = attachments.reduce((total, file) => total + file.size, 0)
  if (declaredSize > MAX_BUFFERED_TRANSFER_BYTES) throw attachmentBudgetError(declaredSize)

  for (const file of attachments) {
    context.signal?.throwIfAborted()
    const denied = await assertToolFileAccess(
      file.key,
      { userId, workspaceId: context.workspaceId },
      context.requestId,
      logger
    )
    context.signal?.throwIfAborted()
    if (denied) throw new OutlookOperationError('File not found', denied.status)
  }

  let resolved: Awaited<ReturnType<typeof downloadServableFilesWithinBudget>>
  try {
    resolved = await downloadServableFilesWithinBudget(attachments, context.requestId, logger, {
      reader: context.fileReader,
      totalMaxBytes: MAX_BUFFERED_TRANSFER_BYTES,
      label: 'Total attachment size',
      signal: context.signal,
    })
  } catch (error) {
    context.signal?.throwIfAborted()
    if (isDocNotReadyError(error)) {
      throw new OutlookOperationError(docNotReadyMessage(), 409)
    }
    if (isPayloadSizeLimitError(error)) {
      throw attachmentBudgetError(error.observedBytes ?? declaredSize)
    }
    throw new OutlookOperationError(
      `Failed to download attachment: ${getErrorMessage(error, 'Unknown error')}`,
      500
    )
  }
  context.signal?.throwIfAborted()

  return attachments.map((file, index) => {
    const resolvedFile = resolved[index]
    if (!resolvedFile) {
      throw new OutlookOperationError('Failed to download attachment: Missing file data', 500)
    }
    return {
      name: file.name,
      contentType: resolvedFile.contentType || file.type || 'application/octet-stream',
      buffer: resolvedFile.buffer,
    }
  })
}

function toInlineAttachment(file: OutlookAttachmentFile): OutlookFileAttachment {
  return {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: file.name,
    contentType: file.contentType,
    contentBytes: file.buffer.toString('base64'),
  }
}

function buildMessage(input: OutlookSendBody | OutlookDraftBody): OutlookMessagePayload {
  const message: OutlookMessagePayload = {
    subject: input.subject,
    body: { contentType: input.contentType || 'text', content: input.body },
    toRecipients: recipients(input.to),
  }
  if (input.cc) message.ccRecipients = recipients(input.cc)
  if (input.bcc) message.bccRecipients = recipients(input.bcc)
  if (input.replyTo) message.replyTo = recipients(input.replyTo)
  if (input.importance) message.importance = input.importance
  return message
}

function totalBytes(files: OutlookAttachmentFile[]): number {
  return files.reduce((total, file) => total + file.buffer.length, 0)
}

/**
 * Adds one file to an existing message: a single POST under 3 MB, otherwise an upload session
 * whose bytes go to the preauthenticated URL Graph returns.
 */
async function attachFile(
  client: OutlookClient,
  messageId: string,
  file: OutlookAttachmentFile,
  signal?: AbortSignal
): Promise<void> {
  const attachmentsPath = `/me/messages/${encodeURIComponent(messageId)}/attachments`
  if (file.buffer.length < OUTLOOK_SIMPLE_ATTACHMENT_MAX_BYTES) {
    await client.json(
      attachmentsPath,
      { method: 'POST', body: JSON.stringify(toInlineAttachment(file)) },
      `Failed to attach "${file.name}"`,
      signal
    )
    return
  }
  const session = await client.json(
    `${attachmentsPath}/createUploadSession`,
    {
      method: 'POST',
      body: JSON.stringify({
        AttachmentItem: {
          attachmentType: 'file',
          name: file.name,
          size: file.buffer.length,
          contentType: file.contentType,
        },
      }),
    },
    `Failed to start uploading "${file.name}"`,
    signal
  )
  const uploadUrl = optionalString(session, 'uploadUrl')
  if (!uploadUrl) {
    throw new OutlookOperationError(`Failed to start uploading "${file.name}": no upload URL`, 502)
  }
  await uploadToGraphSession({
    uploadUrl,
    content: [file.buffer],
    totalBytes: file.buffer.length,
    fragmentBytes: OUTLOOK_UPLOAD_FRAGMENT_BYTES,
    signal,
  })
}

/**
 * Creates the message as a draft (a reply draft when `replyToMessageId` is set) and attaches each
 * file to it. Used when attachments are too large to send inline. A failure removes the draft so
 * no half-attached message is left behind.
 */
async function createDraftWithAttachments(
  client: OutlookClient,
  message: OutlookMessagePayload,
  files: OutlookAttachmentFile[],
  signal: AbortSignal | undefined,
  replyToMessageId?: string | null
): Promise<{ draft: OutlookJsonObject; draftId: string }> {
  const draft = replyToMessageId
    ? await client.json(
        `/me/messages/${encodeURIComponent(replyToMessageId)}/createReply`,
        { method: 'POST', body: JSON.stringify({ message }) },
        'Failed to create reply',
        signal
      )
    : await client.json(
        '/me/messages',
        { method: 'POST', body: JSON.stringify(message) },
        'Failed to create draft',
        signal
      )
  const draftId = optionalString(draft, 'id')
  if (!draftId) throw new OutlookOperationError('Failed to create draft: missing message ID', 502)
  try {
    for (const file of files) {
      signal?.throwIfAborted()
      await attachFile(client, draftId, file, signal)
    }
  } catch (error) {
    await discardDraft(client, draftId)
    throw toOutlookError(error, 'Failed to upload attachment')
  }
  return { draft, draftId }
}

async function discardDraft(client: OutlookClient, draftId: string): Promise<void> {
  try {
    await client.empty(
      `/me/messages/${encodeURIComponent(draftId)}`,
      { method: 'DELETE' },
      'Failed to delete draft'
    )
  } catch (error) {
    logger.warn('Failed to delete incomplete Outlook draft', {
      draftId,
      error: getErrorMessage(error),
    })
  }
}

export async function executeOutlookGetAttachment(
  input: OutlookGetAttachmentInput,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  const client = new OutlookClient(input.accessToken)
  const path = `/me/messages/${encodeURIComponent(input.messageId.trim())}/attachments/${encodeURIComponent(input.attachmentId.trim())}`
  try {
    const data = await client.json(
      `${path}?$select=${OUTLOOK_ATTACHMENT_METADATA_FIELDS}`,
      { method: 'GET' },
      'Failed to retrieve attachment',
      signal
    )
    signal?.throwIfAborted()
    const results: CleanedOutlookAttachmentMetadata = {
      id: optionalString(data, 'id') ?? input.attachmentId.trim(),
      name: optionalString(data, 'name') ?? null,
      contentType: optionalString(data, 'contentType') ?? null,
      size: typeof data.size === 'number' ? data.size : null,
      isInline: optionalBoolean(data, 'isInline') ?? null,
      attachmentType: optionalString(data, '@odata.type') ?? null,
      lastModifiedDateTime: optionalString(data, 'lastModifiedDateTime') ?? null,
    }
    const output = {
      message: `Successfully retrieved attachment "${results.name ?? ''}".`,
      results,
    }
    if (results.attachmentType !== '#microsoft.graph.fileAttachment') {
      return { success: true, output: { ...output, attachments: [] } }
    }
    if (results.size !== null && results.size !== undefined) {
      assertKnownSizeWithinLimit(results.size, MAX_BUFFERED_TRANSFER_BYTES, 'Outlook attachment')
    }
    const { buffer, contentType } = await client.buffer(
      `${path}/$value`,
      MAX_BUFFERED_TRANSFER_BYTES,
      'Failed to download attachment',
      signal
    )
    signal?.throwIfAborted()
    return createInternalToolFileResult(
      {
        buffer,
        name: results.name || 'attachment',
        mimeType: results.contentType || contentType || 'application/octet-stream',
      },
      (file) => ({ success: true, output: { ...output, attachments: [file] } })
    )
  } catch (error) {
    signal?.throwIfAborted()
    if (isPayloadSizeLimitError(error)) throw new OutlookOperationError(error.message, 413)
    throw error
  }
}

export async function executeOutlookCopy(input: OutlookCopyBody, signal?: AbortSignal) {
  const client = new OutlookClient(input.accessToken)
  const data = await client.json(
    `/me/messages/${encodeURIComponent(input.messageId)}/copy`,
    { method: 'POST', body: JSON.stringify({ destinationId: input.destinationId }) },
    'Failed to copy email',
    signal
  )
  return {
    success: true as const,
    output: {
      message: 'Email copied successfully',
      originalMessageId: input.messageId,
      copiedMessageId: optionalString(data, 'id'),
      destinationFolderId: optionalString(data, 'parentFolderId'),
    },
  }
}

export async function executeOutlookDelete(input: OutlookDeleteBody, signal?: AbortSignal) {
  const client = new OutlookClient(input.accessToken)
  await client.empty(
    `/me/messages/${encodeURIComponent(input.messageId)}`,
    { method: 'DELETE' },
    'Failed to delete email',
    signal
  )
  return {
    success: true as const,
    output: {
      message: 'Email moved to Deleted Items successfully',
      messageId: input.messageId,
      status: 'deleted',
    },
  }
}

export async function executeOutlookDraft(
  input: OutlookDraftBody,
  context: OutlookMailOperationContext
) {
  requireUser(context)
  const message = buildMessage(input)
  const files = await resolveAttachments(input.attachments, context)
  const client = new OutlookClient(input.accessToken)
  let data: OutlookJsonObject
  if (totalBytes(files) <= OUTLOOK_INLINE_DRAFT_MAX_BYTES) {
    if (files.length > 0) message.attachments = files.map(toInlineAttachment)
    data = await client.json(
      '/me/messages',
      { method: 'POST', body: JSON.stringify(message) },
      'Failed to create draft',
      context.signal
    )
  } else {
    data = (await createDraftWithAttachments(client, message, files, context.signal)).draft
  }
  return {
    success: true as const,
    output: {
      message: 'Draft created successfully',
      messageId: optionalString(data, 'id'),
      subject: optionalString(data, 'subject'),
      attachmentCount: files.length,
    },
  }
}

async function executeOutlookReadState(
  input: OutlookMarkReadBody | OutlookMarkUnreadBody,
  isRead: boolean,
  signal?: AbortSignal
) {
  const client = new OutlookClient(input.accessToken)
  const fallback = isRead ? 'Failed to mark email as read' : 'Failed to mark email as unread'
  const data = await client.json(
    `/me/messages/${encodeURIComponent(input.messageId)}`,
    { method: 'PATCH', body: JSON.stringify({ isRead }) },
    fallback,
    signal
  )
  return {
    success: true as const,
    output: {
      message: isRead ? 'Email marked as read successfully' : 'Email marked as unread successfully',
      messageId: optionalString(data, 'id'),
      isRead: optionalBoolean(data, 'isRead'),
    },
  }
}

export function executeOutlookMarkRead(input: OutlookMarkReadBody, signal?: AbortSignal) {
  return executeOutlookReadState(input, true, signal)
}

export function executeOutlookMarkUnread(input: OutlookMarkUnreadBody, signal?: AbortSignal) {
  return executeOutlookReadState(input, false, signal)
}

export async function executeOutlookMove(input: OutlookMoveBody, signal?: AbortSignal) {
  const client = new OutlookClient(input.accessToken)
  const data = await client.json(
    `/me/messages/${encodeURIComponent(input.messageId)}/move`,
    { method: 'POST', body: JSON.stringify({ destinationId: input.destinationId }) },
    'Failed to move email',
    signal
  )
  return {
    success: true as const,
    output: {
      message: 'Email moved successfully',
      messageId: optionalString(data, 'id'),
      newFolderId: optionalString(data, 'parentFolderId'),
    },
  }
}

export async function executeOutlookSend(
  input: OutlookSendBody,
  context: OutlookMailOperationContext
) {
  requireUser(context)
  const message = buildMessage(input)
  const files = await resolveAttachments(input.attachments, context)
  const client = new OutlookClient(input.accessToken)
  const replyToMessageId = input.replyToMessageId
  if (totalBytes(files) <= OUTLOOK_INLINE_SEND_MAX_BYTES) {
    if (files.length > 0) message.attachments = files.map(toInlineAttachment)
    await client.empty(
      replyToMessageId
        ? `/me/messages/${encodeURIComponent(replyToMessageId)}/reply`
        : '/me/sendMail',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(replyToMessageId ? { message } : { message, saveToSentItems: true }),
      },
      'Failed to send email',
      context.signal
    )
  } else {
    const { draftId } = await createDraftWithAttachments(
      client,
      message,
      files,
      context.signal,
      replyToMessageId
    )
    try {
      await client.empty(
        `/me/messages/${encodeURIComponent(draftId)}/send`,
        // Graph requires `Content-Length: 0` on this POST; an empty body sends exactly that.
        { method: 'POST', body: '' },
        'Failed to send email',
        context.signal
      )
    } catch (error) {
      await discardDraft(client, draftId)
      throw toOutlookError(error, 'Failed to send email')
    }
  }
  return {
    success: true as const,
    output: {
      message: 'Email sent successfully',
      status: 'sent',
      timestamp: new Date().toISOString(),
      attachmentCount: files.length,
    },
  }
}

export type { OutlookMailOperationContext }
