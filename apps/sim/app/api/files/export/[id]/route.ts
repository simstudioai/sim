import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { createLogger } from '@sim/logger'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { fileExportContract } from '@/lib/api/contracts/storage-transfer'
import { parseRequest } from '@/lib/api/server'
import { orchestrationFailureResponse } from '@/lib/api/server/orchestration-response'
import {
  authenticateOptionalInternalSession,
  concealCrossTenantResourceError,
} from '@/lib/api/server/routes'
import { recordContentUse } from '@/lib/content-use/record'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { captureServerEvent } from '@/lib/posthog/server'
import { getServeStoragePrefix } from '@/lib/uploads/config'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace/file-manager'
import { downloadFile } from '@/lib/uploads/core/storage-service'
import { encodeFilenameForHeader } from '@/lib/uploads/server/delivery'
import { extractEmbeddedFileRefs } from '@/lib/uploads/server/embedded-image-refs'
import {
  createMarkdownExport,
  type MarkdownExportResult,
  MarkdownExportSizeError,
  MAX_EXPORT_MARKDOWN_PARSE_BYTES,
  MAX_EXPORT_TOTAL_BYTES,
} from '@/lib/uploads/server/markdown-export'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { resolveMarkdownExportAssets } from '@/lib/workspace-files/application/markdown-export-assets'
import { downloadWorkspaceFileRecord } from '@/lib/workspace-files/application/read-workspace-file-record'

const logger = createLogger('FilesExportAPI')

const MARKDOWN_MIME_TYPES = new Set(['text/markdown', 'text/x-markdown'])
const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown'])

function isMarkdown(originalName: string, contentType: string): boolean {
  if (MARKDOWN_MIME_TYPES.has(contentType)) return true
  const ext = originalName.split('.').pop()?.toLowerCase() ?? ''
  return MARKDOWN_EXTENSIONS.has(ext)
}

export const GET = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const parsed = await parseRequest(fileExportContract, request, context)
    if (!parsed.success) return parsed.response

    const { id } = parsed.data.params

    // Only a person exports from the Files UI, so only an interactive session is accepted.
    const principal = await authenticateOptionalInternalSession()
    if (!principal) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = principal.userId

    let record: WorkspaceFileRecord
    try {
      record = (
        await downloadWorkspaceFileRecord.execute({ principal, input: { fileId: id }, request })
      ).file
    } catch (error) {
      const refused = orchestrationFailureResponse(
        concealCrossTenantResourceError(error, 'File not found')
      )
      if (!refused) throw error
      return refused
    }

    /**
     * Records the egress only at a real success exit (serve redirect, plain
     * markdown, or bundled zip) so a mid-export failure never logs a download
     * that never happened.
     */
    const auditExport = (format: 'file' | 'markdown' | 'zip', assetCount: number) => {
      recordAudit({
        workspaceId: record.workspaceId,
        actorId: userId,
        action: AuditAction.FILE_DOWNLOADED,
        resourceType: AuditResourceType.FILE,
        resourceId: record.id,
        resourceName: record.name,
        description: `Exported file "${record.name}"`,
        metadata: {
          fileId: record.id,
          fileName: record.name,
          bytes: record.size,
          format,
          assetCount,
        },
        request,
      })
      captureServerEvent(
        userId,
        'file_downloaded',
        { workspace_id: record.workspaceId, is_bulk: assetCount > 0, file_count: 1 + assetCount },
        { groups: { workspace: record.workspaceId } }
      )
    }

    if (!isMarkdown(record.name, record.type)) {
      const storagePrefix = getServeStoragePrefix()
      const servePath = `/api/files/serve/${storagePrefix}/${encodeURIComponent(record.key)}`
      auditExport('file', 0)
      return NextResponse.redirect(new URL(servePath, request.url), { status: 302 })
    }

    // Capped like everything else in the bundle: the document body is usually the
    // largest single entry, so leaving it unbounded left the export limit unenforced
    // against the one item most able to exceed it. A body that alone exceeds the limit
    // is a size rejection, so it reports as one rather than as a server error.
    let mdBuffer: Buffer
    try {
      mdBuffer = await downloadFile({
        key: record.key,
        context: record.storageContext ?? 'workspace',
        maxBytes: MAX_EXPORT_TOTAL_BYTES,
      })
    } catch (error) {
      if (!isPayloadSizeLimitError(error)) throw error
      return NextResponse.json(
        {
          error: `This document exceeds the ${formatFileSize(MAX_EXPORT_TOTAL_BYTES)} export limit.`,
        },
        { status: 400 }
      )
    }
    // Ids only: a serve-URL embed names a storage key, which the bundler has no id to rewrite the
    // markdown against, so those images stay pointed at their original URL.
    const imageIds =
      mdBuffer.length <= MAX_EXPORT_MARKDOWN_PARSE_BYTES
        ? extractEmbeddedFileRefs(mdBuffer.toString('utf-8')).ids
        : []

    logger.info('Exporting markdown', { id, imageCount: imageIds.length })

    // Metadata first: declared sizes bound the download before a byte is read.
    const assets = await resolveMarkdownExportAssets(principal, record.workspaceId, imageIds)

    let exported: MarkdownExportResult
    try {
      exported = await createMarkdownExport({
        content: mdBuffer,
        fileName: record.name,
        assets,
      })
    } catch (error) {
      if (!(error instanceof MarkdownExportSizeError)) throw error
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    auditExport(exported.format, exported.assetCount)
    // A person's export is a use of the document and every embedded file it carries.
    recordContentUse({ fileIds: [record.id, ...exported.includedAssetIds] })
    return new NextResponse(new Uint8Array(exported.buffer), {
      status: 200,
      headers: {
        'Content-Type': exported.contentType,
        'Content-Disposition': `attachment; ${encodeFilenameForHeader(exported.fileName)}`,
        'Content-Length': String(exported.buffer.length),
      },
    })
  }
)
