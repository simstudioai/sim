import { FileState, GoogleGenAI } from '@google/genai'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { recordStorageKeyUse } from '@/lib/content-use/record'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { assertUserFileContentAccess } from '@/lib/execution/payloads/materialization.server'
import { resolveExecutorFileMaterializationContext } from '@/lib/internal/file/materialization-context'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import { StorageService } from '@/lib/uploads'
import { resolveTrustedFileContext } from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { verifyFileAccess } from '@/app/api/files/authorization'
import type { ExecutionContext, UserFile } from '@/executor/types'
import {
  formatAttachmentSizes,
  getProviderAttachmentMaxBytes,
  getProviderFileStrategy,
  inferAttachmentMimeType,
  INLINE_ATTACHMENT_THRESHOLD_BYTES,
  LARGE_FILE_PATH_THRESHOLD_BYTES,
  shouldUseLargeFilePath,
} from '@/providers/attachments'
import type { Message, ProviderId, ProviderRequest } from '@/providers/types'

const logger = createLogger('ProviderFileAttachments')

const OPENAI_FILES_ENDPOINT = 'https://api.openai.com/v1/files'
const PRESIGNED_URL_EXPIRY_SECONDS = 60 * 60
/** OpenAI auto-deletes uploaded files after this window — see the "rely on provider expiry" lifecycle. */
const OPENAI_FILE_EXPIRY_SECONDS = 60 * 60
const GEMINI_POLL_INTERVAL_MS = 1000
const GEMINI_PROCESSING_TIMEOUT_MS = 5 * 60_000

function* iterateRequestFiles(messages: Message[] | undefined): Generator<UserFile> {
  for (const message of messages ?? []) {
    for (const file of message.files ?? []) {
      yield file
    }
  }
}

/**
 * The size past which base64 hydration should stop, because an upload will take over.
 *
 * This must track {@link shouldUseLargeFilePath}'s crossover exactly. Stopping earlier than the
 * strategy actually switches leaves a band with neither base64 nor a handle, which fails the
 * request outright — and `remote-url` deliberately switches later than `files-api`, so only
 * `files-api` may use the lower threshold. A deployment without cloud storage cannot reach any
 * upload path at all, so there base64 has to run all the way to the inline ceiling.
 */
export function getInlineHydrationMaxBytes(providerId: ProviderId | string): number {
  const usesUpload =
    getProviderFileStrategy(providerId) === 'files-api' && StorageService.hasCloudStorage()
  return usesUpload ? LARGE_FILE_PATH_THRESHOLD_BYTES : INLINE_ATTACHMENT_THRESHOLD_BYTES
}

/**
 * True when this deployment can actually deliver an oversized attachment through the provider's
 * large-file path. A provider strategy alone is not enough — every large-file path reads the
 * bytes back out of cloud object storage, so a deployment without it has to keep inlining.
 */
export function canUseProviderLargeFilePath(providerId: ProviderId | string): boolean {
  return getProviderFileStrategy(providerId) !== 'inline' && StorageService.hasCloudStorage()
}

/**
 * Resolves every message attachment that exceeds the inline threshold on a large-file-capable
 * provider to a short-lived signed URL on `file.remoteUrl`. `remote-url` providers send it
 * to the model directly; for `files-api` providers it marks the file for upload (the bytes
 * are read from storage at upload time). Every large-file path needs cloud storage to read the
 * bytes back, so without it the file is left for the inline base64 path instead. Evaluation
 * files always travel as bytes, so they only have their handles cleared.
 *
 * Runs for every request in {@link executeProviderRequest} (after the API key resolves), so
 * the server-only handle fields are first cleared on every file for every provider — a forged
 * handle on an untrusted request body can never survive to a builder or trigger a fetch.
 */
export async function attachLargeFileRemoteUrls(
  request: ProviderRequest,
  providerId: ProviderId | string,
  executionContext?: ExecutionContext
): Promise<void> {
  for (const file of [
    ...iterateRequestFiles(request.messages),
    ...(request.evaluation?.files ?? []),
  ]) {
    file.providerFileId = undefined
    file.providerFileUri = undefined
    file.remoteUrl = undefined
  }

  if (getProviderFileStrategy(providerId) === 'inline') return

  const requestId = request.workflowId ?? 'provider-request'
  const maxBytes = getProviderAttachmentMaxBytes(providerId)

  for (const file of iterateRequestFiles(request.messages)) {
    if (!file.key || !shouldUseLargeFilePath(file, providerId)) continue

    if (Number.isFinite(file.size) && file.size > maxBytes) {
      const { size: sizeMB, limit: maxMB } = formatAttachmentSizes(file.size, maxBytes)
      throw new Error(
        `File "${file.name}" (${sizeMB}MB) exceeds the ${maxMB}MB agent attachment limit for provider "${providerId}"`
      )
    }

    if (!StorageService.hasCloudStorage()) {
      logger.warn(
        `Sending "${file.name}" inline for "${providerId}": the large-file path needs cloud storage, which is not configured`,
        { requestId }
      )
      continue
    }

    let context: ReturnType<typeof resolveTrustedFileContext>
    if (executionContext) {
      context = resolveTrustedFileContext(file.key, file.context)
      await assertFileAccessForUpload(file, request.userId, executionContext)
    } else {
      if (!request.userId) {
        throw new Error(
          `File "${file.name}" requires an authenticated user for provider "${providerId}"`
        )
      }
      context = resolveTrustedFileContext(file.key, file.context)
      const hasAccess = await verifyFileAccess(file.key, request.userId, undefined, context)
      if (!hasAccess) {
        throw new Error(`File "${file.name}" is not accessible for provider "${providerId}"`)
      }
    }

    file.remoteUrl = await StorageService.generatePresignedDownloadUrl(
      file.key,
      context,
      PRESIGNED_URL_EXPIRY_SECONDS
    )
    recordStorageKeyUse(context, file.key)
  }
}

/**
 * Deletes one uploaded file from the provider account. Best effort: a failure is logged, and the
 * file expires on its own (OpenAI's after {@link OPENAI_FILE_EXPIRY_SECONDS}, Gemini's in 48
 * hours).
 */
export type ProviderFileRemoval = () => Promise<void>

/**
 * For `files-api` providers, uploads each large attachment (already carrying a signed
 * `remoteUrl` from {@link attachLargeFileRemoteUrls}) to the provider Files API and records
 * the returned handle on the file. Runs after the request's API key is resolved so hosted
 * and BYOK keys both work. Each file's removal is pushed onto `removals` the moment the provider
 * names it, so a caller that deletes its uploads deletes every one that landed, even when a later
 * upload, or the provider's processing of this one, fails.
 */
export async function uploadLargeFilesToProvider(
  request: ProviderRequest,
  providerId: ProviderId | string,
  executionContext: ExecutionContext | undefined,
  removals: ProviderFileRemoval[]
): Promise<void> {
  if (getProviderFileStrategy(providerId) !== 'files-api') return

  const groups = groupUploadableFiles(request.messages)
  if (groups.length === 0) return

  const maxBytes = getProviderAttachmentMaxBytes(providerId)
  const reader = executionContext ? createToolFileReader(executionContext) : () => null
  const ai =
    providerId === 'google'
      ? new GoogleGenAI({ apiKey: request.apiKey, httpOptions: { fetch: outboundFetch } })
      : null

  for (const group of groups) {
    const [representative] = group
    await assertFileAccessForUpload(representative, request.userId, executionContext)
    if (providerId === 'openai') {
      await uploadOpenAIFile(
        representative,
        request.apiKey,
        maxBytes,
        reader,
        removals,
        request.abortSignal
      )
    } else if (ai) {
      await uploadGeminiFile(representative, ai, maxBytes, reader, removals, request.abortSignal)
    }
    for (const file of group) {
      file.providerFileId = representative.providerFileId
      file.providerFileUri = representative.providerFileUri
    }
  }
}

/**
 * Verifies the caller may read this file before its bytes are uploaded to a provider. Enforced
 * for every caller of {@link uploadLargeFilesToProvider} (not just the agent path), so a forged
 * storage key in a passthrough request cannot exfiltrate another user's file.
 */
async function assertFileAccessForUpload(
  file: UserFile,
  userId: string | undefined,
  executionContext?: ExecutionContext
): Promise<void> {
  if (!file.key) {
    throw new Error(`File "${file.name}" has no storage key`)
  }
  if (executionContext) {
    await assertUserFileContentAccess(
      file,
      await resolveExecutorFileMaterializationContext(executionContext, file)
    )
    return
  }
  if (!userId) {
    throw new Error(`File "${file.name}" requires an authenticated user to upload`)
  }
  const context = resolveTrustedFileContext(file.key, file.context)
  const hasAccess = await verifyFileAccess(file.key, userId, undefined, context)
  if (!hasAccess) {
    throw new Error(`File "${file.name}" is not accessible`)
  }
}

/**
 * Groups large files needing a Files API upload by storage key so a file referenced across
 * multiple messages uploads once; the resulting handle is then applied to every occurrence.
 */
function groupUploadableFiles(messages: Message[] | undefined): UserFile[][] {
  const groups = new Map<string, UserFile[]>()
  for (const message of messages ?? []) {
    for (const file of message.files ?? []) {
      if (!file.remoteUrl || file.providerFileId || file.providerFileUri) continue
      const dedupeKey = file.key || file.remoteUrl
      const group = groups.get(dedupeKey)
      if (group) group.push(file)
      else groups.set(dedupeKey, [file])
    }
  }
  return [...groups.values()]
}

/**
 * Reads the file bytes straight from storage via the storage SDK (not by HTTP-fetching the
 * signed URL), so there is no server-side URL fetch to be an SSRF vector and internal
 * object storage works. Bounded by the provider's attachment ceiling.
 */
async function downloadFileForUpload(
  file: UserFile,
  maxBytes: number,
  reader: FileReader
): Promise<Blob> {
  const { buffer, contentType } = await downloadServableFileFromStorage(
    file,
    'provider-file-upload',
    logger,
    { maxBytes, reader }
  )
  return new Blob([new Uint8Array(buffer)], {
    type: contentType || file.type || inferAttachmentMimeType(file),
  })
}

/**
 * Uploads to `POST /v1/files` via multipart directly (not the SDK), because the installed
 * `openai` SDK does not type `expires_after`; the bracketed form fields are the documented
 * multipart encoding for the nested object and give the file an auto-expiry.
 */
async function uploadOpenAIFile(
  file: UserFile,
  apiKey: string | undefined,
  maxBytes: number,
  reader: FileReader,
  removals: ProviderFileRemoval[],
  signal?: AbortSignal
): Promise<void> {
  const mimeType = inferAttachmentMimeType(file)
  const blob = await downloadFileForUpload(file, maxBytes, reader)

  const form = new FormData()
  form.append('purpose', mimeType.startsWith('image/') ? 'vision' : 'user_data')
  form.append('expires_after[anchor]', 'created_at')
  form.append('expires_after[seconds]', String(OPENAI_FILE_EXPIRY_SECONDS))
  form.append('file', blob, file.name)

  const response = await outboundFetch(OPENAI_FILES_ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`OpenAI file upload failed for "${file.name}" (${response.status}): ${detail}`)
  }

  const uploaded = (await response.json()) as { id?: string }
  if (!uploaded.id) {
    throw new Error(`OpenAI file upload for "${file.name}" returned no id`)
  }
  const fileId = uploaded.id
  removals.push(() => deleteOpenAIFile(fileId, apiKey))
  file.providerFileId = fileId
  logger.info(`Uploaded "${file.name}" to OpenAI Files API`, { fileId })
}

async function deleteOpenAIFile(fileId: string, apiKey: string | undefined): Promise<void> {
  try {
    const response = await outboundFetch(`${OPENAI_FILES_ENDPOINT}/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    if (!response.ok) throw new Error(`OpenAI answered ${response.status}`)
  } catch (error) {
    logger.warn('Failed to delete an uploaded file from OpenAI', {
      fileId,
      error: getErrorMessage(error),
    })
  }
}

async function uploadGeminiFile(
  file: UserFile,
  ai: GoogleGenAI,
  maxBytes: number,
  reader: FileReader,
  removals: ProviderFileRemoval[],
  signal?: AbortSignal
): Promise<void> {
  const mimeType = inferAttachmentMimeType(file)
  const blob = await downloadFileForUpload(file, maxBytes, reader)
  file.providerFileUri = await uploadGeminiBlob(ai, blob, mimeType, file.name, removals, signal)
}

/**
 * Uploads bytes to the Gemini Files API and waits until Gemini has processed them, returning the
 * file URI to reference in a request. The removal is pushed onto `removals` as soon as Gemini
 * names the file, so a caller that runs its removals deletes it even when processing fails.
 */
export async function uploadGeminiBlob(
  ai: GoogleGenAI,
  blob: Blob,
  mimeType: string,
  label: string,
  removals: ProviderFileRemoval[],
  signal?: AbortSignal
): Promise<string> {
  let uploaded = await ai.files.upload({ file: blob, config: { mimeType, abortSignal: signal } })
  if (!uploaded.name) {
    throw new Error(`Gemini upload for "${label}" returned no file name`)
  }
  const uploadedName = uploaded.name
  removals.push(() => deleteGeminiFile(uploadedName, ai))

  const deadline = Date.now() + GEMINI_PROCESSING_TIMEOUT_MS
  while (uploaded.state === FileState.PROCESSING) {
    if (Date.now() > deadline) {
      throw new Error(`Gemini file processing timed out for "${label}"`)
    }
    await sleep(GEMINI_POLL_INTERVAL_MS)
    signal?.throwIfAborted()
    uploaded = await ai.files.get({ name: uploadedName, config: { abortSignal: signal } })
  }

  if (uploaded.state === FileState.FAILED || !uploaded.uri) {
    throw new Error(
      `Gemini file processing failed for "${label}": ${getErrorMessage(uploaded.error, 'unknown error')}`
    )
  }
  logger.info(`Uploaded "${label}" to Gemini File API`, { fileUri: uploaded.uri })
  return uploaded.uri
}

async function deleteGeminiFile(name: string, ai: GoogleGenAI): Promise<void> {
  try {
    await ai.files.delete({ name })
  } catch (error) {
    logger.warn('Failed to delete an uploaded file from Gemini', {
      name,
      error: getErrorMessage(error),
    })
  }
}
