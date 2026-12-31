import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { sha256Hex } from '@sim/security/hash'
import { recordContentUse } from '@/lib/content-use/record'
import { requireAdmittedContent } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { hashDurableSecretProvenanceValue } from '@/lib/execution/durable-secret-provenance'
import { decodeDataUriWithinLimit } from '@/lib/file-parsers/data-uri'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveCanonicalActiveKnowledgeDocumentContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { recordDocumentFileSha256 } from '@/lib/knowledge/documents/service'
import {
  createKnowledgeDocumentSourceValue,
  loadKnowledgeDocumentDurableSecretProvenance,
} from '@/lib/knowledge/secret-provenance'
import { isObjectNotFoundError } from '@/lib/uploads/core/errors'
import { downloadFile } from '@/lib/uploads/core/storage-service'
import { MAX_KNOWLEDGE_DOCUMENT_FILE_SIZE } from '@/lib/uploads/shared/types'
import { MAX_TEXT_EXTRACTION_BYTES } from '@/lib/uploads/utils/file'

export interface ReadOriginalKnowledgeDocumentInput {
  knowledgeBaseId: string
  documentId: string
  assertedWorkspaceId: string
  /**
   * Largest original the read accepts. Defaults to the text-extraction cap, for a caller that
   * parses the bytes; a raw download raises it up to the stored-document limit.
   */
  maxBytes?: number
  /** False for a read that only hashes the bytes, which is not a use of the document. */
  recordUse?: boolean
  /** True when the bytes are handed to the caller as a file, which the audit log records. */
  download?: boolean
  signal?: AbortSignal
}

/**
 * Reads one authorized original without requiring indexing, fetching URLs, or creating a file,
 * with the SHA-256 of its bytes. An older document's first read records that hash on the
 * document (idempotent metadata, like a key a source read allocates), so later reads that only
 * need the hash skip the download.
 */
export const readOriginalKnowledgeDocument = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.readDocument,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: ReadOriginalKnowledgeDocumentInput
  }) => resolveCanonicalActiveKnowledgeDocumentContext(input, principal),
  async execute({ input, context, principal }) {
    const maxBytes = input.maxBytes ?? MAX_TEXT_EXTRACTION_BYTES
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > MAX_KNOWLEDGE_DOCUMENT_FILE_SIZE
    )
      throw new OrchestrationError('validation', 'Invalid document read byte limit')
    input.signal?.throwIfAborted()
    const doc = context.document
    const metadata = {
      documentId: doc.id,
      knowledgeBaseId: context.knowledgeBaseId,
      name: doc.filename,
      contentType: doc.mimeType,
      processingStatus: doc.processingStatus,
      indexReady: doc.enabled && doc.processingStatus === 'completed',
    }
    if (doc.fileSize > maxBytes)
      throw new OrchestrationError(
        'payload_too_large',
        'Document exceeds the source read byte limit'
      )
    const snapshot = await loadKnowledgeDocumentDurableSecretProvenance(doc.id)
    const provenance =
      snapshot.storageKey === doc.storageKey &&
      hashDurableSecretProvenanceValue(snapshot.source) ===
        hashDurableSecretProvenanceValue(createKnowledgeDocumentSourceValue(doc))
        ? snapshot.provenance
        : ({ status: 'unknown' } as const)
    await requireAdmittedContent(principal, {
      kind: 'knowledge-document',
      id: doc.id,
      provenance,
      view: 'complete',
    })
    /** A visual of these bytes would show what text redaction hides. */
    const hasRecordedSecrets = provenance.status === 'exact' && provenance.entries.length > 0
    const unavailable = {
      ...metadata,
      sourceAvailable: false as const,
      buffer: undefined,
      hasRecordedSecrets,
    }
    if (!doc.storageKey && !doc.fileUrl.startsWith('data:')) return unavailable
    let buffer: Buffer
    try {
      buffer = doc.storageKey
        ? await downloadFile({
            key: doc.storageKey,
            context: 'knowledge-base',
            maxBytes,
            signal: input.signal,
          })
        : decodeDataUriWithinLimit(doc.fileUrl, maxBytes).buffer
    } catch (error) {
      input.signal?.throwIfAborted()
      if (
        isObjectNotFoundError(error) ||
        (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      )
        return unavailable
      throw error
    }
    input.signal?.throwIfAborted()
    const sha256 = doc.fileSha256 ?? sha256Hex(buffer)
    if (doc.fileSha256 === null && doc.storageKey) {
      await recordDocumentFileSha256(doc.id, doc.storageKey, sha256)
    }
    return { ...metadata, sourceAvailable: true as const, buffer, sha256, hasRecordedSecrets }
  },
  projectAudit({ input, result }) {
    if (!input.download || !result.sourceAvailable) return []
    return {
      action: AuditAction.DOCUMENT_DOWNLOADED,
      resourceType: AuditResourceType.DOCUMENT,
      resourceId: result.documentId,
      resourceName: result.name,
      description: `Downloaded document "${result.name}"`,
      metadata: {
        knowledgeBaseId: result.knowledgeBaseId,
        bytes: result.buffer.byteLength,
      },
    }
  },
  afterSuccess: ({ input, result }) => {
    if (result.sourceAvailable && input.recordUse !== false)
      recordContentUse({ documentIds: [result.documentId] })
  },
})
