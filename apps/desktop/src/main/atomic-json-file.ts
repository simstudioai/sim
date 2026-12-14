import {
  closeSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'

/** Owner-only, matching every store that keeps user data in userData. */
const FILE_MODE = 0o600

export class FileResourceLimitError extends Error {
  constructor() {
    super('File exceeded the configured size limit')
    this.name = 'FileResourceLimitError'
  }
}

function validateReadableFile(isFile: boolean, size: number, maxBytes: number): void {
  if (!isFile || !Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
    throw new FileResourceLimitError()
  }
}

/** Reads at most the size observed on the opened file handle, plus one growth-detection byte. */
export async function readFileWithinLimit(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(filePath, 'r')
  try {
    const metadata = await handle.stat()
    validateReadableFile(metadata.isFile(), metadata.size, maxBytes)
    const buffer = Buffer.allocUnsafe(metadata.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > metadata.size) throw new FileResourceLimitError()
    return buffer.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

/** Synchronous counterpart for Electron shutdown and startup paths that cannot await. */
export function readFileWithinLimitSync(filePath: string, maxBytes: number): Buffer {
  const descriptor = openSync(filePath, 'r')
  try {
    const metadata = fstatSync(descriptor)
    validateReadableFile(metadata.isFile(), metadata.size, maxBytes)
    const buffer = Buffer.allocUnsafe(metadata.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const bytesRead = readSync(descriptor, buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > metadata.size) throw new FileResourceLimitError()
    return buffer.subarray(0, offset)
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Distinct per call, not just per process.
 *
 * The pid keeps a second Sim process from sharing the path — the site
 * directory used a bare `.tmp` and could be clobbered by exactly that. The
 * counter covers the other half: these stores are read-modify-write with no
 * lock, so two overlapping writes to the SAME store in one process (a password
 * import racing a forget) would otherwise both truncate and write the one
 * temp file, and the first rename would publish a spliced blob. The vault
 * treats an unparseable file as empty, so that surfaces as every saved
 * password silently vanishing.
 */
let temporaryFileCounter = 0
function temporaryPathFor(filePath: string): string {
  temporaryFileCounter += 1
  return `${filePath}.${process.pid}.${temporaryFileCounter}.tmp`
}

/** Defender and the search indexer briefly hold files open on Windows, which fails the rename. */
const WINDOWS_TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const MAX_RENAME_ATTEMPTS = 5

interface RenameOptions<Result> {
  platform?: NodeJS.Platform
  rename?: (from: string, to: string) => Result
}

function shouldRetryRename(error: unknown, attempt: number, platform: NodeJS.Platform): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return (
    platform === 'win32' &&
    attempt < MAX_RENAME_ATTEMPTS &&
    code !== undefined &&
    WINDOWS_TRANSIENT_RENAME_CODES.has(code)
  )
}

function renameRetryDelayMs(attempt: number): number {
  return backoffWithJitter(attempt, null, { baseMs: 20, maxMs: 200 })
}

/**
 * Renames over `to`, retrying a few times on Windows while another process
 * holds the target. Other platforms and other errors fail on the first try.
 */
export async function renameReplacing(
  from: string,
  to: string,
  { platform = process.platform, rename: renameFile = rename }: RenameOptions<Promise<void>> = {}
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await renameFile(from, to)
      return
    } catch (error) {
      if (!shouldRetryRename(error, attempt, platform)) throw error
      await sleep(renameRetryDelayMs(attempt))
    }
  }
}

/**
 * {@link renameReplacing} for a caller that cannot await. The waits block the
 * thread, bounded by the same few short attempts.
 */
export function renameReplacingSync(
  from: string,
  to: string,
  { platform = process.platform, rename: renameFile = renameSync }: RenameOptions<void> = {}
): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameFile(from, to)
      return
    } catch (error) {
      if (!shouldRetryRename(error, attempt, platform)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, renameRetryDelayMs(attempt))
    }
  }
}

/**
 * Crash-safe JSON writes for the small encrypted stores in userData.
 *
 * The temp file is synced before the rename publishes it: without that, a
 * power loss can leave the renamed path pointing at a file whose contents
 * never reached disk, which reads back as zero bytes.
 *
 * Every one of them (local-filesystem grants, the credential vault, the site
 * directory) had written this same temp-file-then-rename sequence by hand, and
 * they had already drifted: two scoped the temporary file by pid and the third
 * did not, so two Sim processes writing that store could clobber each other
 * through a shared `.tmp` path. Owning the sequence once removes the class.
 */
export async function writeJsonFileAtomically(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const temporaryPath = temporaryPathFor(filePath)
  const handle = await open(temporaryPath, 'w', FILE_MODE)
  try {
    await handle.writeFile(JSON.stringify(value))
    await handle.sync()
  } finally {
    await handle.close()
  }
  await renameReplacing(temporaryPath, filePath)
}

/**
 * The same sequence for a caller that cannot await.
 *
 * Only the settings store needs this: it flushes on `before-quit`, where the
 * event loop stops before a promise would settle. `indent` because that file
 * is one users open and edit by hand.
 */
export function writeJsonFileAtomicallySync(
  filePath: string,
  value: unknown,
  indent?: number
): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const temporaryPath = temporaryPathFor(filePath)
  const descriptor = openSync(temporaryPath, 'w', FILE_MODE)
  try {
    writeFileSync(descriptor, JSON.stringify(value, null, indent))
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
  renameReplacingSync(temporaryPath, filePath)
}

/**
 * Deletes a store file, treating "already gone" as success.
 *
 * Anything else rethrows: a store that reports a successful `clear()` after an
 * EACCES tells sign-out teardown the data is gone when it is still on disk.
 */
export async function removeFileIfPresent(filePath: string): Promise<void> {
  try {
    await unlink(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
