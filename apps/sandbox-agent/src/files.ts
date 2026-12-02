import { constants } from 'node:fs'
import { type FileHandle, mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import {
  type FileStatResponse,
  type ListFilesResponse,
  SANDBOX_AGENT_MAX_LIST_ENTRIES,
  type SandboxAgentErrorCode,
} from '@sim/sandbox-agent-protocol'
import { generateShortId } from '@sim/utils/id'
import type { ProcessIdentity } from '@/accounts'

const READ_CHUNK_BYTES = 64 * 1024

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
 * cut, and the client sees a failed or short body rather than a success. Replacing the path after open is invisible, since
 * the descriptor keeps the original inode.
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
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, position)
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

/** Creates `directory` and any missing parents, handing each new one to `owner`. */
async function makeParents(directory: string, owner: ProcessIdentity): Promise<void> {
  const first = await mkdir(directory, { recursive: true }).catch((error: unknown) =>
    translate(error, directory)
  )
  if (first === undefined || owner.uid === undefined || owner.gid === undefined) return
  const created: string[] = []
  for (let current = directory; ; current = path.dirname(current)) {
    created.push(current)
    if (current === first || current === path.dirname(current)) break
  }
  for (const entry of created.reverse()) {
    const handle = await open(entry, constants.O_RDONLY | constants.O_DIRECTORY)
    try {
      await handle.chown(owner.uid, owner.gid)
    } finally {
      await handle.close()
    }
  }
}

/**
 * Streams `body` into a sibling temp file and renames it over `target`, so a reader never sees
 * a partial file and a failed upload leaves the previous content. Missing parents are created.
 * The file is mode 0644 and, when the agent switches identities, owned by `owner`.
 */
export async function writeFileAtomically(
  target: string,
  body: ReadableStream<Uint8Array> | null,
  owner: ProcessIdentity
): Promise<void> {
  const directory = path.dirname(target)
  await makeParents(directory, owner)
  const staged = path.join(directory, `.${path.basename(target)}.sim-upload-${generateShortId(12)}`)
  const handle = await open(staged, 'wx', 0o644).catch((error: unknown) => translate(error, target))
  let committed = false
  try {
    if (body) {
      for await (const chunk of body) await handle.write(chunk)
    }
    await handle.chmod(0o644)
    if (owner.uid !== undefined && owner.gid !== undefined) {
      await handle.chown(owner.uid, owner.gid)
    }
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

export async function removePath(target: string): Promise<void> {
  await stat(target).catch((error: unknown) => translate(error, target))
  await rm(target, { recursive: true }).catch((error: unknown) => translate(error, target))
}

/**
 * Lists `root` to `depth` levels, following symlinks and reporting what they resolve to. A
 * dangling link or an entry that is neither a file nor a directory is skipped. Directories are
 * included, since one at the depth limit is the caller's only evidence the walk was cut short.
 */
export async function listDirectory(root: string, depth: number): Promise<ListFilesResponse> {
  const info = await stat(root).catch((error: unknown) => translate(error, root))
  if (!info.isDirectory()) {
    throw new FileOperationError('not_a_directory', `Not a directory: ${root}`)
  }
  const entries: ListFilesResponse['entries'] = []
  const walk = async (directory: string, level: number): Promise<void> => {
    const names = await readdir(directory).catch((error: unknown) => translate(error, directory))
    for (const name of names) {
      const entryPath = path.join(directory, name)
      const entryInfo = await stat(entryPath).catch(() => null)
      if (!entryInfo || (!entryInfo.isFile() && !entryInfo.isDirectory())) continue
      if (entries.length >= SANDBOX_AGENT_MAX_LIST_ENTRIES) {
        throw new FileOperationError(
          'too_large',
          `Listing exceeds ${SANDBOX_AGENT_MAX_LIST_ENTRIES} entries`
        )
      }
      const isDirectory = entryInfo.isDirectory()
      entries.push({
        path: entryPath,
        kind: isDirectory ? 'directory' : 'file',
        size: entryInfo.size,
      })
      if (isDirectory && level < depth) await walk(entryPath, level + 1)
    }
  }
  await walk(root, 1)
  return { entries }
}
