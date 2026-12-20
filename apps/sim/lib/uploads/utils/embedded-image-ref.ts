import { mayNameFileOwner, parseSimFileReference } from '@/lib/uploads/utils/file-reference'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'

/**
 * The grammar of a markup-embedded workspace image reference: how one `src` maps to the workspace
 * file it points at ({@link extractEmbeddedFileRef}), and how to find the `src` values in a raw HTML
 * fragment ({@link extractImgSrcs}). Shared by the frontend renderer (which rewrites one `src` at a
 * time), the clipboard handlers, and the server-side document scan, so the set the client links and
 * the set the server authorizes can never drift apart.
 *
 * Pure and isomorphic — no DOM, Node, or DB imports — so it is safe to import from both client and
 * server code.
 */

/** A reference parsed from an embed `src`: a workspace storage key, a workspace file id, or neither. */
export type EmbeddedFileRef = { key: string } | { fileId: string } | null

/**
 * The stored id behind the spelling a document used. Embedded refs retain ids exactly as written so
 * export rewriting can find the original URL, while storage and inline routes use the decoded id.
 * Decode exactly once so malformed or double-encoded spellings continue to fail closed.
 */
export function storedFileId(spelledId: string): string {
  try {
    return decodeURIComponent(spelledId)
  } catch {
    return spelledId
  }
}

/** A rejected private reference must not fall back to its credential-bearing URL. */
export type EmbeddedFileResolution =
  | { kind: 'file'; reference: NonNullable<EmbeddedFileRef> }
  | { kind: 'external' }
  | { kind: 'rejected' }

/**
 * Classifies embeds using one grammar for inline authorization and display. Absolute internal
 * references require a caller-supplied trusted origin; without it they remain rejected for SSR.
 *
 * A workspace named by a key, path or link is where the file was when the reference was written, not
 * proof of who owns it now: a file can move. So under a workspace `owner` any workspace is accepted
 * and the reference is only a candidate, which callers resolve through the file's row, scoped to the
 * workspace that displays it. A Project owner must match, since Project files never move.
 */
export function resolveEmbeddedFileRef(
  src: string,
  owner?: EditableFileOwner,
  trustedOrigin?: string
): EmbeddedFileResolution {
  try {
    const value = src.trim()
    if (value.startsWith('sim:file/')) {
      if (!owner) return { kind: 'rejected' }
      const reference = parseSimFileReference(value.slice('sim:file/'.length), owner)
      return reference?.owner && mayNameFileOwner(owner, reference.owner)
        ? { kind: 'file', reference: { fileId: reference.fileId } }
        : { kind: 'rejected' }
    }
    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
    const origin = trustedOrigin ? new URL(trustedOrigin).origin : undefined
    const parsed = new URL(value, origin ?? 'http://placeholder')
    if (absolute && origin && parsed.origin !== origin) return { kind: 'external' }
    const resolved = (reference: NonNullable<EmbeddedFileRef>): EmbeddedFileResolution =>
      absolute && !origin ? { kind: 'rejected' } : { kind: 'file', reference }
    const segs = parsed.pathname.split('/')
    /** Without an owner, only a workspace's file can be named. */
    const names = (entityType: string, entityId: string) =>
      owner ? mayNameFileOwner(owner, { entityType, entityId }) : entityType === 'workspace'
    if (segs[1] === 'api' && segs[2] === 'files' && segs[3] === 'serve') {
      let keySegs = segs.slice(4)
      if (keySegs[0] === 's3' || keySegs[0] === 'blob' || keySegs[0] === 'gcs') {
        keySegs = keySegs.slice(1)
      }
      const raw = keySegs.join('/')
      if (!raw) return { kind: 'rejected' }
      const key = decodeURIComponent(raw)
      if (!key.startsWith('workspace/') && !key.startsWith('project/')) return { kind: 'external' }
      const prefix = owner?.entityType === 'project' ? `project/${owner.entityId}/` : 'workspace/'
      return key.startsWith(prefix) ? resolved({ key }) : { kind: 'rejected' }
    }
    if (segs[1] === 'api' && segs[2] === 'files' && segs[3] === 'view') {
      return segs[4] ? resolved({ fileId: segs[4] }) : { kind: 'rejected' }
    }
    if (segs[1] === 'api' && segs[2] === 'projects' && segs[4] === 'files') {
      return names('project', decodeURIComponent(segs[3])) &&
        segs[5] &&
        segs[6] === 'content' &&
        segs.length === 7
        ? resolved({ fileId: segs[5] })
        : { kind: 'rejected' }
    }
    if (segs[1] === 'projects' && segs[3] === 'files') {
      return names('project', decodeURIComponent(segs[2])) && segs[4] && segs.length === 5
        ? resolved({ fileId: segs[4] })
        : { kind: 'rejected' }
    }
    if (segs[1] === 'workspace' && segs[3] === 'files') {
      return segs[4] && names('workspace', segs[2])
        ? resolved({ fileId: segs[4] })
        : { kind: 'rejected' }
    }
    return { kind: 'external' }
  } catch {
    return { kind: 'rejected' }
  }
}

/**
 * Returns stored-key or document-spelled ID references for existing scanners and exporters.
 * Display code uses the full classification so a rejected internal reference cannot pass through.
 */
export function extractEmbeddedFileRef(src: string, owner?: EditableFileOwner): EmbeddedFileRef {
  const result = resolveEmbeddedFileRef(src, owner)
  return result.kind === 'file' ? result.reference : null
}

/** The start of an `<img>` tag, and one attribute of it with its double-, single- or unquoted value. */
const IMG_TAG_RE = /<img(?=[\s/>])/gi
const ATTRIBUTE_RE = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y

interface ImgSrcMatch {
  src: string
  /** Offset of `src` in the scanned text, inside any quotes. */
  start: number
}

/**
 * Finds each `<img>` tag's `src` by walking its attributes the way an HTML parser does: a `>` or a
 * `src=` inside another attribute's value is skipped, `data-src` is a different attribute, and the
 * first `src` wins. The scan never revisits text, so its cost stays linear on hostile input.
 */
function findImgSrcs(html: string): ImgSrcMatch[] {
  const matches: ImgSrcMatch[] = []
  const tag = new RegExp(IMG_TAG_RE)
  const attribute = new RegExp(ATTRIBUTE_RE)
  while (tag.exec(html)) {
    let position = tag.lastIndex
    let found = false
    while (true) {
      attribute.lastIndex = position
      const match = attribute.exec(html)
      if (!match) break
      position = attribute.lastIndex
      if (found || match[1].toLowerCase() !== 'src') continue
      found = true
      const quoted = match[2] ?? match[3]
      const src = quoted ?? match[4]
      if (!src) continue
      matches.push({ src, start: position - src.length - (quoted === undefined ? 0 : 1) })
    }
    tag.lastIndex = position
  }
  return matches
}

/** Every `<img>` `src` in `html`, in document order — duplicates included. */
export function extractImgSrcs(html: string): string[] {
  return findImgSrcs(html).map(({ src }) => src)
}

/**
 * Rewrites the `<img>` `src` values {@link extractImgSrcs} finds and leaves all other text alone.
 * `replace` returns the new value, or `undefined` to keep the original. The value is inserted as is,
 * so it must hold no whitespace, quotes or angle brackets.
 */
export function replaceImgSrcs(html: string, replace: (src: string) => string | undefined): string {
  let output = ''
  let copied = 0
  for (const { src, start } of findImgSrcs(html)) {
    const next = replace(src)
    if (next === undefined) continue
    output += html.slice(copied, start) + next
    copied = start + src.length
  }
  return output + html.slice(copied)
}
