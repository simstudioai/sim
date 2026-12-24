import { createLogger } from '@sim/logger'
import { normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import { type GleanArtifactFiles, readGleanArtifactFiles } from '@/lib/glean/artifact-files'
import {
  GleanGoneError,
  GleanToolError,
  GleanUnreadableError,
  unlessRefused,
  unlessWithheld,
} from '@/lib/glean/errors'
import { type GleanMcp, type GleanToolAnswer, parseGleanAnswer } from '@/lib/glean/mcp'
import type { GleanSearchResult } from '@/lib/glean/search-results'
import type { GleanOwner } from '@/lib/glean/types'

const logger = createLogger('GleanArtifacts')

/**
 * The types Glean's tools document as text. Any other is a file, and its text alone would be a
 * silent loss of the file.
 */
const TEXT_TYPES: ReadonlySet<string | undefined> = new Set([
  'paper',
  'html_code',
  'message',
  'email',
  'scribe',
  'podcast',
])

/**
 * A page's size is its title's, 20 more, and with any text that text's and 2 more. So this is less
 * than a page with a single letter has, and losing a short note is worse than refusing a page.
 */
const EMPTY_PAGE_OVERHEAD = 21

const ARTIFACT_ID = /^[\w-]+$/
const ARTIFACT_PATH = /^\/library\/([\w-]+)\/?$/

const personSchema = z.object({ email: z.string().optional(), name: z.string().optional() })
/** Glean writes a type in either case. */
const typeSchema = z.string().toLowerCase()
const dateSchema = z.iso.datetime({ offset: true }).transform((value) => new Date(value))

const versionsSchema = z.object({
  versions: z
    .array(
      z.object({
        version: z.number(),
        createdAt: dateSchema.optional(),
        updatedAt: dateSchema.optional(),
        createdBy: personSchema.optional(),
        contentSize: z.number().optional(),
        /** Whether it was changed after it was saved. */
        hasInPlaceUpdates: z.boolean().optional(),
      })
    )
    .min(1),
})

const versionSchema = z.object({
  artifactId: z.string(),
  type: typeSchema.optional(),
  name: z.string().optional(),
  files: z.array(z.looseObject({ uri: z.string().optional() })).optional(),
  /** Why Glean left `files` out, as it does where the server has MCP resources turned off. */
  filesNote: z.string().optional(),
})

export type GleanArtifactVersion = z.infer<typeof versionsSchema>['versions'][number]

export const gleanDocumentsSchema = z.object({
  documents: z.array(
    z.object({
      url: z.string().optional(),
      artifactId: z.string().optional(),
      docType: typeSchema.optional(),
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
  /** Its history, where the caller has read it. */
  versions?: GleanArtifactVersion[]
}

interface GleanArtifactFacts {
  /** Lower case, as in `paper`; absent when Glean gave none. */
  type?: string
  createdAt?: Date
  /** Whoever made its first version. */
  owner?: GleanOwner
}

/** An artifact in full: its text, or its files. */
export type GleanArtifact = GleanArtifactFacts &
  ({ body: string; file?: undefined } | ({ body?: undefined } & GleanArtifactFiles))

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
  return { email: person.email, name: person.name }
}

/** A problem Glean names by code, as `DOC_FETCH_BY_ID_FAILED`; anything else may be text. */
const PROBLEM_CODE = /^[A-Z][A-Z0-9_]{0,63}$/

/** What may be logged of a page's problem: its code, so that one never seen before is noticed. */
export function documentProblemForLog(problemType: string): string {
  return PROBLEM_CODE.test(problemType) ? problemType : 'not_a_code'
}

/**
 * Whether `read_document` says it no longer has the item, rather than that it failed. Glean cannot
 * fetch a chat or transcript that its retention settings deleted, though search still lists it.
 */
export const isGoneProblem = (problemType: string) =>
  /NOT_FOUND|DELETED|DOC_FETCH_BY_ID_FAILED/i.test(problemType)

/** Whether `read_document` says it has no text for the item, as it does until it has indexed it. */
export const isUnindexedProblem = (problemType: string) => /NO_INDEXED_CONTENT/i.test(problemType)

/** Whether `read_document` would say the same of the item if asked again. */
export const isLastingProblem = (problemType: string) =>
  isGoneProblem(problemType) || /DENIED|FORBIDDEN|PERMISSION|UNAUTHORIZED/i.test(problemType)

/**
 * What Glean gives of one of its pages.
 *
 * @throws {GleanGoneError} If Glean no longer has it.
 */
export async function readGleanPage(mcp: GleanMcp, url: string | undefined) {
  if (!url || !URL.canParse(url)) {
    throw new GleanUnreadableError('unexpected_shape', 'search: link')
  }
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
    if (isGoneProblem(document.problemType)) throw new GleanGoneError()
    if (isLastingProblem(document.problemType)) {
      throw new GleanUnreadableError('missing_scope', 'read_document: Glean refused this page')
    }
    logger.warn('Glean gave a problem in place of a page', {
      problemType: documentProblemForLog(document.problemType),
    })
    throw new GleanToolError('read_document', 'provider_unavailable')
  }
  return document
}

async function readDocument(mcp: GleanMcp, { artifactId, sourceUrl }: GleanArtifactLocation) {
  const url = URL.parse(`/library/${artifactId}`, sourceUrl)?.href
  const document = await readGleanPage(mcp, url)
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
 * An artifact's versions, oldest first: their dates, sizes and makers, and none of its content.
 *
 * @throws {GleanGoneError} If Glean no longer has it.
 */
export async function readGleanArtifactHistory(mcp: GleanMcp, artifactId: string) {
  const { versions } = parseGleanAnswer(
    'list_artifact_versions',
    versionsSchema,
    await mcp.call('list_artifact_versions', { artifact_id: artifactId }, { looksUpItem: true })
  )
  return [...versions].sort((a, b) => a.version - b.version)
}

/**
 * Reads one version: the text as it is, then a rule, then the fields. Text can hold rules of its
 * own, so the last one counts, and what follows it has to be about this artifact. An empty page has
 * the fields alone, which says nothing about one whose size shows that it has text.
 */
async function readVersion(
  mcp: GleanMcp,
  artifactId: string,
  { version, contentSize }: GleanArtifactVersion
) {
  const answer = await mcp.call('get_artifact_version', { artifact_id: artifactId, version })
  const text = `\n${answer.text}`
  const rule = text.lastIndexOf('\n---\n')
  const fields = parseGleanAnswer('get_artifact_version', versionSchema, {
    ...answer,
    text: text.slice(rule === -1 ? 1 : rule + '\n---\n'.length),
  })
  if (fields.artifactId !== artifactId) {
    throw new GleanUnreadableError('unexpected_shape', 'get_artifact_version: artifactId')
  }
  const uris = fileUrisOf(artifactId, answer, fields.files ?? [])
  const files = [...uris].map((uri) => {
    const link = answer.links.find((candidate) => candidate.uri === uri)
    return { uri, name: link?.name ?? artifactId, size: link?.size }
  })
  // In JSON, since a size that counts escaped characters is larger.
  const title = JSON.stringify(fields.name ?? '').slice(1, -1)
  const emptySize = Buffer.byteLength(title) + EMPTY_PAGE_OVERHEAD
  const isEmpty = files.length === 0 && contentSize !== undefined && contentSize <= emptySize
  const withoutRule = isEmpty ? '' : undefined
  const content = rule === -1 ? withoutRule : text.slice(1, rule).replace(/\n$/, '')
  return { type: fields.type, name: fields.name ?? '', content, files, filesNote: fields.filesNote }
}

/**
 * The text of one version of an artifact.
 *
 * @throws {GleanUnreadableError} If Glean does not give it.
 */
export async function readGleanArtifactVersionText(
  mcp: GleanMcp,
  artifactId: string,
  version: GleanArtifactVersion
): Promise<string> {
  const { content } = await readVersion(mcp, artifactId, version)
  if (content === undefined) {
    throw new GleanUnreadableError('unexpected_shape', 'get_artifact_version: content')
  }
  return content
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
  const history = location.versions
    ? { value: location.versions }
    : await unlessRefused(() => readGleanArtifactHistory(mcp, artifactId))
  const versions = history.value ?? []
  const latest = versions.at(-1)
  const current = latest
    ? await unlessRefused(() => readVersion(mcp, artifactId, latest))
    : undefined
  const version = current?.value

  const facts = (type: string | undefined): GleanArtifactFacts => ({
    type,
    createdAt: versions[0]?.createdAt,
    owner: ownerOf(versions[0]?.createdBy),
  })
  const versionType = version?.type ?? location.type
  const readPage = async () => {
    try {
      return await readDocument(mcp, location)
    } catch (error) {
      if (!(error instanceof GleanGoneError)) throw error
      // Glean has no page for some artifacts that it does have, so only the history says one is gone.
      throw (
        history.failure ??
        current?.failure ??
        new GleanUnreadableError('unexpected_shape', 'read_document: no page for this artifact')
      )
    }
  }
  let document: Awaited<ReturnType<typeof readDocument>> | undefined
  if (version && versionType === undefined) {
    document = (await unlessWithheld(() => readPage())).value
  }
  const type = versionType ?? document?.docType
  // Empty text beside a file says nothing; empty text alone is an empty document.
  const isWhole = version?.content !== '' || version.files.length === 0
  if (version?.content !== undefined && TEXT_TYPES.has(type) && isWhole) {
    return { ...facts(type), body: version.content }
  }
  if (version && version.files.length > 0) {
    return { ...facts(type), ...(await readGleanArtifactFiles(mcp, version.name, version.files)) }
  }

  document ??= await readPage()
  const documentType = version?.type ?? document.docType ?? location.type
  if (!TEXT_TYPES.has(documentType)) {
    const failure = history.failure ?? current?.failure
    if (failure) throw failure
    const why = version?.filesNote ? `: ${version.filesNote}` : ''
    throw new GleanUnreadableError(
      'toolset_disabled',
      `Glean's MCP server did not give the file of this ${documentType ?? 'artifact'}${why}`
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
