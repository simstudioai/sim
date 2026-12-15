import { normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import { GleanGoneError, GleanToolError, GleanUnreadableError } from '@/lib/glean/errors'
import { type GleanMcp, type GleanToolAnswer, parseGleanAnswer } from '@/lib/glean/mcp'
import type { GleanSearchResult } from '@/lib/glean/search-results'
import { GLEAN_MAX_FILE_BYTES } from '@/lib/glean/transport'
import type { GleanFile, GleanOwner } from '@/lib/glean/types'

/**
 * The types Glean's tools document as text. Any other is a file, and its text alone would be a
 * silent loss of the file.
 */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'paper',
  'html_code',
  'message',
  'email',
  'scribe',
  'podcast',
])

function isTextType(type: string | undefined): boolean {
  return type !== undefined && TEXT_TYPES.has(type.toLowerCase())
}

const ARTIFACT_ID = /^[\w-]+$/
const ARTIFACT_PATH = /^\/library\/([\w-]+)\/?$/

const personSchema = z.object({ email: z.string().optional(), name: z.string().optional() })
const dateSchema = z.iso.datetime({ offset: true }).transform((value) => new Date(value))

const versionsSchema = z.object({
  versions: z
    .array(
      z.object({
        version: z.number(),
        createdAt: dateSchema.optional(),
        createdBy: personSchema.optional(),
        contentSize: z.number().optional(),
      })
    )
    .min(1),
})

/** Not seen yet, only described by the tool itself, so each field is used only when it is there. */
const versionSchema = z.object({
  content: z.string().optional(),
  files: z.array(z.looseObject({ uri: z.string().optional() })).optional(),
  artifactType: z.string().optional(),
  docType: z.string().optional(),
})

export const gleanDocumentsSchema = z.object({
  documents: z.array(
    z.object({
      url: z.string().optional(),
      artifactId: z.string().optional(),
      docType: z.string().optional(),
      snippets: z.array(z.string()).optional(),
      problemType: z.string().optional(),
      attachments: z.array(z.looseObject({ fileId: z.string().optional() })).optional(),
    })
  ),
})

export interface GleanArtifactLocation {
  artifactId: string
  /** A page of the tenant's Glean, which tells where its artifacts are read. */
  sourceUrl?: string
  /** Its type, where the caller knows it. */
  type?: string
}

interface GleanArtifactFacts {
  /** Lower case, as in `paper`; absent when Glean gave none. */
  type?: string
  createdAt?: Date
  /** Whoever made its first version. */
  owner?: GleanOwner
}

/** An artifact in full: its text, or its file. */
export type GleanArtifact = GleanArtifactFacts &
  ({ body: string; file?: undefined } | { body?: undefined; file: GleanFile })

/** @throws {GleanUnreadableError} If the link is not to an artifact, which leaves it without an ID. */
export function gleanArtifactIdOf(result: GleanSearchResult): string {
  const path = URL.canParse(result.link) ? new URL(result.link).pathname : ''
  const id = ARTIFACT_PATH.exec(path)?.[1]
  if (!id) throw new GleanUnreadableError('unexpected_shape', 'search: link')
  return id
}

/** Glean's MCP tools name people by email and never by ID, so the email is the person's ID here. */
export function gleanPersonIdOf(email: string): string {
  return normalizeEmail(email)
}

function ownerOf(person: z.infer<typeof personSchema> | undefined): GleanOwner | undefined {
  if (!person?.email) return undefined
  return {
    gleanPersonId: gleanPersonIdOf(person.email),
    email: person.email,
    name: person.name,
  }
}

/**
 * For what an item can do without. A refusal leaves it out, and so does a tool that failed every
 * time it was tried, which would otherwise keep the rest of the item from ever coming over.
 * Throttling, outages and a lost sign-in are still thrown.
 */
export async function unlessWithheld<T>(
  read: () => Promise<T>
): Promise<{ value: T; failure?: undefined } | { value?: undefined; failure: Error }> {
  try {
    return { value: await read() }
  } catch (error) {
    const withheld =
      (error instanceof GleanToolError && error.category !== 'rate_limit') ||
      (error instanceof GleanUnreadableError && error.reason !== 'too_large')
    if (withheld) return { failure: error }
    throw error
  }
}

/**
 * For what would leave an item wrong if it went missing unnoticed, such as its full text: only a
 * refusal leaves it out, and a tool that failed is thrown so the item is tried again.
 */
async function unlessRefused<T>(read: () => Promise<T>) {
  const result = await unlessWithheld(read)
  if (result.failure instanceof GleanToolError) throw result.failure
  return result
}

async function readDocument(mcp: GleanMcp, { artifactId, sourceUrl }: GleanArtifactLocation) {
  if (!sourceUrl || !URL.canParse(sourceUrl)) {
    throw new GleanUnreadableError('unexpected_shape', 'search: link')
  }
  const url = new URL(`/library/${artifactId}`, sourceUrl).href
  const { documents } = parseGleanAnswer(
    'read_document',
    gleanDocumentsSchema,
    await mcp.call('read_document', { urls: [url] })
  )
  const [document] = documents
  if (documents.length !== 1) {
    throw new GleanUnreadableError('unexpected_shape', 'read_document: documents')
  }
  if (document.problemType) {
    if (/NOT_FOUND|DELETED/i.test(document.problemType)) throw new GleanGoneError()
    throw new GleanToolError('read_document', 'provider_unavailable')
  }
  if (document.artifactId && document.artifactId !== artifactId) {
    throw new GleanUnreadableError('unexpected_shape', 'read_document: artifactId')
  }
  return document
}

function fileUrisOf(artifactId: string, answer: GleanToolAnswer, files: { uri?: string }[]) {
  const prefix = `glean://artifact/${artifactId}/file/`
  return new Set(
    [...answer.links, ...files].flatMap(({ uri }) => (uri?.startsWith(prefix) ? [uri] : []))
  )
}

/**
 * Reads the latest version of an artifact in full, as text or as the file it is.
 *
 * `get_artifact_version` is the only tool that promises the whole text and the only way to a file.
 * Without it, text still comes from `read_document`, and a file is refused by name.
 */
export async function readGleanArtifact(
  mcp: GleanMcp,
  location: GleanArtifactLocation
): Promise<GleanArtifact> {
  const { artifactId } = location
  if (!ARTIFACT_ID.test(artifactId)) {
    throw new GleanUnreadableError('unexpected_shape', 'search: link')
  }
  const history = await unlessRefused(async () =>
    parseGleanAnswer(
      'list_artifact_versions',
      versionsSchema,
      await mcp.call('list_artifact_versions', { artifact_id: artifactId })
    )
  )
  const versions = [...(history.value?.versions ?? [])].sort((a, b) => a.version - b.version)
  const latest = versions.at(-1)
  const current = latest
    ? await unlessRefused(async () => {
        const answer = await mcp.call('get_artifact_version', {
          artifact_id: artifactId,
          version: latest.version,
        })
        const fields = parseGleanAnswer('get_artifact_version', versionSchema, answer)
        const uris = fileUrisOf(artifactId, answer, fields.files ?? [])
        return { ...fields, uris, links: answer.links }
      })
    : undefined
  const version = current?.value

  const facts = (type: string | undefined): GleanArtifactFacts => ({
    type: type?.toLowerCase(),
    createdAt: versions[0]?.createdAt,
    owner: ownerOf(versions[0]?.createdBy),
  })
  const versionType = version?.artifactType ?? version?.docType ?? location.type
  const type =
    version &&
    (versionType ?? (await unlessWithheld(() => readDocument(mcp, location))).value?.docType)
  // Empty text beside a file says nothing; empty text alone is an empty document.
  const isWhole = version?.content !== '' || version.uris.size === 0
  if (version?.content !== undefined && isTextType(type) && isWhole) {
    return { ...facts(type), body: version.content }
  }
  if (version && version.uris.size > 0) {
    const [uri] = version.uris
    if (version.uris.size > 1) {
      throw new GleanUnreadableError(
        'unexpected_shape',
        `get_artifact_version: ${version.uris.size} files where one was expected`
      )
    }
    const link = version.links.find((candidate) => candidate.uri === uri)
    if (link?.size !== undefined && link.size > GLEAN_MAX_FILE_BYTES) {
      throw new GleanUnreadableError('too_large', 'The file is over the size limit')
    }
    const { bytes, mimeType } = await mcp.readResource(uri)
    return { ...facts(type), file: { bytes, mimeType, fileName: link?.name ?? artifactId } }
  }

  const document = await readDocument(mcp, location)
  const documentType = document.docType ?? versionType
  if (!isTextType(documentType)) {
    const failure = history.failure ?? current?.failure
    if (failure) throw failure
    throw new GleanUnreadableError(
      'toolset_disabled',
      `Glean's MCP server did not give the file of this ${documentType?.toLowerCase() ?? 'artifact'}`
    )
  }
  if (version?.content !== undefined) return { ...facts(documentType), body: version.content }
  const { snippets = [] } = document
  if (snippets.length === 0 && latest?.contentSize === 0)
    return { ...facts(documentType), body: '' }
  if (snippets.length !== 1) {
    throw new GleanUnreadableError('unexpected_shape', 'read_document: snippets')
  }
  return { ...facts(documentType), body: snippets[0] }
}
