import { BROWSER_FILE_TRANSFER_MAX_BYTES } from '@sim/browser-protocol'
import { type NextRequest, NextResponse } from 'next/server'
import {
  readBrowserUploadFileContract,
  saveBrowserDownloadContract,
} from '@/lib/api/contracts/desktop-browser-files'
import { isOffAppHost } from '@/lib/api/mcp/host-routing'
import { parseRequest } from '@/lib/api/server'
import {
  defineInternalBinaryRoute,
  InternalUnauthenticatedError,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { withRequestId } from '@/lib/api/server/routes/request-id'
import {
  admitBrowserDownloadSave,
  readBrowserUploadFile,
  saveBrowserDownload,
} from '@/lib/browser-agent/application/browser-file-transfer'
import { isForeignSessionMutation } from '@/lib/core/security/csrf'
import { PayloadSizeLimitError, readStreamToBufferWithLimit } from '@/lib/core/utils/stream-limits'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { workspaceFileVfsPath } from '@/lib/uploads/contexts/workspace'
import { encodeFilenameForHeader } from '@/lib/uploads/server/delivery'
import { internalFileErrorPolicies } from '@/lib/workspace-files/api'

export const dynamic = 'force-dynamic'

/**
 * POST /api/desktop/tool/file
 *
 * The desktop main process fetches one file a claimed `browser_upload_file` call attaches to a
 * page. The call's persisted arguments name the file; the request only picks which of them.
 */
const readUploadFile = defineInternalBinaryRoute({
  contract: readBrowserUploadFileContract,
  auth: internalSessionAuth,
  operation: readBrowserUploadFile.operation,
  rateLimit: internalRateLimits.none({
    reason: 'One read per file of a claimed, single-use browser tool call',
  }),
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ body }) => ({ toolCallId: body.toolCallId, index: body.index }),
  useCase: readBrowserUploadFile,
  present: ({ file, content }) => ({
    body: new Uint8Array(content.buffer as ArrayBuffer, content.byteOffset, content.byteLength),
    contentType: 'application/octet-stream',
    contentDisposition: `attachment; ${encodeFilenameForHeader(file.name)}`,
    contentLength: content.byteLength,
  }),
})

/** Off the proxy (see `proxy.ts`), so the dedicated MCP host is refused here, as the proxy would. */
function notFoundOffAppHost(): NextResponse {
  return NextResponse.json(withRequestId({ error: 'Not found' }), { status: 404 })
}

/** Off the proxy, so its refusal of a session mutation from an unapproved origin runs here. */
function forbiddenOrigin(): NextResponse {
  return NextResponse.json(withRequestId({ error: 'Forbidden' }), { status: 403 })
}

export const POST: typeof readUploadFile = (request, context) =>
  isOffAppHost(request)
    ? Promise.resolve(notFoundOffAppHost())
    : isForeignSessionMutation(request)
      ? Promise.resolve(forbiddenOrigin())
      : readUploadFile(request, context)

/**
 * PUT /api/desktop/tool/file?toolCallId=…&name=…
 *
 * Raw `withRouteHandler`: the body is the download's bytes, so it is admitted by declared length
 * and read under a byte ceiling only after the session is authenticated and the application has
 * admitted the caller's claimed `browser_save_download` call, then handed to the use case that
 * re-validates and claims that call.
 */
export const PUT = withRouteHandler(async (request: NextRequest) => {
  if (isOffAppHost(request)) return notFoundOffAppHost()
  if (isForeignSessionMutation(request)) return forbiddenOrigin()
  let principal
  try {
    principal = await internalSessionAuth.authenticate()
  } catch (error) {
    if (error instanceof InternalUnauthenticatedError) {
      return NextResponse.json(withRequestId({ error: error.message }), { status: 401 })
    }
    throw error
  }
  // Shells already in use may send a download without a declared length; that stays accepted.
  const lengthHeader = request.headers.get('content-length')
  const declaredLength = lengthHeader === null ? null : Number(lengthHeader)
  if (
    declaredLength !== null &&
    (!Number.isFinite(declaredLength) || declaredLength > BROWSER_FILE_TRANSFER_MAX_BYTES)
  ) {
    return NextResponse.json(withRequestId({ error: 'Download is too large to save' }), {
      status: 413,
    })
  }
  const parsed = await parseRequest(saveBrowserDownloadContract, request, {})
  if (!parsed.success) return parsed.response
  const { toolCallId, name } = parsed.data.query

  try {
    await admitBrowserDownloadSave(principal, { toolCallId, name })
  } catch (error) {
    return saveErrorResponse(error)
  }

  let content: Buffer
  try {
    content = await readStreamToBufferWithLimit(request.body, {
      maxBytes: BROWSER_FILE_TRANSFER_MAX_BYTES,
      label: 'Browser download',
      signal: request.signal,
    })
  } catch (error) {
    if (error instanceof PayloadSizeLimitError) {
      return NextResponse.json(withRequestId({ error: 'Download is too large to save' }), {
        status: 413,
      })
    }
    throw error
  }
  // Anything between the device and here that cut the body short must not become a saved file.
  if (declaredLength !== null && content.length !== declaredLength) {
    return NextResponse.json(
      withRequestId({ error: 'The download did not arrive whole; nothing was saved' }),
      { status: 400 }
    )
  }

  try {
    const { file } = await saveBrowserDownload.execute({
      principal,
      input: { toolCallId, name, content },
      request,
    })
    return NextResponse.json({ path: workspaceFileVfsPath(file), name: file.name, size: file.size })
  } catch (error) {
    return saveErrorResponse(error)
  }
})

/** Projects a typed download-save failure, rethrowing anything the policy does not classify. */
function saveErrorResponse(error: unknown): NextResponse {
  const response = internalFileErrorPolicies.concealContentAuthorization.project(error)
  if (!response) throw error
  return NextResponse.json(withRequestId(response.body), {
    status: response.status,
    headers: response.headers,
  })
}
