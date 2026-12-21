import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { fileServeParamsSchema, fileServeQuerySchema } from '@/lib/api/contracts/storage-transfer'
import {
  concealCrossTenantResourceError,
  internalSessionAuth,
  InternalUnauthenticatedError,
} from '@/lib/api/server/routes'
import { AuthType, checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { recordStorageKeyUse } from '@/lib/content-use/record'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { nodeReadableToWebStream } from '@/lib/core/utils/node-stream'
import { assertKnownSizeWithinLimit, isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { CopilotFiles, isUsingCloudStorage } from '@/lib/uploads'
import type { StorageContext } from '@/lib/uploads/config'
import { readOrganizationChatAttachment } from '@/lib/uploads/contexts/organization-assistant/application'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { hasObjectNotFoundCause } from '@/lib/uploads/core/errors'
import { downloadFile, downloadFileStream, headObject } from '@/lib/uploads/core/storage-service'
import { resolveServableDocBytes } from '@/lib/uploads/documents/compile'
import { DocCompileUserError } from '@/lib/uploads/documents/compile-error'
import {
  FILE_CACHE_CONTROL,
  storedObjectEtag,
  workspaceFileCacheControl,
} from '@/lib/uploads/server/delivery'
import { resolveServableImageBytes } from '@/lib/uploads/server/image-derivative'
import { getFileMetadataByKey, resolveStoredFileOwner } from '@/lib/uploads/server/metadata'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import {
  inferContextFromKey,
  isRenderableDocumentName,
  resolveEffectiveMimeType,
  tryInferContextFromKey,
} from '@/lib/uploads/utils/file'
import { internalWorkspaceFileServeAuth } from '@/lib/workspace-files/api'
import { fetchAuthorizedServableWorkspaceFileBuffer } from '@/lib/workspace-files/application/fetch-servable-workspace-file-buffer'
import { finishFileDelivery } from '@/lib/workspace-files/application/finish-file-delivery'
import { readWorkspaceFileRecordByKey } from '@/lib/workspace-files/application/read-workspace-file-record-by-key'
import { streamAuthorizedWorkspaceFile } from '@/lib/workspace-files/application/stream-authorized-workspace-file'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { isSimPageSource } from '@/lib/workspace-files/page-compile'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import { renderSimPageDocumentWithAssets } from '@/lib/workspace-files/page-document.server'
import { servesStoredBytes } from '@/lib/workspace-files/stored-bytes'
import { type KnowledgeFileAccess, verifyFileAccess } from '@/app/api/files/authorization'
import {
  createConditionalFileResponse,
  createFileErrorResponse,
  createFileResponse,
  createStoredFileStreamResponse,
  FileNotFoundError,
  type FileResponse,
  findLocalFile,
  getContentType,
  readLocalFileWithinLimit,
} from '@/app/api/files/utils'

const logger = createLogger('FilesServeAPI')

/**
 * Records a failed serve at a level that matches whose fault it is.
 *
 * A file that is not there is an ordinary answer rather than a server fault: a
 * workspace file is rewritten under a new key on every content update, so a reader
 * holding the previous key lands here routinely and correctly receives a 404. Each
 * handler rethrows into the outer one, so logging those at `error` reports the same
 * expected 404 twice and buries the failures that do warrant attention. A file too
 * large to serve resident is the same kind of answer — a 413 the caller cannot retry
 * its way out of, not something on call needs to look at.
 */
function logServeFailure(message: string, error: unknown): void {
  if (
    error instanceof FileNotFoundError ||
    hasObjectNotFoundCause(error) ||
    isPayloadSizeLimitError(error)
  ) {
    logger.info(message, { reason: getErrorMessage(error) })
    return
  }
  logger.error(message, error)
}

interface ServeOptions {
  /** `raw=1` — bypass all resolution and serve the stored source as-is. */
  raw: boolean
  /** `preview=1` — the caller renders these bytes rather than saving them. */
  preview: boolean
  /** `v=<updatedAt>` — the caller asserts the URL addresses one fixed content revision. */
  versioned: boolean
  /** The request's `If-None-Match`, so a revalidation can be answered 304 instead of re-sending. */
  ifNoneMatch: string | null
}

interface ServableBytes {
  buffer: Buffer
  contentType: string
  /**
   * These bytes were resolved against OTHER files' current content — a page inlining its images,
   * or a document compiled against the files it references — so the same storage key can serve
   * different bytes over time while this file's own key and `updatedAt` stay put.
   *
   * Required, so a branch added to the resolver cannot inherit the cacheable answer by saying
   * nothing — the same reason the transfer ceiling is asserted where the branches converge rather
   * than inside each one.
   */
  dependsOnReferencedFiles: boolean
}

/**
 * Resolves the bytes + content type to serve for a stored file.
 *
 * Document compilation is unconditional: a generated `.docx`/`.xlsx`/`.pptx` is
 * stored as source, so the compiled artifact *is* the file, and every download
 * routes through here. An image derivative is the opposite — the stored bytes are
 * the file — so it is served only when the caller asked to preview, never when it
 * asked to download.
 *
 * Every branch that replaces the source bytes is re-checked against the transfer
 * ceiling on the way out. Bounding the read alone does not bound the response: a
 * page inlines its images, a generated document resolves to a compiled artifact
 * fetched separately, and a derivative is transcoded here — so each can turn a
 * source under the ceiling into a response over it. One check where the branches
 * converge is what makes that impossible to miss when a branch is added.
 */
async function resolveServableBytes(params: {
  buffer: Buffer
  filename: string
  storageKey: string
  workspaceId: string | undefined
  options: ServeOptions
  ownerKey: string | undefined
  reader: FileReader
  signal: AbortSignal | undefined
}): Promise<ServableBytes> {
  // `raw` is the stored source, already bounded by the read that produced it, but it
  // goes through the same check so the ceiling holds for everything this returns
  // rather than for every branch someone remembered to cover.
  const resolved: ServableBytes = params.options.raw
    ? {
        buffer: params.buffer,
        contentType: getContentType(params.filename),
        dependsOnReferencedFiles: false,
      }
    : await resolveTransformedBytes(params)
  assertKnownSizeWithinLimit(
    resolved.buffer.length,
    MAX_BUFFERED_TRANSFER_BYTES,
    'served file response'
  )
  return resolved
}

async function resolveTransformedBytes(params: {
  buffer: Buffer
  filename: string
  storageKey: string
  workspaceId: string | undefined
  options: ServeOptions
  ownerKey: string | undefined
  reader: FileReader
  signal: AbortSignal | undefined
}): Promise<ServableBytes> {
  const { buffer, filename, storageKey, workspaceId, options, ownerKey, reader, signal } = params

  // The pdf model for pages: a page file stores its SOURCE (frontmatter +
  // markdown + sim: fences) and serving compiles it to the rendered document,
  // the same way a .pdf key stores its script and serves the binary. Raw
  // requests above still return the source; bespoke/legacy HTML falls through
  // untouched.
  if (filename.toLowerCase().endsWith('.html')) {
    const text = buffer.toString('utf8')
    if (isSimPageSource(text)) {
      const rendered = Buffer.from(
        await renderSimPageDocumentWithAssets(text, { workspaceId, reader }),
        'utf8'
      )
      // Inlines the workspace images the page references, read at their CURRENT content.
      return {
        buffer: rendered,
        contentType: 'text/html',
        dependsOnReferencedFiles: true,
      }
    }
  }

  if (options.preview) {
    // Images resolve independently of the document path: a HEIF has no compiled-source
    // concept, so it never reaches the doc branch.
    const image = await resolveServableImageBytes(buffer, storageKey)
    // Transcoded from THIS file's stored bytes, so it lives and dies with the storage key.
    if (image) return { ...image, dependsOnReferencedFiles: false }
  }

  const doc = await resolveServableDocBytes({
    rawBuffer: buffer,
    fileName: filename,
    workspaceId,
    ownerKey,
    reader,
    signal,
  })
  return {
    buffer: doc.buffer,
    contentType: doc.contentType,
    dependsOnReferencedFiles: doc.dependsOnReferencedFiles,
  }
}

/**
 * Whether a request is answered with the stored object byte-for-byte, so its bytes can stream from
 * storage instead of being read whole and capped at the transfer ceiling.
 *
 * Every other answer is produced from the bytes and stays buffered: see {@link servesStoredBytes},
 * plus a `preview`, which may be a HEIC transcode — sniffed from the content, so no name or type
 * rules it out. What streams is exactly what {@link resolveServableBytes} and the workspace
 * resolver would have passed through unchanged.
 */
function servesStoredObject(
  filename: string,
  recordedType: string | undefined,
  options: ServeOptions
): boolean {
  if (options.raw) return true
  if (options.preview) return false
  return servesStoredBytes(recordedType, filename)
}

/**
 * The type a stored object streams under: what the buffered path names the same bytes — the
 * extension's type for a served file, the route's own table for `raw`.
 */
function storedObjectContentType(filename: string, options: ServeOptions): string {
  return options.raw ? getContentType(filename) : resolveEffectiveMimeType(undefined, filename)
}

/**
 * The type recorded for an object outside the workspace-file model, read only where it decides the
 * answer: a document name may be a finished upload or a generation source, and the object's file
 * record, where it has one, says which. An object with no record is judged by its name.
 */
async function recordedDocumentType(
  key: string,
  context: StorageContext,
  filename: string,
  options: ServeOptions
): Promise<string | undefined> {
  if (options.raw || options.preview || !isRenderableDocumentName(filename)) return undefined
  return (await getFileMetadataByKey(key, context))?.contentType
}

/**
 * Streams a stored object outside the workspace-file model (execution outputs, chat and copilot
 * attachments, knowledge documents) when the request is answered with it as-is, or returns null
 * for the buffered path. Storage is asked for the object's length and version, and the version is
 * what proves a revalidation still holds.
 */
async function streamStoredObject(params: {
  key: string
  context: StorageContext
  filename: string
  options: ServeOptions
  request: NextRequest
}): Promise<NextResponse | null> {
  const { key, context, filename, options } = params
  const recordedType = await recordedDocumentType(key, context, filename, options)
  if (!servesStoredObject(filename, recordedType, options)) return null
  const stored = await headObject(key, context)
  if (!stored) throw new FileNotFoundError(`File not found: ${key}`)

  logger.info('Streaming stored file', { key, context, size: stored.size })
  return createStoredFileStreamResponse(
    {
      filename,
      contentType: storedObjectContentType(filename, options),
      cacheControl:
        resolveServeCacheControl(options.versioned, context, false) ?? FILE_CACHE_CONTROL.private,
      size: stored.size,
      etag:
        stored.version === undefined
          ? undefined
          : storedObjectEtag([context, key, stored.size, stored.version]),
      open: async (range) =>
        nodeReadableToWebStream(await downloadFileStream({ key, context, range })),
    },
    params.request.headers
  )
}

const STORAGE_KEY_PREFIX_RE = /^\d{13}-[a-z0-9]{7}-/

function stripStorageKeyPrefix(segment: string): string {
  return STORAGE_KEY_PREFIX_RE.test(segment) ? segment.replace(STORAGE_KEY_PREFIX_RE, '') : segment
}

const IMMUTABLE_CACHE_CONTROL = FILE_CACHE_CONTROL.immutable
const WORKSPACE_REVALIDATE_CACHE_CONTROL = FILE_CACHE_CONTROL.revalidate
/** For the genuinely-public, pre-auth asset routes (avatars, OG images, workspace logos) — these are
 *  intentionally shared-cacheable. Passed EXPLICITLY so the default response cache stays `private`. */
const PUBLIC_ASSET_CACHE_CONTROL = FILE_CACHE_CONTROL.publicAsset

/**
 * Cache-Control for a served file.
 *
 * A versioned request (`?v=<updatedAt>`) normally addresses content-immutable bytes: a workspace
 * file's content write stores the new bytes under a NEW storage key, so a given key's stored
 * source never changes and the browser may cache it indefinitely — re-opens and focus refetches
 * then resolve from cache with no round trip.
 *
 * That promise does NOT hold when the response was resolved against other files' current content
 * (`derived-from-referenced-files`): a document compiled against the files it references, or a page
 * inlining its images, recompiles per request, so the same key serves different bytes once a
 * referenced file changes — while this file's key and `updatedAt`, and therefore the whole URL,
 * stay put. Promising immutability there pins a stale render in the browser cache for a year, so
 * those responses stay revalidated whether or not the request carried a version.
 */
function resolveServeCacheControl(
  versioned: boolean,
  context: string | undefined,
  dependsOnReferencedFiles: boolean
): string | undefined {
  if (context === 'workspace') return workspaceFileCacheControl(versioned, dependsOnReferencedFiles)
  if (versioned && !dependsOnReferencedFiles) return IMMUTABLE_CACHE_CONTROL
  return dependsOnReferencedFiles ? WORKSPACE_REVALIDATE_CACHE_CONTROL : undefined
}

/**
 * The type a rendered workspace file is served under. A rendered Sim page is HTML; every other
 * representation is named by the file's extension, as {@link resolveServableDocBytes} names it for
 * local and cloud files, rather than by the stored record's type, so a `.csv` recorded as
 * `application/vnd.ms-excel` still opens inline.
 */
function renderedWorkspaceContentType(file: WorkspaceFileRecord, renderedType: string): string {
  return file.type === SIM_PAGE_CONTENT_TYPE && renderedType === 'text/html'
    ? renderedType
    : resolveEffectiveMimeType(undefined, file.name)
}

/**
 * Sends a resolved file, attaching a validator only where the client may actually revalidate.
 *
 * An immutable response is never revalidated, so digesting its buffer — a pass over up to the
 * whole transfer ceiling — would cost the compute and never collect a single 304.
 */
function serveResolvedFile(file: FileResponse, ifNoneMatch: string | null): NextResponse {
  return file.cacheControl === IMMUTABLE_CACHE_CONTROL
    ? createFileResponse(file)
    : createConditionalFileResponse(file, ifNoneMatch)
}

export const GET = withRouteHandler(
  async (request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) => {
    try {
      const paramsResult = fileServeParamsSchema.safeParse(await params)
      if (!paramsResult.success) {
        throw new FileNotFoundError('No file path provided')
      }
      const { path } = paramsResult.data

      if (!path || path.length === 0) {
        throw new FileNotFoundError('No file path provided')
      }

      if (path[0] === 'project') throw new FileNotFoundError('File not found')

      logger.info('File serve request:', { path })

      const fullPath = path.join('/')
      const isS3Path = path[0] === 's3'
      const isBlobPath = path[0] === 'blob'
      const isGcsPath = path[0] === 'gcs'
      const isCloudPath = isS3Path || isBlobPath || isGcsPath
      const cloudKey = isCloudPath ? path.slice(1).join('/') : fullPath

      /** Chat images are served only through the current private-chat owner boundary. */
      if (cloudKey.startsWith('chat-images/')) throw new FileNotFoundError('File not found')

      if (cloudKey.startsWith('assistant/')) {
        const principal = await internalSessionAuth.authenticate()
        const image = await readOrganizationChatAttachment({
          principal,
          key: cloudKey,
          maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
          signal: request.signal,
        })
        return createFileResponse({
          buffer: image.buffer,
          filename: image.name,
          contentType: image.contentType,
          cacheControl: 'private, no-store',
        })
      }

      /** No storage context owns a key without a known prefix, so no file can live there. */
      if (!tryInferContextFromKey(cloudKey)) throw new FileNotFoundError('File not found')

      const isPublicByKeyPrefix =
        cloudKey.startsWith('profile-pictures/') ||
        cloudKey.startsWith('og-images/') ||
        cloudKey.startsWith('workspace-logos/') ||
        cloudKey.startsWith('organization-logos/')

      if (isPublicByKeyPrefix) {
        const context = inferContextFromKey(cloudKey)
        logger.info(`Serving public ${context}:`, { cloudKey })
        if (isUsingCloudStorage() || isCloudPath) {
          return await handleCloudProxyPublic(cloudKey, context)
        }
        return await handleLocalFilePublic(fullPath)
      }

      // Which module owns the object decides which branch below may serve it, and that
      // is the row's answer, not the prefix's — a `workspace/` key carries both Files
      // module files and mothership chat attachments. Reading the prefix alone here is
      // what sent every attachment into the workspace-file use case, which matches on
      // `context = 'workspace'` and answered 404 for a file that was present.
      const owner = await resolveStoredFileOwner(cloudKey)
      const storageContext = owner.context
      const workspacePrincipal =
        storageContext === 'workspace'
          ? await internalWorkspaceFileServeAuth.authenticate(request, { path })
          : undefined
      const legacyAuthResult = workspacePrincipal
        ? undefined
        : await checkSessionOrInternalAuth(request, { requireWorkflowId: false })

      if (legacyAuthResult && (!legacyAuthResult.success || !legacyAuthResult.userId)) {
        logger.warn('Unauthorized file access attempt', {
          path,
          error: legacyAuthResult.error || 'Missing userId',
        })
        return NextResponse.json(
          { error: 'Unauthorized' },
          {
            status: 401,
            headers: {
              'Cache-Control': FILE_CACHE_CONTROL.noStore,
              'X-Content-Type-Options': 'nosniff',
            },
          }
        )
      }

      const query = fileServeQuerySchema.parse({
        raw: request.nextUrl.searchParams.get('raw'),
        preview: request.nextUrl.searchParams.get('preview'),
        v: request.nextUrl.searchParams.get('v'),
      })
      const options: ServeOptions = {
        raw: query.raw === '1',
        preview: query.preview === '1',
        versioned: query.v != null,
        ifNoneMatch: request.headers.get('if-none-match'),
      }

      if (workspacePrincipal) {
        return await handleWorkspaceFile(
          cloudKey,
          owner.workspaceId,
          workspacePrincipal,
          options,
          request
        )
      }

      const userId = legacyAuthResult?.userId
      if (!userId) throw new Error('Authenticated file serve request is missing a user ID')
      /** Only a session identifies a person; an internal token's user id reads as the workspace. */
      const knowledgeAccess =
        legacyAuthResult?.authType === AuthType.SESSION ? ('user' as const) : undefined
      /** Likewise: a file another one embeds is read only as a signed-in person. */
      const reader = () => legacyAuthResult?.principal ?? null

      const response = isUsingCloudStorage()
        ? await handleCloudProxy(cloudKey, userId, options, request, owner, knowledgeAccess, reader)
        : await handleLocalFile(cloudKey, userId, options, request, owner, knowledgeAccess, reader)
      // A person opening it is a use; an internal token may be indexing or processing it.
      if (knowledgeAccess && request.method !== 'HEAD' && response.status < 400)
        recordStorageKeyUse(storageContext, cloudKey)
      return response
    } catch (error) {
      if (request.signal.aborted) throw error
      if (error instanceof InternalUnauthenticatedError) {
        logger.warn('Unauthorized file access attempt', { error: error.message })
        return NextResponse.json(
          { error: 'Unauthorized' },
          {
            status: 401,
            headers: {
              'Cache-Control': FILE_CACHE_CONTROL.noStore,
              'X-Content-Type-Options': 'nosniff',
            },
          }
        )
      }

      // An in-progress/incomplete doc source fails to compile — this is expected
      // mid-generation, not a server fault. Return 409 (not 500) so it isn't an
      // alarming error; the client re-fetches once the doc finishes (the serve
      // URL is busted on the file's updatedAt).
      if (error instanceof DocCompileUserError) {
        logger.info('Serve: document still compiling, returning 409', {
          message: error.message,
        })
        return NextResponse.json(
          { error: 'Document is still being generated' },
          {
            status: 409,
            headers: {
              'Cache-Control': FILE_CACHE_CONTROL.noStore,
              'X-Content-Type-Options': 'nosniff',
            },
          }
        )
      }

      const orchestrationError = asOrchestrationError(
        concealCrossTenantResourceError(error, 'File not found')
      )
      if (orchestrationError?.code === 'not_found') {
        const notFound = new FileNotFoundError('File not found')
        logServeFailure('Error serving file:', notFound)
        return createFileErrorResponse(notFound)
      }

      if (orchestrationError) {
        if (orchestrationError.code === 'internal')
          logServeFailure('Error serving file:', orchestrationError)
        return createFileErrorResponse(
          orchestrationError,
          statusForOrchestrationError(orchestrationError.code)
        )
      }

      logServeFailure('Error serving file:', error)

      if (error instanceof FileNotFoundError) {
        return createFileErrorResponse(error)
      }

      if (hasObjectNotFoundCause(error)) {
        return createFileErrorResponse(new FileNotFoundError('File not found'))
      }

      return createFileErrorResponse(
        error instanceof Error ? error : new Error('Failed to serve file')
      )
    }
  }
)

type StoredFileOwner = Awaited<ReturnType<typeof resolveStoredFileOwner>>

async function handleWorkspaceFile(
  key: string,
  workspaceId: string | undefined,
  principal: Principal,
  options: ServeOptions,
  request: NextRequest
): Promise<NextResponse> {
  if (!workspaceId) throw new FileNotFoundError(`File not found: ${key}`)

  const input = { key, assertedWorkspaceId: workspaceId }
  if (request.method === 'HEAD') {
    await readWorkspaceFileRecordByKey.execute({ principal, input, request })
    return new NextResponse(null, {
      headers: { 'Cache-Control': FILE_CACHE_CONTROL.noStore, 'X-Content-Type-Options': 'nosniff' },
    })
  }
  const { file } = await readWorkspaceFileRecordByKey.execute({ principal, input, request })
  const authorize = () => readWorkspaceFileRecordByKey.authorize({ principal, input, request })

  if (servesStoredObject(file.name, file.type, options)) {
    logger.info('Streaming workspace file', { fileId: file.id, workspaceId, size: file.size })
    return createStoredFileStreamResponse(
      {
        filename: file.name,
        contentType: storedObjectContentType(file.name, options),
        cacheControl: workspaceFileCacheControl(options.versioned),
        size: file.size,
        // A content write uploads under a fresh key and stamps `contentUpdatedAt`, so the pair
        // changes whenever the bytes do.
        etag: storedObjectEtag([
          file.key,
          file.size,
          (file.contentUpdatedAt ?? file.updatedAt).getTime(),
        ]),
        open: (range) => streamAuthorizedWorkspaceFile({ file, principal, authorize, range }),
      },
      request.headers
    )
  }

  const rendered = await fetchAuthorizedServableWorkspaceFileBuffer(file, principal, {
    maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
    signal: request.signal,
  })
  const preview = options.preview ? await resolveServableImageBytes(rendered.buffer, key) : null
  const resolved: ServableBytes = {
    buffer: preview?.buffer ?? rendered.buffer,
    contentType: preview?.contentType ?? renderedWorkspaceContentType(file, rendered.contentType),
    dependsOnReferencedFiles: rendered.dependsOnReferencedFiles,
  }
  assertKnownSizeWithinLimit(
    resolved.buffer.length,
    MAX_BUFFERED_TRANSFER_BYTES,
    'served file response'
  )
  // A served render's principals (sessions, internal tokens) are never classified: no final admission.
  await finishFileDelivery({ principal, authorize, receipt: rendered.receipt, admit: null })

  logger.info('Workspace file served', {
    fileId: file.id,
    workspaceId,
    size: resolved.buffer.length,
  })
  return serveResolvedFile(
    {
      buffer: resolved.buffer,
      contentType: resolved.contentType,
      filename: file.name,
      cacheControl: resolveServeCacheControl(
        options.versioned,
        'workspace',
        resolved.dependsOnReferencedFiles
      ),
    },
    options.ifNoneMatch
  )
}

async function handleLocalFile(
  filename: string,
  userId: string,
  options: ServeOptions,
  request: NextRequest,
  { context, workspaceId }: StoredFileOwner,
  knowledgeAccess: KnowledgeFileAccess | undefined,
  reader: FileReader
): Promise<NextResponse> {
  const ownerKey = `user:${userId}`
  const { signal } = request
  try {
    const hasAccess = await verifyFileAccess(
      filename,
      userId,
      undefined, // customConfig
      context,
      { knowledgeAccess }
    )

    if (!hasAccess) {
      logger.warn('Unauthorized local file access attempt', { userId, filename })
      throw new FileNotFoundError(`File not found: ${filename}`)
    }

    if (request.method === 'HEAD')
      return new NextResponse(null, {
        headers: {
          'Cache-Control': FILE_CACHE_CONTROL.noStore,
          'X-Content-Type-Options': 'nosniff',
        },
      })
    const filePath = await findLocalFile(filename)

    if (!filePath) {
      throw new FileNotFoundError(`File not found: ${filename}`)
    }

    const segment = filename.split('/').pop() || filename
    const displayName = stripStorageKeyPrefix(segment)
    const streamed = await streamStoredObject({
      key: filename,
      context,
      filename: displayName,
      options,
      request,
    })
    if (streamed) return streamed

    const rawBuffer = await readLocalFileWithinLimit(
      filePath,
      MAX_BUFFERED_TRANSFER_BYTES,
      'served file'
    )
    const {
      buffer: fileBuffer,
      contentType,
      dependsOnReferencedFiles,
    } = await resolveServableBytes({
      buffer: rawBuffer,
      filename: displayName,
      storageKey: filename,
      workspaceId,
      options,
      ownerKey,
      reader,
      signal,
    })

    logger.info('Local file served', { userId, filename, size: fileBuffer.length })

    return serveResolvedFile(
      {
        buffer: fileBuffer,
        contentType,
        filename: displayName,
        cacheControl: resolveServeCacheControl(
          options.versioned,
          context,
          dependsOnReferencedFiles
        ),
      },
      options.ifNoneMatch
    )
  } catch (error) {
    if (signal?.aborted) throw error
    logServeFailure('Error reading local file:', error)
    throw error
  }
}

async function handleCloudProxy(
  cloudKey: string,
  userId: string,
  options: ServeOptions,
  request: NextRequest,
  { context, workspaceId }: StoredFileOwner,
  knowledgeAccess: KnowledgeFileAccess | undefined,
  reader: FileReader
): Promise<NextResponse> {
  const ownerKey = `user:${userId}`
  const { signal } = request
  try {
    logger.info(`Resolved context: ${context} for key: ${cloudKey}`)

    const hasAccess = await verifyFileAccess(
      cloudKey,
      userId,
      undefined, // customConfig
      context,
      { knowledgeAccess }
    )

    if (!hasAccess) {
      logger.warn('Unauthorized cloud file access attempt', { userId, key: cloudKey, context })
      throw new FileNotFoundError(`File not found: ${cloudKey}`)
    }

    if (request.method === 'HEAD')
      return new NextResponse(null, {
        headers: {
          'Cache-Control': FILE_CACHE_CONTROL.noStore,
          'X-Content-Type-Options': 'nosniff',
        },
      })
    const segment = cloudKey.split('/').pop() || 'download'
    const displayName = stripStorageKeyPrefix(segment)
    const streamed = await streamStoredObject({
      key: cloudKey,
      context,
      filename: displayName,
      options,
      request,
    })
    if (streamed) return streamed

    let rawBuffer: Buffer

    if (context === 'copilot') {
      rawBuffer = await CopilotFiles.downloadCopilotFile(cloudKey, {
        maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
      })
    } else {
      rawBuffer = await downloadFile({
        key: cloudKey,
        context,
        maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
      })
    }
    const {
      buffer: fileBuffer,
      contentType,
      dependsOnReferencedFiles,
    } = await resolveServableBytes({
      buffer: rawBuffer,
      filename: displayName,
      storageKey: cloudKey,
      workspaceId,
      options,
      ownerKey,
      reader,
      signal,
    })

    logger.info('Cloud file served', {
      userId,
      key: cloudKey,
      size: fileBuffer.length,
      context,
    })

    return serveResolvedFile(
      {
        buffer: fileBuffer,
        contentType,
        filename: displayName,
        cacheControl: resolveServeCacheControl(
          options.versioned,
          context,
          dependsOnReferencedFiles
        ),
      },
      options.ifNoneMatch
    )
  } catch (error) {
    if (signal?.aborted) throw error
    logServeFailure('Error downloading from cloud storage:', error)
    throw error
  }
}

/**
 * Public assets are pictures. Anything else stored under their keys is served as a download, so an
 * upload that only claimed to be a picture cannot open as a page from this origin.
 */
function publicAssetContentType(filename: string): string {
  const contentType = getContentType(filename)
  return contentType.startsWith('image/') ? contentType : 'application/octet-stream'
}

async function handleCloudProxyPublic(
  cloudKey: string,
  context: StorageContext
): Promise<NextResponse> {
  try {
    let fileBuffer: Buffer

    if (context === 'copilot') {
      fileBuffer = await CopilotFiles.downloadCopilotFile(cloudKey, {
        maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
      })
    } else {
      fileBuffer = await downloadFile({
        key: cloudKey,
        context,
        maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
      })
    }

    const filename = cloudKey.split('/').pop() || 'download'
    const contentType = publicAssetContentType(filename)

    logger.info('Public cloud file served', {
      key: cloudKey,
      size: fileBuffer.length,
      context,
    })

    return createFileResponse({
      buffer: fileBuffer,
      contentType,
      filename,
      cacheControl: PUBLIC_ASSET_CACHE_CONTROL,
    })
  } catch (error) {
    logServeFailure('Error serving public cloud file:', error)
    throw error
  }
}

async function handleLocalFilePublic(filename: string): Promise<NextResponse> {
  try {
    const filePath = await findLocalFile(filename)

    if (!filePath) {
      throw new FileNotFoundError(`File not found: ${filename}`)
    }

    const fileBuffer = await readLocalFileWithinLimit(
      filePath,
      MAX_BUFFERED_TRANSFER_BYTES,
      'served file'
    )
    const contentType = publicAssetContentType(filename)

    logger.info('Public local file served', { filename, size: fileBuffer.length })

    return createFileResponse({
      buffer: fileBuffer,
      contentType,
      filename,
      cacheControl: PUBLIC_ASSET_CACHE_CONTROL,
    })
  } catch (error) {
    logServeFailure('Error reading public local file:', error)
    throw error
  }
}
