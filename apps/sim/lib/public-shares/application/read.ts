import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { type WorkspaceFileRow, workspaceFiles } from '@sim/db/schema'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { isDocSandboxEnabled } from '@/lib/core/config/env-flags'
import {
  asOrchestrationError,
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { nodeReadableToWebStream } from '@/lib/core/utils/node-stream'
import { assertKnownSizeWithinLimit, isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import type { DbTransaction } from '@/lib/db/types'
import {
  publicFileShareGrantEmail,
  type PublicFileShareSnapshot,
  type VerifiedPublicFileShareGrant,
  withPublicFileShareGrant,
} from '@/lib/public-shares/application/authorization'
import {
  publicFileOperations,
  type PublicFileReadOperation,
} from '@/lib/public-shares/application/operations'
import {
  getBoundWorkspaceFileSecretProvenanceByMetadata,
  mergeWorkspaceFileSecretProvenance,
  type WorkspaceFileSecretProvenance,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { downloadFile, downloadFileStream, headObject } from '@/lib/uploads/core/storage-service'
import {
  collectReferencedFileIds,
  getDocumentSourceLanguage,
  getE2BDocFormat,
  isCompiledDocumentBuffer,
} from '@/lib/uploads/documents/compile'
import { storedObjectEtag } from '@/lib/uploads/server/delivery'
import { embedScanFormat, hasEmbeddedFileRef } from '@/lib/uploads/server/embedded-image-refs'
import { resolveServableImageBytes } from '@/lib/uploads/server/image-derivative'
import { type ByteRange, MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { resolveEffectiveMimeType } from '@/lib/uploads/utils/file'
import { sniffImageContentType } from '@/lib/uploads/utils/validation'
import { reportWorkspaceFileDelivery } from '@/lib/workspace-files/application/file-delivery-observer'
import { fileOwnerCondition } from '@/lib/workspace-files/ownership-query'
import { isSimPageSource, ProjectPageForeignEmbedError } from '@/lib/workspace-files/page-compile'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import { renderSimPageDocument } from '@/lib/workspace-files/page-document'
import {
  collectSimPageFileReferences,
  inlineSimPageImages,
} from '@/lib/workspace-files/page-document.server'
import { servesStoredBytes } from '@/lib/workspace-files/stored-bytes'

interface PublicReadInput {
  grant: VerifiedPublicFileShareGrant
  request?: OrchestrationRequestContext
}
interface PublicManifest {
  snapshot: PublicFileShareSnapshot
  dependencies: WorkspaceFileRow[]
  pageHtml?: string
}

function present(snapshot: PublicFileShareSnapshot) {
  const { file } = snapshot
  return {
    owner: snapshot.owner,
    ownerName: snapshot.creatorName,
    workspaceName: snapshot.displayName,
    file: {
      id: file.id,
      originalName: file.originalName,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      uploadedBy: file.userId,
      updatedAt: file.updatedAt,
    },
  }
}
/** A Project page embedding another owner's file reads as a missing input, as for members. */
function renderSharedPage(source: string, snapshot: PublicFileShareSnapshot) {
  try {
    return renderSimPageDocument(source, snapshot.adapter.pageOptions(snapshot.owner.entityId))
  } catch (error) {
    if (error instanceof ProjectPageForeignEmbedError)
      throw new OrchestrationError('not_found', 'Document input not found')
    throw error
  }
}
/** A content write (a collaborative save, an upload) committed between a read's snapshot and its delivery. */
class SharedFileRevisionChangedError extends OrchestrationError {
  constructor() {
    super('conflict', 'Shared file changed during the read')
  }
}
const MAX_SHARED_FILE_READ_ATTEMPTS = 3
function requireRevision(current: WorkspaceFileRow, expected: WorkspaceFileRow) {
  if (
    current.id !== expected.id ||
    current.key !== expected.key ||
    current.contentUpdatedAt.getTime() !== expected.contentUpdatedAt.getTime()
  )
    throw new SharedFileRevisionChangedError()
}
/**
 * Runs one public delivery again from a fresh snapshot when the shared file, or an input it embeds,
 * is rewritten mid-read, as a collaborative save of a file being edited does. Every attempt is a
 * complete read that still refuses mixed revisions, so this only spares the viewer a benign race; a
 * file rewritten on every attempt still refuses. `deliver` must cover the whole delivery, including
 * opening a stream, because a stream rechecks the revision on open. Nothing is reported or audited
 * for a refused attempt.
 */
export async function retryOnSharedFileRevisionChange<T>(deliver: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await deliver()
    } catch (error) {
      if (
        attempt >= MAX_SHARED_FILE_READ_ATTEMPTS ||
        !(asOrchestrationError(error) instanceof SharedFileRevisionChangedError)
      )
        throw error
    }
  }
}
function requirePublicBytes(provenance: WorkspaceFileSecretProvenance) {
  if (
    provenance.status === 'unknown' ||
    (provenance.status === 'exact' && provenance.entries.length > 0)
  )
    throw new OrchestrationError('forbidden', 'File cannot be shared safely')
}
async function admitPublicFiles(tx: DbTransaction, files: readonly WorkspaceFileRow[]) {
  const evidence = await getBoundWorkspaceFileSecretProvenanceByMetadata(tx, files)
  const provenance = mergeWorkspaceFileSecretProvenance(...evidence.values())
  requirePublicBytes(provenance)
  return provenance
}
async function dependencies(
  tx: DbTransaction,
  snapshot: PublicFileShareSnapshot,
  ids: readonly string[]
) {
  if (ids.length > 500)
    throw new OrchestrationError('payload_too_large', 'Too many document inputs')
  if (ids.length === 0) return []
  const rows = await tx
    .select()
    .from(workspaceFiles)
    .where(
      and(
        fileOwnerCondition(snapshot.owner),
        inArray(workspaceFiles.id, [...ids]),
        isNull(workspaceFiles.deletedAt)
      )
    )
    .orderBy(asc(workspaceFiles.id))
    .for('share')
  if (rows.length !== ids.length)
    throw new OrchestrationError('not_found', 'Document input not found')
  await admitPublicFiles(tx, rows)
  return rows
}
/**
 * Audits one delivery of a shared file, or of a document input it embedded. A viewer has no Sim
 * identity to act as, so the actor stays null and the email they proved, if any, is metadata.
 */
function recordPublicShareDownload(input: {
  grant: VerifiedPublicFileShareGrant
  workspaceId: string | null
  organizationId: string | null
  owner: PublicFileShareSnapshot['owner']
  sharedFile: WorkspaceFileRow
  servedFile: WorkspaceFileRow
  operation: PublicFileReadOperation
  bytes: number
  /** The inclusive span a ranged response carried; absent for the whole file. */
  range?: ByteRange
  request?: OrchestrationRequestContext
}) {
  const { servedFile } = input
  const verifiedEmail = publicFileShareGrantEmail(input.grant)
  recordAudit({
    actorId: null,
    workspaceId: input.workspaceId,
    action: AuditAction.FILE_DOWNLOADED,
    resourceType: AuditResourceType.FILE,
    resourceId: servedFile.id,
    resourceName: servedFile.originalName,
    description: `Public share download of "${servedFile.originalName}"`,
    request: input.request,
    metadata: {
      organizationId: input.organizationId,
      operation: input.operation.id,
      sharedDocumentId: input.sharedFile.id,
      sharedByUserId: input.sharedFile.userId,
      access: 'public_share',
      anonymous: !verifiedEmail,
      ...(verifiedEmail ? { verifiedEmail } : {}),
      owner: input.owner,
      bytes: input.bytes,
      ...(input.range ? { range: `${input.range.start}-${input.range.end}` } : {}),
    },
  })
}
async function finish(
  grant: VerifiedPublicFileShareGrant,
  manifest: PublicManifest,
  operation: PublicFileReadOperation,
  buffer: Buffer,
  contentType: string,
  request?: OrchestrationRequestContext,
  servedFile: WorkspaceFileRow = manifest.snapshot.file
) {
  assertKnownSizeWithinLimit(buffer.length, MAX_BUFFERED_TRANSFER_BYTES, 'shared file')
  const result = await withPublicFileShareGrant(grant, operation, async (tx, snapshot) => {
    requireRevision(snapshot.file, manifest.snapshot.file)
    const current = await dependencies(
      tx,
      snapshot,
      manifest.dependencies.map((file) => file.id)
    )
    const expected = new Map(manifest.dependencies.map((file) => [file.id, file]))
    for (const file of current) {
      const prior = expected.get(file.id)
      if (!prior) throw new OrchestrationError('not_found', 'Document input not found')
      requireRevision(file, prior)
    }
    const evidence = await getBoundWorkspaceFileSecretProvenanceByMetadata(tx, [
      snapshot.file,
      ...current,
    ])
    requirePublicBytes(mergeWorkspaceFileSecretProvenance(...evidence.values()))
    return {
      ...present(snapshot),
      buffer,
      contentType,
      servedFileName: servedFile.originalName,
      secretProvenance: mergeWorkspaceFileSecretProvenance(...evidence.values()),
      organizationId: snapshot.organizationId,
    }
  })
  await reportWorkspaceFileDelivery(result.secretProvenance, servedFile.id, {
    inputFileIds: manifest.dependencies.map((file) => file.id),
  })
  recordPublicShareDownload({
    grant,
    workspaceId: manifest.snapshot.workspaceId,
    organizationId: result.organizationId,
    owner: result.owner,
    sharedFile: manifest.snapshot.file,
    servedFile,
    operation,
    bytes: buffer.length,
    request,
  })
  return result
}

/** Metadata is disclosed only after the current token policy has produced a verified bearer grant. */
export function readPublicFileShare({ grant }: PublicReadInput) {
  return withPublicFileShareGrant(grant, publicFileOperations.readMetadata, async (_tx, snapshot) =>
    present(snapshot)
  )
}

/** Checks cached representation availability without rendering or recording a download. */
export async function checkPublicFileShareContent(
  grant: VerifiedPublicFileShareGrant
): Promise<void> {
  const operation = publicFileOperations.readContent
  try {
    const initial = await withPublicFileShareGrant(grant, operation, async (tx, snapshot) => {
      await admitPublicFiles(tx, [snapshot.file])
      return snapshot
    })
    const stored = await headObject(initial.file.key, initial.adapter.storageContext)
    if (!stored) throw new OrchestrationError('not_found', 'File not found')
    // Stored bytes stream at any size; only a representation built from them is held whole.
    const streamed = servesStoredBytes(initial.file.contentType, initial.file.originalName)
    if (!streamed) assertKnownSizeWithinLimit(stored.size, MAX_BUFFERED_TRANSFER_BYTES, 'File')
    const format = streamed ? null : await getE2BDocFormat(initial.file.originalName)
    let inputs: WorkspaceFileRow[] = []
    if (format) {
      const source = await downloadFile({
        key: initial.file.key,
        context: initial.adapter.storageContext,
        maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
      })
      if (!isCompiledDocumentBuffer(initial.file.originalName, source)) {
        const text = source.toString('utf8')
        const ids = [
          ...new Set(
            collectReferencedFileIds(
              text,
              isDocSandboxEnabled
                ? getDocumentSourceLanguage(text, format, initial.file.contentType)
                : 'javascript'
            )
          ),
        ]
        inputs = await withPublicFileShareGrant(grant, operation, async (tx, snapshot) => {
          requireRevision(snapshot.file, initial.file)
          return dependencies(tx, snapshot, ids)
        })
        const artifact = await initial.adapter.readCompiled({
          owner: initial.owner,
          source,
          sourceMime: initial.file.contentType,
          fileName: initial.file.originalName,
          format,
          dependencies: inputs,
        })
        assertKnownSizeWithinLimit(
          artifact.buffer.length,
          MAX_BUFFERED_TRANSFER_BYTES,
          'shared file'
        )
      }
    }
    await withPublicFileShareGrant(grant, operation, async (tx, snapshot) => {
      requireRevision(snapshot.file, initial.file)
      const current = await dependencies(
        tx,
        snapshot,
        inputs.map((file) => file.id)
      )
      await admitPublicFiles(tx, [snapshot.file, ...current])
      for (let index = 0; index < current.length; index++) {
        requireRevision(current[index], inputs[index])
      }
    })
  } catch (error) {
    throw asOrchestrationError(error) ?? error
  }
}

/**
 * A shared file served as its stored bytes, read from storage only as far as a response needs:
 * the whole object, or one inclusive span. The bytes are never held, so a file of any size is
 * served and a byte range is read on its own. Storage is asked for the object first, so a missing
 * object is refused before any header is sent, and every length is measured against the object.
 *
 * `open` rechecks the grant, the revision, and the file's provenance once storage has opened and
 * before the stream is handed out, as a buffered read does after rendering. Each delivered
 * response is reported and audited, with the span it carried.
 */
async function streamSharedFile(
  grant: VerifiedPublicFileShareGrant,
  initial: PublicFileShareSnapshot,
  operation: PublicFileReadOperation,
  request?: OrchestrationRequestContext
) {
  const { file } = initial
  const context = initial.adapter.storageContext
  const stored = await headObject(file.key, context)
  if (!stored) throw new OrchestrationError('not_found', 'File not found')
  const { size } = stored
  return {
    kind: 'stream' as const,
    filename: file.originalName,
    contentType: resolveEffectiveMimeType(undefined, file.originalName),
    size,
    /** A content write uploads under a fresh key and stamps `contentUpdatedAt`. */
    etag: storedObjectEtag([file.key, size, file.contentUpdatedAt.getTime(), stored.version ?? '']),
    async open(range: ByteRange | undefined): Promise<ReadableStream<Uint8Array>> {
      const stream = nodeReadableToWebStream(
        await downloadFileStream({ key: file.key, context, range })
      )
      try {
        const provenance = await withPublicFileShareGrant(
          grant,
          operation,
          async (tx, snapshot) => {
            requireRevision(snapshot.file, file)
            return admitPublicFiles(tx, [snapshot.file])
          }
        )
        await reportWorkspaceFileDelivery(provenance, file.id)
      } catch (error) {
        await stream.cancel(error).catch(() => undefined)
        throw asOrchestrationError(error) ?? error
      }
      recordPublicShareDownload({
        grant,
        workspaceId: initial.workspaceId,
        organizationId: initial.organizationId,
        owner: initial.owner,
        sharedFile: file,
        servedFile: file,
        operation,
        bytes: range ? range.end - range.start + 1 : size,
        range,
        request,
      })
      return stream
    },
  }
}

/**
 * Reads a shared file for delivery. A file served as its stored bytes comes back as a stream of any
 * size (see {@link servesStoredBytes}); a page or generated document is rendered, and a `preview`
 * may be a HEIC transcode sniffed from the bytes, so those are built whole under the buffered
 * ceiling. A public read never executes generated document code; it serves current cached
 * artifacts only.
 */
export async function readPublicFileShareContent({
  grant,
  preview,
  request,
}: PublicReadInput & { preview?: boolean }) {
  const operation = publicFileOperations.readContent
  try {
    const initial = await withPublicFileShareGrant(grant, operation, async (tx, snapshot) => {
      await admitPublicFiles(tx, [snapshot.file])
      return snapshot
    })
    if (!preview && servesStoredBytes(initial.file.contentType, initial.file.originalName)) {
      return await streamSharedFile(grant, initial, operation, request)
    }
    const raw = await downloadFile({
      key: initial.file.key,
      context: initial.adapter.storageContext,
      maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
    })
    const format = await getE2BDocFormat(initial.file.originalName)
    const generated = Boolean(format && !isCompiledDocumentBuffer(initial.file.originalName, raw))
    const source =
      generated ||
      initial.file.contentType === SIM_PAGE_CONTENT_TYPE ||
      initial.file.originalName.toLowerCase().endsWith('.html')
        ? raw.toString('utf8')
        : ''
    const manifest = await withPublicFileShareGrant(
      grant,
      operation,
      async (tx, snapshot): Promise<PublicManifest> => {
        requireRevision(snapshot.file, initial.file)
        const pageHtml =
          (snapshot.file.contentType === SIM_PAGE_CONTENT_TYPE ||
            snapshot.file.originalName.toLowerCase().endsWith('.html')) &&
          isSimPageSource(source)
            ? renderSharedPage(source, snapshot)
            : undefined
        const references = pageHtml ? collectSimPageFileReferences(pageHtml) : []
        if (
          references.some(
            (ref) =>
              ref.projectId &&
              (snapshot.owner.entityType !== 'project' || ref.projectId !== snapshot.owner.entityId)
          )
        )
          throw new OrchestrationError('not_found', 'Document input not found')
        const ids = [
          ...new Set(
            pageHtml
              ? references.map((ref) => ref.fileId)
              : generated && format
                ? collectReferencedFileIds(
                    source,
                    isDocSandboxEnabled
                      ? getDocumentSourceLanguage(source, format, initial.file.contentType)
                      : 'javascript'
                  )
                : []
          ),
        ]
        return { snapshot, pageHtml, dependencies: await dependencies(tx, snapshot, ids) }
      }
    )
    let buffer = raw
    let contentType = resolveEffectiveMimeType(undefined, initial.file.originalName)
    if (manifest.pageHtml) {
      const byId = new Map(manifest.dependencies.map((file) => [file.id, file]))
      const page = await inlineSimPageImages(
        manifest.pageHtml,
        async ({ fileId }, maxBytes) => {
          const file = byId.get(fileId)
          if (!file) throw new OrchestrationError('not_found', 'Document input not found')
          const bytes = await downloadFile({
            key: file.key,
            context: initial.adapter.storageContext,
            maxBytes,
          })
          const mime = sniffImageContentType(bytes)
          if (!mime) throw new OrchestrationError('not_found', 'Embedded image not found')
          return { bytes, contentType: mime, identity: file.id }
        },
        { strict: true }
      )
      buffer = Buffer.from(page.html)
      contentType = 'text/html'
    } else if (generated && format) {
      ;({ buffer, contentType } = await initial.adapter.readCompiled({
        owner: initial.owner,
        source: raw,
        sourceMime: initial.file.contentType,
        fileName: initial.file.originalName,
        format,
        dependencies: manifest.dependencies,
      }))
    } else if (preview) {
      const image = await resolveServableImageBytes(raw, initial.file.key, { owner: initial.owner })
      if (image) ({ buffer, contentType } = image)
    }
    return {
      kind: 'buffer' as const,
      ...(await finish(grant, manifest, operation, buffer, contentType, request)),
    }
  } catch (error) {
    throw asOrchestrationError(error) ?? error
  }
}

/** A share grants only current image embeds in its own document and canonical owner. */
export async function readPublicFileShareInline({
  grant,
  fileId,
  key,
  request,
}: PublicReadInput & { fileId?: string; key?: string }) {
  const operation = publicFileOperations.readInline
  try {
    if (Boolean(fileId) === Boolean(key))
      throw new OrchestrationError('validation', 'Select one image reference')
    const initial = await withPublicFileShareGrant(grant, operation, async (tx, snapshot) => {
      await admitPublicFiles(tx, [snapshot.file])
      return snapshot
    })
    const raw = await downloadFile({
      key: initial.file.key,
      context: initial.adapter.storageContext,
      maxBytes: 10 * 1024 * 1024,
    }).catch((error: unknown) => {
      if (isPayloadSizeLimitError(error))
        throw new OrchestrationError('not_found', 'Embedded image not found')
      throw error
    })
    const source = raw.toString('utf8')
    const manifest = await withPublicFileShareGrant(
      grant,
      operation,
      async (tx, snapshot): Promise<PublicManifest> => {
        requireRevision(snapshot.file, initial.file)
        const pageHtml = isSimPageSource(source) ? renderSharedPage(source, snapshot) : undefined
        const reference = fileId ? { fileId } : key ? { key } : null
        const references = pageHtml ? collectSimPageFileReferences(pageHtml) : []
        const embedded =
          reference &&
          (pageHtml
            ? references.some(
                (ref) =>
                  ref.fileId === fileId &&
                  (!ref.projectId ||
                    (snapshot.owner.entityType === 'project' &&
                      ref.projectId === snapshot.owner.entityId))
              )
            : hasEmbeddedFileRef(
                source,
                reference,
                snapshot.owner,
                embedScanFormat(
                  resolveEffectiveMimeType(snapshot.file.contentType, snapshot.file.originalName)
                )
              ))
        if (!embedded) throw new OrchestrationError('not_found', 'Embedded image not found')
        const [file] = await tx
          .select()
          .from(workspaceFiles)
          .where(
            and(
              fileOwnerCondition(snapshot.owner),
              isNull(workspaceFiles.deletedAt),
              fileId ? eq(workspaceFiles.id, fileId) : eq(workspaceFiles.key, key ?? '')
            )
          )
          .for('share')
        if (!file) throw new OrchestrationError('not_found', 'Embedded image not found')
        await admitPublicFiles(tx, [snapshot.file, file])
        return { snapshot, dependencies: [file] }
      }
    )
    const target = manifest.dependencies[0]
    if (!target) throw new OrchestrationError('not_found', 'Embedded image not found')
    const buffer = await downloadFile({
      key: target.key,
      context: initial.adapter.storageContext,
      maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
    })
    const contentType = sniffImageContentType(buffer)
    if (!contentType) throw new OrchestrationError('not_found', 'Embedded image not found')
    return await finish(grant, manifest, operation, buffer, contentType, request, target)
  } catch (error) {
    throw asOrchestrationError(error) ?? error
  }
}
