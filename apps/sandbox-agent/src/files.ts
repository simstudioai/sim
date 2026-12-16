import { constants, type Dirent } from 'node:fs'
import { type FileHandle, mkdir, open, opendir, rename, rm, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import {
  type FileStatResponse,
  type ListFilesResponse,
  SANDBOX_AGENT_MAX_LIST_ENTRIES,
  type SandboxAgentErrorCode,
} from '@sim/sandbox-agent-protocol'
import { generateShortId } from '@sim/utils/id'
import { MAX_FRAME_PAYLOAD_BYTES } from '@/ipc'

const READ_CHUNK_BYTES = 64 * 1024
const LISTING_ENVELOPE_BYTES = Buffer.byteLength(JSON.stringify({ entries: [] }))

/** A file operation failure the server maps to an HTTP status and protocol error code. */
export class FileOperationError extends Error {
  constructor(
    readonly code: SandboxAgentErrorCode,
    message: string,
    readonly observedBytes?: number
  ) {
    super(message)
    this.name = 'FileOperationError'
  }
}

function errnoOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

/** Translates a filesystem errno into the protocol's closed error set; rethrows anything else. */
function translate(error: unknown, target: string): never {
  switch (errnoOf(error)) {
    case 'ENOENT':
      throw new FileOperationError('not_found', `No such file or directory: ${target}`)
    case 'ENOTDIR':
      throw new FileOperationError(
        'not_a_directory',
        `A path component is not a directory: ${target}`
      )
    case 'EISDIR':
      throw new FileOperationError('not_a_file', `Path is a directory: ${target}`)
    case 'EACCES':
    case 'EPERM':
      throw new FileOperationError('permission_denied', `Permission denied: ${target}`)
    case 'ELOOP':
      throw new FileOperationError('invalid_path', `Too many symbolic links: ${target}`)
    default:
      throw error
  }
}

export async function statFile(target: string): Promise<FileStatResponse> {
  const info = await stat(target).catch((error: unknown) => translate(error, target))
  return {
    size: info.size,
    kind: info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other',
  }
}

/**
 * Opens a regular file for reading and returns a stream of exactly the size it had when opened.
 *
 * Read-limit semantics: when `maxBytes` is given and the file is larger at open, the read is
 * refused with `too_large` (HTTP 413) before any byte is sent. Otherwise the response declares
 * that size in `X-Sim-File-Size` and sends exactly that many bytes from the opened descriptor,
 * so bytes appended later are never sent and the response can never exceed the limit. A file
 * that shrinks mid-read cannot fill the declared size, so the stream errors, the connection is
 * cut, and the client sees a failed or short body rather than a success. Replacing the path
 * after open is invisible, since the descriptor keeps the original inode.
 */
export async function openFileForRead(
  target: string,
  maxBytes: number | undefined
): Promise<{ size: number; body: ReadableStream<Uint8Array> }> {
  const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK).catch(
    (error: unknown) => translate(error, target)
  )
  let size: number
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new FileOperationError('not_a_file', `Not a regular file: ${target}`)
    size = info.size
    if (maxBytes !== undefined && size > maxBytes) {
      throw new FileOperationError(
        'too_large',
        `File is ${size} bytes, over the ${maxBytes}-byte limit`,
        size
      )
    }
  } catch (error) {
    await handle.close()
    throw error
  }
  return { size, body: sizedFileStream(handle, size) }
}

function sizedFileStream(handle: FileHandle, size: number): ReadableStream<Uint8Array> {
  let position = 0
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await handle.close()
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (position >= size) {
        await close()
        controller.close()
        return
      }
      const buffer = new Uint8Array(Math.min(READ_CHUNK_BYTES, size - position))
      let bytesRead = 0
      try {
        bytesRead = (await handle.read(buffer, 0, buffer.byteLength, position)).bytesRead
      } catch (error) {
        // An errored stream is never cancelled, so its descriptor is closed here.
        await close().catch(() => {})
        throw error
      }
      if (bytesRead === 0) {
        await close()
        controller.error(new Error('File shrank while it was being read'))
        return
      }
      position += bytesRead
      controller.enqueue(buffer.subarray(0, bytesRead))
    },
    async cancel() {
      await close()
    },
  })
}

/**
 * Streams `body` into a sibling temp file and renames it over `target`, so a reader never sees
 * a partial file and a failed upload leaves the previous content. Missing parents are created.
 * The file is mode 0644, owned by the file worker's identity (the sandbox user).
 */
export async function writeFileAtomically(
  target: string,
  body: ReadableStream<Uint8Array> | null
): Promise<void> {
  const directory = path.dirname(target)
  await mkdir(directory, { recursive: true }).catch((error: unknown) => translate(error, directory))
  // A fixed short name: a long target basename plus a suffix could exceed NAME_MAX.
  const staged = path.join(directory, `.sim-upload-${generateShortId(16)}`)
  const handle = await open(staged, 'wx', 0o644).catch((error: unknown) => translate(error, target))
  let committed = false
  try {
    if (body) {
      for await (const chunk of body) {
        // A write may take fewer bytes than offered; the rest follows until the chunk is done.
        for (let offset = 0; offset < chunk.byteLength; ) {
          const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset)
          if (bytesWritten === 0) throw new Error('File write made no progress')
          offset += bytesWritten
        }
      }
    }
    await handle.chmod(0o644)
    await handle.close()
    await rename(staged, target).catch((error: unknown) => translate(error, target))
    committed = true
  } finally {
    if (!committed) {
      await handle.close().catch(() => {})
      await unlink(staged).catch(() => {})
    }
  }
}

/** Removes a file or directory tree; a missing path is `not_found` (`rm` without `force`). */
export async function removePath(target: string): Promise<void> {
  await rm(target, { recursive: true }).catch((error: unknown) => translate(error, target))
}

/**
 * Lists `root` to `depth` levels, following symlinks and reporting what they resolve to. A
 * dangling link or an entry that is neither a file nor a directory is skipped. Directories are
 * included, since one at the depth limit is the caller's only evidence the walk was cut short.
 * A directory reports size 0: its on-disk size says nothing to a caller. The serialized listing
 * must fit one IPC frame, so long paths are bounded by bytes as well as by entry count.
 */
export async function listDirectory(root: string, depth: number): Promise<ListFilesResponse> {
  const info = await stat(root).catch((error: unknown) => translate(error, root))
  if (!info.isDirectory()) {
    throw new FileOperationError('not_a_directory', `Not a directory: ${root}`)
  }
  const entries: ListFilesResponse['entries'] = []
  // Every name read counts, including the ones skipped, so a directory of dangling links or
  // sockets cannot make the walk unbounded while returning nothing.
  let visited = 0
  /** Serialized size so far: the `{"entries":[]}` envelope plus each entry and its comma. */
  let listingBytes = LISTING_ENVELOPE_BYTES
  const walk = async (directory: string, level: number): Promise<void> => {
    const handle = await opendir(directory).catch((error: unknown) => translate(error, directory))
    for await (const dirent of handle) {
      visited += 1
      if (visited > SANDBOX_AGENT_MAX_LIST_ENTRIES) {
        throw new FileOperationError(
          'too_large',
          `Listing exceeds ${SANDBOX_AGENT_MAX_LIST_ENTRIES} entries`
        )
      }
      const entryPath = path.join(directory, dirent.name)
      const entry = await describeEntry(dirent, entryPath)
      if (!entry) continue
      const listed = { path: entryPath, ...entry }
      listingBytes += Buffer.byteLength(JSON.stringify(listed)) + 1
      if (listingBytes > MAX_FRAME_PAYLOAD_BYTES) {
        throw new FileOperationError('too_large', 'Listing exceeds the response size limit')
      }
      entries.push(listed)
      if (entry.kind === 'directory' && level < depth) await walk(entryPath, level + 1)
    }
  }
  await walk(root, 1)
  return { entries }
}

/**
 * What a listed name is and its size, following a symlink; null for anything else or a dangling
 * link. The directory entry's own type settles directories and special files without a `stat`;
 * a file needs one for its size, and a symlink (or a filesystem that reports no type) to resolve.
 */
async function describeEntry(
  dirent: Dirent,
  entryPath: string
): Promise<{ kind: 'file' | 'directory'; size: number } | null> {
  if (dirent.isDirectory()) return { kind: 'directory', size: 0 }
  if (
    dirent.isFIFO() ||
    dirent.isSocket() ||
    dirent.isBlockDevice() ||
    dirent.isCharacterDevice()
  ) {
    return null
  }
  const info = await stat(entryPath).catch(() => null)
  if (info?.isDirectory()) return { kind: 'directory', size: 0 }
  return info?.isFile() ? { kind: 'file', size: info.size } : null
}
