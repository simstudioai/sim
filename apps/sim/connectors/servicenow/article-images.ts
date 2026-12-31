import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { toStringOrNull } from '@sim/utils/coerce'
import { toError } from '@sim/utils/errors'
import { isRecordLike, omit, toRecord } from '@sim/utils/object'
import * as cheerio from 'cheerio'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import {
  IMAGE_EXTRACTION_REPRESENTATION_VERSION,
  SEMANTIC_IMAGE_MIN_BYTES,
  semanticImageMimeType,
} from '@/lib/knowledge/documents/image-extraction-policy'
import { fetchWithRetry } from '@/lib/knowledge/documents/secure-fetch.server'
import { isRateLimitError } from '@/lib/knowledge/documents/utils'
import { listingFailuresSchema } from '@/connectors/listing-failures'
import { ConnectorSourceError } from '@/connectors/source-error'
import type { ExternalDocument, ExternalListingFailures } from '@/connectors/types'
import {
  CONNECTOR_MAX_FILE_BYTES,
  markSkipped,
  readBodyWithLimit,
  sizeLimitSkipReason,
  stubOrSkipBySize,
} from '@/connectors/utils'

const logger = createLogger('ServiceNowArticleImages')

/** 100 `sys_id`s keep the lookup URL under 4 KB. */
const ATTACHMENTS_PER_REQUEST = 100

/** Failed lookups after which a listing goes on without images; the next sync tries again. */
const MAX_FAILED_LOOKUPS = 3

/** A lookup of 100 attachments is about 100 KB. */
const MAX_METADATA_BYTES = 2 * 1024 * 1024

const IMAGE_ID_PATTERN = /^image:([a-f0-9]{32}):([a-f0-9]{32})$/i

/** The link ServiceNow's editor writes for an image placed in an article. */
const ATTACHMENT_LINK_PATTERN =
  /(?:^|\/)sys_attachment\.do\?(?:[^#]*&)?sys_id=([a-f0-9]{32})(?![a-f0-9])/i

/**
 * Knowledge articles and the template tables that extend them; not the other `kb_` tables
 * (feedback, submissions, categories). `ZZ_YY` marks a file that ServiceNow hides from its
 * record's attachment list.
 */
const KNOWLEDGE_ARTICLE_TABLE_PATTERN = /^(?:ZZ_YY)?kb_(?:knowledge|template_\w+)$/

interface ServiceNowInstance {
  instanceUrl: string
  authHeader: string
}

export interface ListedRecord {
  /** The record's own document; an article's images carry its title, link and tags. */
  document: ExternalDocument
  /** An article's body as ServiceNow stores it, empty for an incident. */
  html: string
}

interface ArticleImage {
  id: string
  /** The table and record the file is attached to. */
  table: string
  recordId: string
  fileName: string
  mimeType: string
  size?: number
  updatedOn?: string
  /** Identifies the bytes: ServiceNow's SHA-256 of the file, which outlives edits to its record. */
  contentVersion: string
}

/** The article and attachment an image document stands for, or null for any other identity. */
export function parseArticleImageId(
  externalId: string
): { articleId: string; attachmentId: string } | null {
  const match = IMAGE_ID_PATTERN.exec(externalId)
  return match ? { articleId: match[1], attachmentId: match[2] } : null
}

/**
 * The attachments a body shows as images, each once. Only their ids are taken from the
 * links, never a host, so nothing is ever requested from outside the instance. The body
 * is parsed because ServiceNow stores these links escaped (`?sys_id&#61;…`).
 */
function shownAttachmentIds(html: string): string[] {
  const $ = cheerio.load(html)
  const ids = new Set<string>()
  for (const image of $('img').toArray()) {
    const id = ATTACHMENT_LINK_PATTERN.exec($(image).attr('src') ?? '')?.[1]
    if (id) ids.add(id.toLowerCase())
  }
  return [...ids]
}

/**
 * Whether the file belongs to the article or to another knowledge article. An author can
 * link a file of any record whose id they know, and the connector's account may open it
 * when the article's readers may not.
 */
function isKnowledgeImage(image: ArticleImage, article: ExternalDocument): boolean {
  return image.recordId === article.externalId || KNOWLEDGE_ARTICLE_TABLE_PATTERN.test(image.table)
}

/** Reads one attachment record, or null when it is not an image the extractor can read. */
function toArticleImage(value: unknown): ArticleImage | null {
  if (!isRecordLike(value)) return null
  const id = toStringOrNull(value.sys_id)
  const mimeType = semanticImageMimeType(toStringOrNull(value.content_type) ?? undefined)
  if (!id || !mimeType) return null
  const sizeBytes = toStringOrNull(value.size_bytes)
  const size = Number(sizeBytes)
  const updatedOn = toStringOrNull(value.sys_updated_on) || undefined
  return {
    id,
    table: toStringOrNull(value.table_name) ?? '',
    recordId: toStringOrNull(value.table_sys_id) ?? '',
    fileName: toStringOrNull(value.file_name) || id,
    mimeType,
    size: size > 0 ? size : undefined,
    updatedOn,
    contentVersion: toStringOrNull(value.hash) || `${updatedOn ?? ''}:${sizeBytes ?? ''}`,
  }
}

/**
 * An image's hash names what was read (the bytes, the title and the extraction contract)
 * and the link and tags it takes from its article. A listed and a read image differ in
 * kind so {@link matchArticleImageHash} can tell them apart.
 */
const IMAGE_HASH_PATTERN = /^servicenow-image:(listed|read):([a-f0-9]{64}:[^:]+):([a-f0-9]{64})$/

/**
 * A new link or tag makes an image `stale` in the listing, so it is fetched again; the
 * fetched image is then `equivalent`, which saves both without paying for another
 * extraction. Other documents compare by equality.
 */
export function matchArticleImageHash(
  candidate: string,
  stored: string
): 'current' | 'equivalent' | 'stale' {
  const next = IMAGE_HASH_PATTERN.exec(candidate)
  const previous = IMAGE_HASH_PATTERN.exec(stored)
  /** Only a read image holds extracted text that a later hash can stand for. */
  if (!next || previous?.[1] !== 'read' || next[2] !== previous[2]) return 'stale'
  if (next[3] === previous[3]) return 'current'
  return next[1] === 'read' ? 'equivalent' : 'stale'
}

function imageStub(
  kind: 'listed' | 'read',
  article: ExternalDocument,
  image: ArticleImage
): ExternalDocument {
  /** Pasted images nearly all share one file name, so the article says what the image is about. */
  const title = `${article.title} - ${image.fileName}`
  const content = sha256Hex(JSON.stringify([image.contentVersion, title]))
  /** The image has its own date, so an edit to the article's text leaves it alone. */
  const details = omit({ ...article.metadata }, ['lastUpdated'])
  const carried = sha256Hex(JSON.stringify([article.sourceUrl, details]))
  return {
    externalId: `image:${article.externalId}:${image.id}`,
    title,
    content: '',
    contentDeferred: true,
    mimeType: image.mimeType,
    sourceUrl: article.sourceUrl,
    contentHash: `servicenow-image:${kind}:${content}:${IMAGE_EXTRACTION_REPRESENTATION_VERSION}:${carried}`,
    metadata: { ...details, lastUpdated: image.updatedOn, fileSize: image.size },
  }
}

/**
 * Calls the ServiceNow Attachment API. A redirect is returned, not followed, so the
 * credentials never leave the instance.
 */
function requestAttachments(
  { instanceUrl, authHeader }: ServiceNowInstance,
  path: string,
  accept = 'application/json'
): Promise<Response> {
  return fetchWithRetry(`${instanceUrl}/api/now/attachment${path}`, {
    headers: { Authorization: authHeader, Accept: accept },
    redirect: 'manual',
  })
}

async function attachmentError(response: Response): Promise<ConnectorSourceError> {
  await response.body?.cancel().catch(() => undefined)
  return new ConnectorSourceError(
    `Failed to read ServiceNow attachment: ${response.status}`,
    response.status
  )
}

/** The readable images among the given attachments, by id. */
async function lookUpImages(
  instance: ServiceNowInstance,
  attachmentIds: string[]
): Promise<Map<string, ArticleImage>> {
  const params = new URLSearchParams({
    sysparm_query: `sys_idIN${attachmentIds.join(',')}`,
    sysparm_limit: String(attachmentIds.length),
  })
  const response = await requestAttachments(instance, `?${params}`)
  if (!response.ok) throw await attachmentError(response)
  const { result, error } = toRecord(
    await readResponseJsonWithLimit(response, {
      maxBytes: MAX_METADATA_BYTES,
      label: 'ServiceNow attachment metadata',
    })
  )
  /** A query ServiceNow cancels is answered with 200, an `error` and the rows it had so far. */
  if (error || !Array.isArray(result)) {
    throw new Error('ServiceNow returned an incomplete attachment listing')
  }
  const images = new Map<string, ArticleImage>()
  for (const value of result) {
    const image = toArticleImage(value)
    if (image) images.set(image.id, image)
  }
  return images
}

/** The HTTP status a failed lookup reports; a timeout or a malformed body has none. */
function lookupStatus(error: unknown): number | undefined {
  return error instanceof Error && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined
}

/**
 * Lists the images the given articles show, each as a document of its article. A failed
 * lookup leaves the rest of the page's images out and is reported in `listingFailures`,
 * which keeps their indexed copies: articles still sync for an account that cannot read
 * attachments. An attachment missing from a successful answer is deleted or hidden from
 * the account, as an unlisted article is.
 *
 * Failures are a running total, so the caller saves them as `imageFailures` in the
 * page's `listingState` for the next page to add to.
 */
export async function listArticleImages(
  instance: ServiceNowInstance,
  articles: ListedRecord[],
  syncContext?: Record<string, unknown>
): Promise<{ documents: ExternalDocument[]; listingFailures?: ExternalListingFailures }> {
  const previous = listingFailuresSchema.safeParse(
    toRecord(syncContext?.listingState).imageFailures
  ).data
  if (previous && previous.count >= MAX_FAILED_LOOKUPS) {
    return { documents: [], listingFailures: previous }
  }

  const shown = articles.map(({ document, html }) => ({
    document,
    attachmentIds: shownAttachmentIds(html),
  }))
  const attachmentIds = [...new Set(shown.flatMap((article) => article.attachmentIds))]
  const images = new Map<string, ArticleImage>()
  let listingFailures: ExternalListingFailures | undefined = previous

  for (let offset = 0; offset < attachmentIds.length; offset += ATTACHMENTS_PER_REQUEST) {
    const batch = attachmentIds.slice(offset, offset + ATTACHMENTS_PER_REQUEST)
    try {
      for (const [id, image] of await lookUpImages(instance, batch)) images.set(id, image)
    } catch (error) {
      /** A rate limit is the whole instance's, so the sync backs off instead. */
      if (isRateLimitError(error)) throw error
      const status = lookupStatus(error)
      logger.warn('ServiceNow attachment lookup failed; keeping indexed images', {
        status,
        error: toError(error).message,
      })
      const denied = status === 401 || status === 403
      listingFailures = {
        count: (previous?.count ?? 0) + 1,
        samples: previous?.samples ?? [
          {
            scope: 'article images',
            operation: 'servicenow.attachments.list',
            status,
            reasons: [denied ? 'attachment_access_denied' : 'attachment_listing_unavailable'],
          },
        ],
      }
      break
    }
  }

  const documents = shown.flatMap((article) =>
    article.attachmentIds.flatMap((id) => {
      const image = images.get(id)
      if (!image || !isKnowledgeImage(image, article.document)) return []
      if (image.size !== undefined && image.size < SEMANTIC_IMAGE_MIN_BYTES) return []
      const stub = imageStub('listed', article.document, image)
      return [stubOrSkipBySize(stub, image.size, CONNECTOR_MAX_FILE_BYTES)]
    })
  )
  logger.info('Listed ServiceNow article images', {
    shown: attachmentIds.length,
    listed: documents.length,
  })
  return { documents, listingFailures }
}

/** Downloads the original of one listed image for the image extractor; null when it is gone. */
export async function getArticleImage(
  instance: ServiceNowInstance,
  article: ExternalDocument,
  attachmentId: string
): Promise<ExternalDocument | null> {
  const image = (await lookUpImages(instance, [attachmentId])).get(attachmentId)
  if (!image || !isKnowledgeImage(image, article)) return null

  const stub = imageStub('read', article, image)
  const file = await requestAttachments(instance, `/${attachmentId}/file`, '*/*')
  if (file.status === 404) return null
  if (!file.ok) throw await attachmentError(file)
  const bytes = await readBodyWithLimit(file, CONNECTOR_MAX_FILE_BYTES)
  if (!bytes) return markSkipped(stub, sizeLimitSkipReason(CONNECTOR_MAX_FILE_BYTES))
  if (bytes.length === 0) {
    return {
      ...markSkipped(stub, 'Image file is empty'),
      skippedExistingDisposition: 'replace',
    }
  }
  return {
    ...stub,
    contentDeferred: false,
    sourceFile: { bytes, fileName: image.fileName, mimeType: image.mimeType },
  }
}
