import { type BigIntStats, constants, type Dirent } from 'node:fs'
import { type FileHandle, lstat, open, opendir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import type {
  LocalFilesystemData,
  LocalFilesystemEntry,
  LocalFilesystemEntryKind,
  LocalFilesystemGrepMatch,
  LocalFilesystemMount,
  LocalFilesystemResponse,
} from '@sim/desktop-bridge'
import {
  DEFAULT_GREP_CONTEXT,
  DEFAULT_GREP_RESULTS,
  DEFAULT_READ_LINES,
  MAX_GREP_CONTEXT,
  MAX_GREP_RESULTS,
  MAX_READ_LINES,
} from '@sim/desktop-bridge/local-filesystem-limits'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { escapeRegExp, stripTrailingSlashes, truncate } from '@sim/utils/string'
import type { BrowserWindow } from 'electron'
import { app, dialog, Menu, shell } from 'electron'
import micromatch from 'micromatch'
import safeRegex from 'safe-regex2'
import {
  advanceAccountDataGeneration,
  captureAccountDataGeneration,
  isAccountDataGenerationCurrent,
  runAccountDataMutation,
  waitForAccountDataMutations,
} from '@/main/account-data-generation'
import { showShellDialog } from '@/main/dialogs'
import type {
  LocalFilesystemGrantStore,
  PersistedLocalFilesystemGrant,
} from '@/main/local-filesystem-grant-store'
import { openNativeFile, readVolumeId } from '@/main/native-directory'

const MAX_URI_LENGTH = 4096
const MAX_LIST_ENTRIES = 500
const LIST_METADATA_BATCH_SIZE = 16
const MAX_SCAN_ENTRIES = 10_000
const MAX_SCAN_DEPTH = 50
const MAX_GLOB_RESULTS = 500
const MAX_GLOB_LENGTH = 128
/**
 * Measured cost of one match against a single 46-character path: six wildcards
 * 1.8ms, eight 96ms, ten 2.7s, twelve 43s. Six keeps the worst case around 2ms
 * per scanned entry while leaving headroom over real patterns, which top out
 * around four (`**\/node_modules\/**`, `**\/*spec*`).
 */
const MAX_GLOB_WILDCARDS = 6
/**
 * Backstop only. Deliberately far above the ~0.1ms real patterns cost, because
 * elapsed time varies with JIT warmth and machine load — a tight budget here
 * rejects legitimate patterns on a busy machine and accepts bad ones on an idle
 * one. {@link MAX_GLOB_WILDCARDS} is the deterministic bound.
 */
const GLOB_PROBE_BUDGET_MS = 100
/** Repeated-literal path that provokes backtracking in a pathological glob. */
const GLOB_PROBE_PATH = `${'a'.repeat(32)}/${'a'.repeat(32)}.txt`
const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024
const MAX_GREP_SCAN_BYTES = 100 * 1024 * 1024
const MAX_GREP_LINE_LENGTH = 500
const REQUEST_ID_PATTERN = /^[^\x00-\x1f\x7f]{1,256}$/
/** How long a request waits for a remembered folder that was unavailable to come back. */
const REVIVE_WAIT_MS = 1000
const logger = createLogger('LocalFilesystem')

type LocalFilesystemErrorCode = Extract<LocalFilesystemResponse, { ok: false }>['code']

class LocalFilesystemError extends Error {
  constructor(
    public readonly code: LocalFilesystemErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'LocalFilesystemError'
  }
}

function mountNotFound(): LocalFilesystemError {
  return new LocalFilesystemError(
    'MOUNT_NOT_FOUND',
    'That local folder is no longer available. Select it again.'
  )
}

function folderUnavailable(): LocalFilesystemError {
  return new LocalFilesystemError(
    'NOT_FOUND',
    "That folder isn't available right now. Reconnect its drive or network share, then try again."
  )
}

function folderNeedsConsent(): LocalFilesystemError {
  return new LocalFilesystemError(
    'ACCESS_DENIED',
    'That folder is now on a different drive or share. Select it again to keep using it.'
  )
}

/**
 * The message for an operating-system refusal, or null when the error is not one. macOS privacy
 * protection (Files and Folders, Full Disk Access) refuses with EPERM; EACCES is an ordinary file
 * permission or ownership refusal that no privacy setting fixes.
 */
export function accessDeniedMessage(error: unknown): string | null {
  const code = isRecordLike(error) ? error.code : undefined
  if (code === 'EACCES') return "You don't have permission to open this file or folder."
  if (code !== 'EPERM') return null
  return process.platform === 'darwin'
    ? 'macOS blocked Sim from reading this location. Allow Sim in System Settings › Privacy & Security › Files and Folders, then try again.'
    : 'The operating system denied access to this location.'
}

/**
 * A path as native UI shows it: verbatim, except that control and format characters (direction
 * marks, zero-width characters) appear as `\uXXXX` so a name cannot reorder or hide part of it.
 */
export function displayPath(path: string): string {
  return path.replace(/[\p{Cc}\p{Cf}]/gu, (character) => {
    const hex = (character.codePointAt(0) ?? 0).toString(16)
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`
  })
}

/** Where a granted folder lives: its device, inode, and volume UUID (null if the volume has none). */
interface FolderIdentity {
  dev: bigint
  ino: bigint
  volume: string | null
}

/**
 * Checks that a remembered folder path still names the folder the user granted.
 *
 * Identity is the canonical path plus its device, inode, and volume UUID:
 * - same device, volume, and inode: the granted folder, restored without asking. A grant saved
 *   before volumes were recorded is matched on device and inode alone, as it always was, and its
 *   current volume is recorded so every later check compares it.
 * - same device and volume, different inode or no longer a directory: the folder was replaced, so
 *   the grant is dropped.
 * - a different device or volume, or a grant saved before device and inode were recorded:
 *   unconfirmed. Device and inode numbers alone cannot tell drives apart: FAT and exFAT derive
 *   inodes from a file's position, and macOS hands the next drive the same device number, so a
 *   different drive with the same name and layout matches both. Its volume UUID (from the
 *   FAT/exFAT serial number) does not. A remounted drive or share can also get a new device
 *   number. The grant is kept but stays inactive until the user allows the folder again, which
 *   records its new identity. A volume with no UUID (and every Linux volume) falls back to the
 *   device and inode alone.
 * - missing, unreadable, or now reached through a link: unavailable. The grant is kept and
 *   retried on use.
 */
async function confirmGrantIdentity(
  rootPath: string,
  expected: { dev: bigint; ino: bigint; volume?: string | null } | undefined
): Promise<FolderIdentity | 'replaced' | 'unconfirmed' | 'unavailable'> {
  let resolved: string
  let metadata: BigIntStats
  let volume: string | null
  try {
    resolved = await realpath(rootPath)
    metadata = await stat(resolved, { bigint: true })
    volume = await readVolumeId(resolved)
  } catch {
    return 'unavailable'
  }
  if (resolved !== rootPath) return 'unavailable'
  if (
    !expected ||
    metadata.dev !== expected.dev ||
    (expected.volume !== undefined && volume !== expected.volume)
  ) {
    return metadata.isDirectory() ? 'unconfirmed' : 'unavailable'
  }
  return metadata.isDirectory() && metadata.ino === expected.ino
    ? { dev: metadata.dev, ino: metadata.ino, volume }
    : 'replaced'
}

/** Operations that read inside one granted folder, named by the request's `uri`. */
const GRANT_SCOPED_OPERATIONS: ReadonlySet<string> = new Set([
  'list',
  'glob',
  'read',
  'grep',
  'stat',
])

interface GrantedMount extends LocalFilesystemMount, FolderIdentity {
  rootPath: string
  bookmark?: string
  stopAccessing?: () => void
}

interface ResolvedLocalPath {
  mount: GrantedMount
  relativePath: string
  lexicalPath: string
  realPath: string
}

interface LocalFilesystemServiceOptions {
  chooseDirectory?: () => Promise<string | SelectedDirectory | null>
  grantStore?: LocalFilesystemGrantStore
  startAccessingBookmark?: (bookmark: string) => (() => void) | undefined
}

interface SelectedDirectory {
  path: string
  bookmark?: string
}

export interface LocalFilesystemToolAuthorization {
  toolName: string
  args: Record<string, unknown>
}

/**
 * Whether a resolved path is the granted root or sits beneath it.
 *
 * Uses `relative()` rather than prefix arithmetic. The `${root}${sep}` sentinel
 * that form needs to reject `/granted-evil` against `/granted` becomes `//` when
 * the root IS a separator — and the picker lets the user grant a volume root —
 * so every path under a granted `/` was denied while the bare root passed.
 * `relative()` has no such edge case: it returns `''` for the root itself and a
 * leading `..` segment for anything outside, on both separators.
 */
export function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const rel = relative(rootPath, candidatePath)
  if (rel === '') return true
  // A leading `..` SEGMENT, not the two characters: `..config` is an ordinary
  // child name, and matching it as an escape would deny a real dotfile.
  if (rel === '..' || rel.startsWith(`..${sep}`)) return false
  // A different Windows volume relativizes to an absolute path rather than a
  // `..` walk, so it has to be rejected separately.
  return !isAbsolute(rel)
}

function entryKind(entry: {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}): LocalFilesystemEntryKind {
  if (entry.isFile()) return 'file'
  if (entry.isDirectory()) return 'directory'
  if (entry.isSymbolicLink()) return 'symlink'
  return 'other'
}

function encodeUriPath(relativePath: string): string {
  return relativePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function localUri(mountId: string, relativePath = ''): string {
  const encodedPath = encodeUriPath(relativePath)
  return `localfs://${mountId}/${encodedPath}`
}

function normalizeVfsDisplaySegment(segment: string): string {
  return segment
    .normalize('NFC')
    .trim()
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
}

/** The `user-local/<name>--<id>` directory a granted folder appears under in the model's VFS. */
export function mountVfsRoot(mount: Pick<GrantedMount, 'id' | 'name'>): string {
  return `user-local/${encodeURIComponent(normalizeVfsDisplaySegment(mount.name))}--${mount.id}`
}

function parsePositiveInteger(value: unknown, name: string, fallback: number, max: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > max) {
    throw new LocalFilesystemError(
      'INVALID_REQUEST',
      `${name} must be an integer between 1 and ${max}.`
    )
  }
  return value as number
}

/**
 * Compiles a glob, refusing patterns that would be ruinously expensive to
 * evaluate.
 *
 * Micromatch produces a backtracking regex whose cost grows exponentially with
 * the number of wildcards separated by literals. Measured against a single
 * 46-character path with the options below, `**\/*a*a*a*a*a*a*a*b` takes 2.7s
 * and two more wildcards take 43s. The matcher runs once per scanned entry, up
 * to {@link MAX_SCAN_ENTRIES}, inside one synchronous call — so the abort
 * checks around it never get a turn and an unbounded pattern freezes the whole
 * main process, taking every window, the menu bar and the tray with it.
 * `safeRegex` does not catch this: it reports the generated source as safe.
 *
 * The wildcard cap is the real bound and is deterministic. The probe is a
 * backstop for a shape the cap does not anticipate, with a budget loose enough
 * that timing variance cannot make it fire on a legitimate pattern.
 */
function compileGlob(pattern: string): (path: string) => boolean {
  if (
    !pattern ||
    pattern.length > MAX_GLOB_LENGTH ||
    pattern.includes('\0') ||
    pattern.includes('\\')
  ) {
    throw new LocalFilesystemError('INVALID_REQUEST', 'Glob pattern is invalid.')
  }
  if (isAbsolute(pattern) || pattern.split('/').some((segment) => segment === '..')) {
    throw new LocalFilesystemError(
      'INVALID_REQUEST',
      'Glob patterns must stay within the selected directory.'
    )
  }
  const wildcards = (pattern.match(/[*?]/g) ?? []).length
  if (wildcards > MAX_GLOB_WILDCARDS) {
    throw new LocalFilesystemError(
      'INVALID_REQUEST',
      `Glob patterns may use at most ${MAX_GLOB_WILDCARDS} wildcards.`
    )
  }

  const matcher = micromatch.matcher(pattern, {
    bash: false,
    dot: false,
    windows: false,
    nobrace: true,
    noext: true,
  })

  const startedAt = performance.now()
  matcher(GLOB_PROBE_PATH)
  if (performance.now() - startedAt > GLOB_PROBE_BUDGET_MS) {
    throw new LocalFilesystemError(
      'INVALID_REQUEST',
      'Glob pattern is too expensive to evaluate. Use fewer wildcards.'
    )
  }
  return matcher
}

function isBinary(buffer: Uint8Array): boolean {
  const sampleLength = Math.min(buffer.length, 8192)
  for (let index = 0; index < sampleLength; index++) {
    if (buffer[index] === 0) return true
  }
  return false
}

/** How much of a file's start decides its text encoding. */
export const TEXT_ENCODING_SAMPLE_BYTES = 64 * 1024

/**
 * The encoding of a text file, decided once from its opening bytes so every part of it decodes
 * alike. A byte-order mark names it. Otherwise it is UTF-8 when the sample has no invalid
 * sequences, or more valid multi-byte characters than invalid bytes (a UTF-8 file with a stray
 * bad byte, which decodes as U+FFFD), and Windows-1252 (older Windows and Excel exports) when not.
 * `truncated` says the file continues past `start`, which may then end inside a character.
 */
export function detectTextEncoding(
  start: Uint8Array,
  truncated: boolean
): 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' {
  if (start[0] === 0xff && start[1] === 0xfe) return 'utf-16le'
  if (start[0] === 0xfe && start[1] === 0xff) return 'utf-16be'
  if (start[0] === 0xef && start[1] === 0xbb && start[2] === 0xbf) return 'utf-8'
  const sampled = start.subarray(0, TEXT_ENCODING_SAMPLE_BYTES)
  const partial = truncated || start.length > TEXT_ENCODING_SAMPLE_BYTES
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sampled, { stream: partial })
    return 'utf-8'
  } catch {}
  const sample = new TextDecoder('utf-8').decode(sampled, { stream: partial })
  let invalid = 0
  let multibyte = 0
  for (const character of sample) {
    if (character === '\uFFFD') invalid++
    else if (character > '\x7f') multibyte++
  }
  return multibyte > invalid ? 'utf-8' : 'windows-1252'
}

/** Decodes a whole text file in the encoding {@link detectTextEncoding} picks; null for binary content. */
function decodeTextFile(buffer: Uint8Array): string | null {
  const encoding = detectTextEncoding(buffer, false)
  if (encoding !== 'utf-16le' && encoding !== 'utf-16be' && isBinary(buffer)) return null
  return new TextDecoder(encoding).decode(buffer)
}

function safeError(error: unknown): LocalFilesystemError {
  if (error instanceof LocalFilesystemError) return error
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new LocalFilesystemError('CANCELLED', 'The local filesystem operation was cancelled.')
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new LocalFilesystemError('CANCELLED', 'The local filesystem operation was cancelled.')
  }
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : ''
  if (code === 'ENOENT') {
    return new LocalFilesystemError('NOT_FOUND', 'The local file or directory was not found.')
  }
  const accessDenied = accessDeniedMessage(error)
  if (accessDenied) return new LocalFilesystemError('ACCESS_DENIED', accessDenied)
  return new LocalFilesystemError('IO_ERROR', 'The local filesystem operation failed.')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new LocalFilesystemError('CANCELLED', 'The local filesystem operation was cancelled.')
  }
}

function compareDirectoryEntries(left: Dirent, right: Dirent): number {
  return left.name.localeCompare(right.name)
}

function addToBoundedDirectoryHeap(heap: Dirent[], entry: Dirent, limit: number): void {
  if (heap.length < limit) {
    heap.push(entry)
    let index = heap.length - 1
    while (index > 0) {
      const parentIndex = Math.floor((index - 1) / 2)
      if (compareDirectoryEntries(heap[parentIndex], heap[index]) >= 0) break
      const parent = heap[parentIndex]
      heap[parentIndex] = heap[index]
      heap[index] = parent
      index = parentIndex
    }
    return
  }

  if (compareDirectoryEntries(entry, heap[0]) >= 0) return
  heap[0] = entry
  let index = 0
  while (true) {
    const leftIndex = index * 2 + 1
    const rightIndex = leftIndex + 1
    let largestIndex = index
    if (
      leftIndex < heap.length &&
      compareDirectoryEntries(heap[leftIndex], heap[largestIndex]) > 0
    ) {
      largestIndex = leftIndex
    }
    if (
      rightIndex < heap.length &&
      compareDirectoryEntries(heap[rightIndex], heap[largestIndex]) > 0
    ) {
      largestIndex = rightIndex
    }
    if (largestIndex === index) return
    const current = heap[index]
    heap[index] = heap[largestIndex]
    heap[largestIndex] = current
    index = largestIndex
  }
}

async function selectDirectoryEntries(
  path: string,
  limit: number,
  signal?: AbortSignal
): Promise<{ entries: Dirent[]; truncated: boolean }> {
  const entries: Dirent[] = []
  let seen = 0
  const directory = await opendir(path)
  for await (const entry of directory) {
    throwIfAborted(signal)
    seen++
    addToBoundedDirectoryHeap(entries, entry, limit)
  }
  entries.sort(compareDirectoryEntries)
  return { entries, truncated: seen > entries.length }
}

export interface LocalFileAccess {
  path: string
  resolve: (path: string) => Promise<string>
  open: (path: string, directory?: boolean) => ReturnType<typeof openNativeFile>
}

export class LocalFilesystemService {
  private readonly mounts = new Map<string, GrantedMount>()
  /** Remembered grants whose folder can't be confirmed yet; kept and retried on use. */
  private readonly unavailable = new Map<string, PersistedLocalFilesystemGrant>()
  /** Waiting grants whose folder is present on a different device; the user must allow them again. */
  private readonly unconfirmed = new Set<string>()
  private readonly reviving = new Map<string, Promise<void>>()
  /** Revive attempts run one at a time, so hung shares cannot fill the shared I/O thread pool. */
  private reviveQueue: Promise<void> = Promise.resolve()
  private stalledRevive?: Promise<void>
  private readonly activeRequests = new Map<string, AbortController>()
  private readonly chooseDirectory: () => Promise<string | SelectedDirectory | null>
  private readonly grantStore?: LocalFilesystemGrantStore
  private readonly startAccessingBookmark: (bookmark: string) => (() => void) | undefined
  private initializePromise?: Promise<void>

  constructor(options: LocalFilesystemServiceOptions = {}) {
    this.grantStore = options.grantStore
    this.startAccessingBookmark =
      options.startAccessingBookmark ??
      ((bookmark) => {
        try {
          return app.startAccessingSecurityScopedResource(bookmark) as () => void
        } catch {
          return undefined
        }
      })
    this.chooseDirectory =
      options.chooseDirectory ??
      (async () => {
        const result = await dialog.showOpenDialog({
          title: 'Allow Sim to read a folder',
          buttonLabel: 'Allow',
          properties: ['openDirectory'],
          ...(process.platform === 'darwin' ? { securityScopedBookmarks: true } : {}),
        })
        if (result.canceled || !result.filePaths[0]) return null
        return {
          path: result.filePaths[0],
          ...(result.bookmarks?.[0] ? { bookmark: result.bookmarks[0] } : {}),
        }
      })
  }

  /**
   * Restore encrypted grants after Electron is ready. A folder that is missing or unreadable
   * (an unplugged drive, an unmounted share, a privacy denial) stays remembered and is retried
   * on use; only a folder proven replaced is forgotten. See {@link confirmGrantIdentity}.
   */
  initialize(): Promise<void> {
    return (this.initializePromise ??= this.restoreRememberedMounts())
  }

  /** Release active OS handles while keeping encrypted grants for next launch. */
  close(): void {
    for (const controller of this.activeRequests.values()) {
      controller.abort()
    }
    this.activeRequests.clear()
    for (const mount of this.mounts.values()) {
      mount.stopAccessing?.()
    }
    this.mounts.clear()
    this.unavailable.clear()
    this.unconfirmed.clear()
  }

  /** Revoke every remembered grant, used on sign-out and origin changes. */
  async forgetAll(): Promise<void> {
    advanceAccountDataGeneration()
    this.close()
    await waitForAccountDataMutations()
    await this.grantStore?.clear()
  }

  async handle(request: unknown): Promise<LocalFilesystemResponse> {
    try {
      if (!isRecordLike(request) || typeof request.operation !== 'string') {
        throw new LocalFilesystemError('INVALID_REQUEST', 'Local filesystem request is invalid.')
      }

      if (request.operation === 'cancel') {
        const requestId = this.requiredRequestId(request)
        const controller = this.activeRequests.get(requestId)
        controller?.abort()
        return { ok: true, data: { cancelled: controller !== undefined } }
      }

      const requestId =
        request.requestId === undefined ? undefined : this.requiredRequestId(request)
      if (requestId && this.activeRequests.has(requestId)) {
        throw new LocalFilesystemError(
          'INVALID_REQUEST',
          'A local filesystem operation with that request id is already running.'
        )
      }
      const controller = requestId ? new AbortController() : undefined
      if (requestId && controller) {
        this.activeRequests.set(requestId, controller)
      }

      let data: LocalFilesystemData
      // Reads and searches answer only while their folder is still granted: one forgotten while
      // they ran must not hand back what they found in it.
      let grant: GrantedMount | null = null
      try {
        if (this.unavailable.size > 0 && request.operation === 'list_mounts') {
          await this.reviveWaitingGrants(() => true)
        } else if (this.unavailable.size > 0 && GRANT_SCOPED_OPERATIONS.has(request.operation)) {
          const uri = this.requiredUri(request)
          const id = URL.canParse(uri) ? new URL(uri).hostname : ''
          await this.reviveWaitingGrants((waiting) => waiting.id === id)
        }
        if (GRANT_SCOPED_OPERATIONS.has(request.operation)) {
          grant = this.parseUri(this.requiredUri(request)).mount
        }
        switch (request.operation) {
          case 'mount_directory':
            data = await this.mountDirectory()
            break
          case 'list_mounts':
            data = this.listMounts()
            break
          case 'forget_mount':
            data = await this.forgetMount(this.requiredUri(request))
            break
          case 'reveal_mount':
            data = this.revealMount(this.requiredUri(request))
            break
          case 'list':
            data = await this.listDirectory(this.requiredUri(request))
            break
          case 'glob':
            data = await this.glob(
              this.requiredUri(request),
              this.requiredString(request, 'pattern'),
              request.pathPrefix,
              controller?.signal
            )
            break
          case 'read':
            data = await this.readText(
              this.requiredUri(request),
              request.startLine,
              request.lineCount,
              controller?.signal
            )
            break
          case 'grep':
            data = await this.grep(this.requiredUri(request), request, controller?.signal)
            break
          case 'stat':
            data = await this.statPath(this.requiredUri(request))
            break
          default:
            throw new LocalFilesystemError(
              'INVALID_REQUEST',
              'Local filesystem operation is not supported.'
            )
        }
        if (grant) await this.assertMountCurrent(grant)
      } finally {
        if (requestId) {
          this.activeRequests.delete(requestId)
        }
      }
      return { ok: true, data }
    } catch (error) {
      const safe = safeError(error)
      return { ok: false, code: safe.code, error: safe.message }
    }
  }

  /**
   * Bind a privileged read/search request to the canonical args persisted for
   * one authenticated pending client tool call. Renderer code chooses neither
   * a different operation nor a different granted path.
   */
  isAuthorizedClientToolRequest(
    request: unknown,
    authorization: LocalFilesystemToolAuthorization
  ): boolean {
    if (!isRecordLike(request) || typeof request.operation !== 'string') return false
    if (
      typeof request.requestId !== 'string' ||
      request.requestId.length === 0 ||
      !REQUEST_ID_PATTERN.test(request.requestId)
    ) {
      return false
    }
    const args = authorization.args
    const expectedUriForPath = (path: unknown): string | null => this.uriForVfsPath(path)

    switch (authorization.toolName) {
      case 'read': {
        if (request.operation !== 'read') return false
        const expectedUri = expectedUriForPath(args.path)
        const offset =
          typeof args.offset === 'number' && Number.isFinite(args.offset)
            ? Math.max(0, Math.trunc(args.offset))
            : 0
        const limit =
          typeof args.limit === 'number' && Number.isFinite(args.limit)
            ? Math.min(MAX_READ_LINES, Math.max(1, Math.trunc(args.limit)))
            : DEFAULT_READ_LINES
        return (
          expectedUri !== null &&
          request.uri === expectedUri &&
          request.startLine === offset + 1 &&
          request.lineCount === limit
        )
      }
      case 'grep': {
        // `typeof` first, mirroring the glob case below: without it, a tool
        // call whose args carry no pattern makes this `undefined !== undefined`
        // and the guard passes.
        if (
          request.operation !== 'grep' ||
          typeof args.pattern !== 'string' ||
          request.pattern !== args.pattern
        ) {
          return false
        }
        // `grep()` falls back to `query` when `pattern` is absent, and narrows
        // the file set by `include`. The authorized path sends neither, so a
        // request carrying them is the renderer searching for something the
        // model did not ask for, or hiding results it believes are complete.
        if (request.query !== undefined || request.include !== undefined) return false
        const rawPath = typeof args.path === 'string' ? stripTrailingSlashes(args.path) : ''
        const uriAllowed =
          rawPath === 'user-local'
            ? [...this.mounts.values()].some((mount) => request.uri === mount.uri)
            : request.uri === expectedUriForPath(rawPath)
        const outputMode =
          args.output_mode === 'files_with_matches' || args.output_mode === 'count'
            ? args.output_mode
            : 'content'
        const maxResults =
          typeof args.maxResults === 'number' && Number.isFinite(args.maxResults)
            ? Math.min(MAX_GREP_RESULTS, Math.max(1, Math.trunc(args.maxResults)))
            : DEFAULT_GREP_RESULTS
        const context =
          typeof args.context === 'number' && Number.isFinite(args.context)
            ? Math.min(MAX_GREP_CONTEXT, Math.max(0, Math.trunc(args.context)))
            : DEFAULT_GREP_CONTEXT
        return (
          uriAllowed &&
          request.caseSensitive === (args.ignoreCase !== true) &&
          request.maxResults === maxResults &&
          request.outputMode === outputMode &&
          request.lineNumbers === (args.lineNumbers !== false) &&
          request.context === context
        )
      }
      case 'glob': {
        if (
          request.operation !== 'glob' ||
          typeof args.pattern !== 'string' ||
          request.pattern !== args.pattern
        ) {
          return false
        }
        for (const mount of this.mounts.values()) {
          if (request.uri !== mount.uri) continue
          return request.pathPrefix === mountVfsRoot(mount)
        }
        return false
      }
      default:
        return false
    }
  }

  private requiredRequestId(request: Record<string, unknown>): string {
    const value = request.requestId
    if (typeof value !== 'string' || !REQUEST_ID_PATTERN.test(value)) {
      throw new LocalFilesystemError('INVALID_REQUEST', 'requestId is invalid.')
    }
    return value
  }

  private requiredUri(request: Record<string, unknown>): string {
    return this.requiredString(request, 'uri', MAX_URI_LENGTH)
  }

  private requiredString(request: Record<string, unknown>, key: string, maxLength = 1000): string {
    const value = request[key]
    if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) {
      throw new LocalFilesystemError('INVALID_REQUEST', `${key} is required.`)
    }
    return value
  }

  private async mountDirectory(): Promise<LocalFilesystemData> {
    const generation = captureAccountDataGeneration()
    const selection = await this.chooseDirectory()
    if (!selection) return { mount: null, cancelled: true }
    if (!isAccountDataGenerationCurrent(generation)) {
      throw new LocalFilesystemError('CANCELLED', 'The folder request expired during sign-out.')
    }

    return this.grantDirectory(
      typeof selection === 'string' ? { path: selection } : selection,
      generation
    )
  }

  /** Records a folder selected through trusted desktop UI, with the identity shown at consent. */
  async grantDirectory(
    selected: SelectedDirectory,
    generation: number,
    expected?: FolderIdentity
  ): Promise<LocalFilesystemData> {
    const stopAccessing = selected.bookmark
      ? this.startAccessingBookmark(selected.bookmark)
      : undefined
    let accessReleased = false
    const releaseAccess = stopAccessing
      ? () => {
          if (accessReleased) return
          accessReleased = true
          stopAccessing()
        }
      : undefined

    try {
      const rootPath = await realpath(selected.path)
      const rootStat = await stat(rootPath, { bigint: true })
      const volume = await readVolumeId(rootPath)
      if (!isAccountDataGenerationCurrent(generation)) {
        throw new LocalFilesystemError('CANCELLED', 'The folder request expired during sign-out.')
      }
      if (!rootStat.isDirectory()) {
        throw new LocalFilesystemError('NOT_A_DIRECTORY', 'The selected item is not a directory.')
      }

      if (
        expected &&
        (rootPath !== selected.path ||
          rootStat.dev !== expected.dev ||
          rootStat.ino !== expected.ino ||
          volume !== expected.volume)
      ) {
        throw new LocalFilesystemError(
          'ACCESS_DENIED',
          'The folder changed while awaiting permission. Request access again.'
        )
      }
      const existing = [...this.mounts.values()].find((mount) => mount.rootPath === rootPath)
      const waiting = existing
        ? undefined
        : [...this.unavailable.values()].find((grant) => grant.rootPath === rootPath)
      if (!existing && !waiting && this.mounts.size + this.unavailable.size >= 256) {
        throw new LocalFilesystemError(
          'INVALID_REQUEST',
          'Forget an unused folder in File → Folder Access before adding more.'
        )
      }
      const id = existing?.id ?? waiting?.id ?? generateId()
      const bookmark = selected.bookmark ?? existing?.bookmark ?? waiting?.bookmark
      const nextStopAccessing = selected.bookmark
        ? releaseAccess
        : (existing?.stopAccessing ??
          (bookmark ? this.startAccessingBookmark(bookmark) : undefined))
      if (selected.bookmark) {
        existing?.stopAccessing?.()
      }
      const mount: GrantedMount = {
        id,
        name: basename(rootPath) || 'Local files',
        uri: localUri(id),
        rootPath,
        dev: rootStat.dev,
        ino: rootStat.ino,
        volume,
        remembered: existing?.remembered ?? false,
        ...(bookmark ? { bookmark } : {}),
        ...(nextStopAccessing ? { stopAccessing: nextStopAccessing } : {}),
      }
      this.mounts.set(id, mount)
      if (waiting) {
        this.unavailable.delete(id)
        this.unconfirmed.delete(id)
      }
      try {
        mount.remembered = await runAccountDataMutation(generation, () => this.persistMounts())
      } catch (error) {
        this.mounts.delete(id)
        if (waiting) this.unavailable.set(id, waiting)
        throw error
      }
      if (!isAccountDataGenerationCurrent(generation)) {
        mount.stopAccessing?.()
        this.mounts.delete(id)
        await this.grantStore?.clear()
        throw new LocalFilesystemError('CANCELLED', 'The folder request expired during sign-out.')
      }
      return { mount: this.publicMount(mount), cancelled: false }
    } catch (error) {
      releaseAccess?.()
      throw error
    }
  }

  /** Resolves native tool paths through the same remembered grants as VFS reads. */
  async nativeAccess(candidate: string): Promise<LocalFileAccess | null> {
    const lexical = resolve(candidate)
    await this.reviveWaitingGrants((waiting) => isWithinRoot(waiting.rootPath, lexical))
    const path = await realpath(candidate)
    for (const mount of this.mounts.values()) {
      if (!isWithinRoot(mount.rootPath, path)) continue
      try {
        await this.assertMountCurrent(mount)
      } catch {
        continue
      }
      const resolveGranted = async (requested: string): Promise<string> => {
        await this.assertMountCurrent(mount)
        const resolved = await realpath(requested)
        if (!isWithinRoot(mount.rootPath, resolved)) {
          throw new LocalFilesystemError(
            'ACCESS_DENIED',
            'This path is outside the approved folder.'
          )
        }
        await this.assertMountCurrent(mount)
        return resolved
      }
      return {
        path,
        resolve: resolveGranted,
        open: async (requested, directory = false) => {
          const canonical = await resolveGranted(requested)
          if (canonical !== requested) throw new Error('The local path changed. Try again.')
          const file = await openNativeFile(
            mount.rootPath,
            relative(mount.rootPath, canonical),
            mount,
            directory
          )
          try {
            await this.assertMountCurrent(mount)
            return file
          } catch (error) {
            await file.close()
            throw error
          }
        },
      }
    }
    return null
  }

  /**
   * Confirms a live grant still names the folder the user chose, by the rule in
   * {@link confirmGrantIdentity}. A folder that reappears on a different device mid-session goes
   * back to waiting, still remembered, until the user allows it again.
   */
  private async assertMountCurrent(mount: GrantedMount): Promise<void> {
    let root: BigIntStats
    let volume: string | null
    try {
      root = await lstat(mount.rootPath, { bigint: true })
      volume = await readVolumeId(mount.rootPath)
    } catch (error) {
      throw accessDeniedMessage(error) ? error : folderUnavailable()
    }
    const current = this.mounts.get(mount.id)
    if (!current || current.rootPath !== mount.rootPath) throw mountNotFound()
    if (
      current === mount &&
      root.isDirectory() &&
      (root.dev !== mount.dev || volume !== mount.volume)
    ) {
      mount.stopAccessing?.()
      this.mounts.delete(mount.id)
      this.unavailable.set(mount.id, this.persistedGrant(mount))
      this.unconfirmed.add(mount.id)
      throw folderNeedsConsent()
    }
    if (
      current.dev !== mount.dev ||
      current.ino !== mount.ino ||
      current.volume !== mount.volume ||
      !root.isDirectory() ||
      root.dev !== mount.dev ||
      root.ino !== mount.ino ||
      volume !== mount.volume
    ) {
      throw new LocalFilesystemError(
        'ACCESS_DENIED',
        'Folder access was removed or the folder changed. Request access again.'
      )
    }
  }

  /** Native controls share the same grant store and revocation path as the desktop bridge. */
  showAccessMenu(parent: BrowserWindow): void {
    const generation = captureAccountDataGeneration()
    const run = (operation: () => Promise<unknown>) => {
      if (!isAccountDataGenerationCurrent(generation) || parent.isDestroyed()) return
      void operation().catch((error) =>
        showShellDialog(parent, {
          title: 'Folder access',
          message: getErrorMessage(error),
          buttons: ['OK'],
        })
      )
    }
    Menu.buildFromTemplate([
      { label: 'Add Folder…', click: () => run(() => this.mountDirectory()) },
      { type: 'separator' },
      ...[...this.mounts.values()].map((mount) => ({
        label: displayPath(mount.rootPath),
        submenu: [
          { label: 'Show Folder', click: () => run(async () => this.revealMount(mount.uri)) },
          { label: 'Forget Folder', click: () => run(() => this.forgetMount(mount.uri)) },
        ],
      })),
      ...[...this.unavailable.values()].map((grant) => ({
        label: `${displayPath(grant.rootPath)} (unavailable)`,
        submenu: [
          { label: 'Forget Folder', click: () => run(() => this.forgetUnavailableGrant(grant.id)) },
        ],
      })),
      ...(this.mounts.size + this.unavailable.size === 0
        ? [{ label: 'No folders allowed', enabled: false }]
        : []),
    ]).popup({ window: parent })
  }

  /** The root of a remembered grant covering `path` that the user must allow again, if any. */
  unconfirmedRootFor(path: string): string | undefined {
    for (const grant of this.unavailable.values()) {
      if (this.unconfirmed.has(grant.id) && isWithinRoot(grant.rootPath, path)) {
        return grant.rootPath
      }
    }
    return undefined
  }

  private listMounts(): LocalFilesystemData {
    return { mounts: [...this.mounts.values()].map((mount) => this.publicMount(mount)) }
  }

  private publicMount(mount: GrantedMount): LocalFilesystemMount {
    return {
      id: mount.id,
      name: mount.name,
      uri: mount.uri,
      remembered: mount.remembered,
    }
  }

  private async restoreRememberedMounts(): Promise<void> {
    if (!this.grantStore) return
    const generation = captureAccountDataGeneration()
    const grants = await this.grantStore.load()
    if (!isAccountDataGenerationCurrent(generation)) return
    let dropped = false
    for (const grant of grants) {
      if (
        !/^[a-zA-Z0-9-]{1,128}$/.test(grant.id) ||
        this.mounts.has(grant.id) ||
        this.unavailable.has(grant.id)
      ) {
        dropped = true
        continue
      }
      this.unavailable.set(grant.id, grant)
    }
    await this.reviveWaitingGrants(() => true)
    if (dropped && isAccountDataGenerationCurrent(generation)) {
      await runAccountDataMutation(generation, () => this.persistMounts())
    }
  }

  /**
   * Retries the waiting grants `select` picks. A share that stops answering keeps its retry
   * pending in the background, but callers wait at most {@link REVIVE_WAIT_MS} for it, so it
   * cannot hold up reads from folders that are available.
   */
  private async reviveWaitingGrants(
    select: (grant: PersistedLocalFilesystemGrant) => boolean
  ): Promise<void> {
    const attempts = [...this.unavailable.values()]
      .filter(select)
      .map((grant) => this.reviveOnce(grant))
    if (attempts.length === 0) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.all(attempts),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, REVIVE_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
  }

  /**
   * Queues one retry per waiting grant; the stored grant set is rewritten when it changes. Each
   * retry can block a thread of libuv's shared pool (4 by default) on a hung share, so they run
   * one at a time, and one that stalls holds the queue only until any earlier stalled retry ends:
   * at most two hold threads, and a single hung share never blocks the others.
   */
  private reviveOnce(grant: PersistedLocalFilesystemGrant): Promise<void> {
    const inFlight = this.reviving.get(grant.id)
    if (inFlight) return inFlight
    const generation = captureAccountDataGeneration()
    const attempt = this.reviveQueue
      .then(() => this.reviveGrant(grant, generation))
      .then(async (changed) => {
        if (changed && isAccountDataGenerationCurrent(generation)) {
          await runAccountDataMutation(generation, () => this.persistMounts())
        }
      })
      .catch((error) =>
        logger.warn('Could not restore a remembered folder', { error: getErrorMessage(error) })
      )
      .finally(() => this.reviving.delete(grant.id))
    this.reviveQueue = this.reviveQueue.then(() => this.releaseReviveSlot(attempt))
    this.reviving.set(grant.id, attempt)
    return attempt
  }

  /** Resolves when the next queued retry may start: once `attempt` ends, or once it stalls. */
  private async releaseReviveSlot(attempt: Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    const settled = await Promise.race([
      attempt.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), REVIVE_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
    if (settled) return
    const earlier = this.stalledRevive
    this.stalledRevive = attempt
    await earlier
  }

  /** Activates, keeps, or drops one waiting grant; returns whether the stored grants changed. */
  private async reviveGrant(
    grant: PersistedLocalFilesystemGrant,
    generation: number
  ): Promise<boolean> {
    const stopAccessing = grant.bookmark ? this.startAccessingBookmark(grant.bookmark) : undefined
    const expected =
      grant.dev === undefined || grant.ino === undefined
        ? undefined
        : { dev: BigInt(grant.dev), ino: BigInt(grant.ino), volume: grant.volume }
    const identity = await confirmGrantIdentity(grant.rootPath, expected)
    if (!isAccountDataGenerationCurrent(generation) || this.unavailable.get(grant.id) !== grant) {
      stopAccessing?.()
      return false
    }
    if (identity === 'unavailable' || identity === 'unconfirmed') {
      stopAccessing?.()
      if (identity === 'unconfirmed') this.unconfirmed.add(grant.id)
      else this.unconfirmed.delete(grant.id)
      return false
    }
    this.unavailable.delete(grant.id)
    this.unconfirmed.delete(grant.id)
    if (identity === 'replaced') {
      stopAccessing?.()
      return true
    }
    this.mounts.set(grant.id, {
      id: grant.id,
      name: basename(grant.rootPath) || grant.name || 'Local files',
      uri: localUri(grant.id),
      rootPath: grant.rootPath,
      ...identity,
      remembered: true,
      ...(grant.bookmark ? { bookmark: grant.bookmark } : {}),
      ...(stopAccessing ? { stopAccessing } : {}),
    })
    return grant.volume === undefined
  }

  private persistedGrant(mount: GrantedMount): PersistedLocalFilesystemGrant {
    return {
      id: mount.id,
      name: mount.name,
      rootPath: mount.rootPath,
      dev: mount.dev.toString(),
      ino: mount.ino.toString(),
      volume: mount.volume,
      ...(mount.bookmark ? { bookmark: mount.bookmark } : {}),
    }
  }

  private persistedMounts(): PersistedLocalFilesystemGrant[] {
    return [
      ...[...this.mounts.values()].map((mount) => this.persistedGrant(mount)),
      ...this.unavailable.values(),
    ]
  }

  private async persistMounts(): Promise<boolean> {
    if (!this.grantStore) return false
    try {
      if (this.mounts.size === 0 && this.unavailable.size === 0) {
        await this.grantStore.clear()
        return true
      }
      const remembered = await this.grantStore.save(this.persistedMounts())
      if (remembered) {
        for (const mount of this.mounts.values()) {
          mount.remembered = true
        }
      }
      return remembered
    } catch {
      return false
    }
  }

  private async forgetMount(uri: string): Promise<LocalFilesystemData> {
    const generation = captureAccountDataGeneration()
    const { mount } = this.parseUri(uri)
    mount.stopAccessing?.()
    this.mounts.delete(mount.id)
    await this.persistForgotten(generation)
    return { forgotten: true }
  }

  private async forgetUnavailableGrant(id: string): Promise<void> {
    const generation = captureAccountDataGeneration()
    this.unconfirmed.delete(id)
    if (!this.unavailable.delete(id)) return
    await this.persistForgotten(generation)
  }

  private async persistForgotten(generation: number): Promise<void> {
    await runAccountDataMutation(generation, async () => {
      const persisted = await this.persistMounts()
      if (!persisted && this.grantStore) {
        // Fail closed: if an updated encrypted grant set cannot be written,
        // remove the store so a revoked mount cannot return after restart.
        await this.grantStore.clear()
        for (const remaining of this.mounts.values()) {
          remaining.remembered = false
        }
      }
    })
  }

  /**
   * Opens the grant's root in the OS file manager. Only a URI that resolves to
   * a live grant can be revealed, so this exposes nothing the renderer could not
   * already read.
   */
  private revealMount(uri: string): LocalFilesystemData {
    const { mount } = this.parseUri(uri)
    shell.showItemInFolder(mount.rootPath)
    return { revealed: true }
  }

  /**
   * Resolves a granted `user-local/…` file the browser agent attaches to a page. It applies the
   * same VFS mapping and realpath containment as reads and returns an open handle so later path
   * replacements cannot redirect the upload. The caller owns and must close the handle, and must
   * enforce the byte limit while reading because the file can grow after its initial size check.
   * Rechecks containment and identity after opening; Node's path-based lookups cannot make
   * ancestor resolution atomic.
   */
  async resolveGrantedFile(
    vfsPath: string,
    maxBytes: number
  ): Promise<{ handle: FileHandle; name: string; size: number }> {
    const uri = this.uriForVfsPath(vfsPath)
    if (!uri) {
      throw new LocalFilesystemError(
        'MOUNT_NOT_FOUND',
        'That local folder is not shared with Sim. Ask the user to select it again.'
      )
    }
    const resolved = await this.resolveUri(uri)
    const handle = await open(
      resolved.realPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
    try {
      const metadata = await handle.stat()
      if (!metadata.isFile()) {
        throw new LocalFilesystemError('NOT_A_FILE', 'The local path is not a file.')
      }
      const verified = await this.resolveUri(uri)
      const currentMetadata = await lstat(verified.realPath)
      if (
        verified.realPath !== resolved.realPath ||
        !currentMetadata.isFile() ||
        metadata.dev !== currentMetadata.dev ||
        metadata.ino !== currentMetadata.ino
      ) {
        throw new LocalFilesystemError(
          'ACCESS_DENIED',
          'The local file changed while it was being opened. Try again.'
        )
      }
      if (metadata.size > maxBytes) {
        throw new LocalFilesystemError(
          'FILE_TOO_LARGE',
          `The local file exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MB upload limit.`
        )
      }
      return { handle, name: basename(resolved.realPath), size: metadata.size }
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  /** Maps a `user-local/<name>--<id>/…` VFS path onto its granted mount's localfs URI. */
  private uriForVfsPath(path: unknown): string | null {
    if (typeof path !== 'string') return null
    for (const mount of this.mounts.values()) {
      const root = mountVfsRoot(mount)
      if (path === root) return mount.uri
      if (path.startsWith(`${root}/`)) return `${mount.uri}${path.slice(root.length + 1)}`
    }
    return null
  }

  private parseUri(uri: string): { mount: GrantedMount; relativePath: string } {
    if (!uri.startsWith('localfs://')) {
      throw new LocalFilesystemError('INVALID_URI', 'The localfs URI is invalid.')
    }
    const rawPathSegments = uri.slice('localfs://'.length).split('/').slice(1)
    for (const rawSegment of rawPathSegments) {
      let decodedSegment: string
      try {
        decodedSegment = decodeURIComponent(rawSegment)
      } catch {
        throw new LocalFilesystemError('INVALID_URI', 'The localfs URI is invalid.')
      }
      if (decodedSegment === '.' || decodedSegment === '..') {
        throw new LocalFilesystemError(
          'ACCESS_DENIED',
          'The requested path is outside the selected folder.'
        )
      }
    }

    let parsed: URL
    try {
      parsed = new URL(uri)
    } catch {
      throw new LocalFilesystemError('INVALID_URI', 'The localfs URI is invalid.')
    }
    if (
      parsed.protocol !== 'localfs:' ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.search ||
      parsed.hash
    ) {
      throw new LocalFilesystemError('INVALID_URI', 'The localfs URI is invalid.')
    }

    const mount = this.mounts.get(parsed.hostname)
    if (!mount) {
      if (!this.unavailable.has(parsed.hostname)) throw mountNotFound()
      throw this.unconfirmed.has(parsed.hostname) ? folderNeedsConsent() : folderUnavailable()
    }

    const encodedSegments = parsed.pathname.split('/').filter(Boolean)
    const segments = encodedSegments.map((segment) => {
      let decoded: string
      try {
        decoded = decodeURIComponent(segment)
      } catch {
        throw new LocalFilesystemError('INVALID_URI', 'The localfs URI is invalid.')
      }
      if (
        !decoded ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.includes('/') ||
        (sep === '\\' && decoded.includes('\\')) ||
        decoded.includes('\0')
      ) {
        throw new LocalFilesystemError('INVALID_URI', 'The localfs URI is invalid.')
      }
      return decoded
    })
    return { mount, relativePath: segments.join('/') }
  }

  private async resolveUri(uri: string): Promise<ResolvedLocalPath> {
    const { mount, relativePath } = this.parseUri(uri)
    await this.assertMountCurrent(mount)
    const lexicalPath = resolve(mount.rootPath, ...relativePath.split('/').filter(Boolean))
    if (!isWithinRoot(mount.rootPath, lexicalPath)) {
      throw new LocalFilesystemError(
        'ACCESS_DENIED',
        'The requested path is outside the selected folder.'
      )
    }
    const realPath = await realpath(lexicalPath)
    if (!isWithinRoot(mount.rootPath, realPath)) {
      throw new LocalFilesystemError(
        'ACCESS_DENIED',
        'The requested path is outside the selected folder.'
      )
    }
    await this.assertMountCurrent(mount)
    return { mount, relativePath, lexicalPath, realPath }
  }

  private async listDirectory(uri: string): Promise<LocalFilesystemData> {
    const resolvedPath = await this.resolveUri(uri)
    const directoryStat = await stat(resolvedPath.realPath)
    if (!directoryStat.isDirectory()) {
      throw new LocalFilesystemError('NOT_A_DIRECTORY', 'The localfs URI is not a directory.')
    }

    const { entries: directoryEntries, truncated } = await selectDirectoryEntries(
      resolvedPath.realPath,
      MAX_LIST_ENTRIES
    )

    const entries: LocalFilesystemEntry[] = []
    for (let index = 0; index < directoryEntries.length; index += LIST_METADATA_BATCH_SIZE) {
      const batch = directoryEntries.slice(index, index + LIST_METADATA_BATCH_SIZE)
      const items = await Promise.all(
        batch.map(async (directoryEntry): Promise<LocalFilesystemEntry | null> => {
          try {
            const childRelativePath = [resolvedPath.relativePath, directoryEntry.name]
              .filter(Boolean)
              .join('/')
            const metadata = await lstat(resolve(resolvedPath.realPath, directoryEntry.name))
            return {
              name: directoryEntry.name,
              uri: localUri(resolvedPath.mount.id, childRelativePath),
              kind: entryKind(directoryEntry),
              size: metadata.size,
              modifiedAt: metadata.mtime.toISOString(),
            }
          } catch {
            return null
          }
        })
      )
      for (const item of items) {
        if (item) entries.push(item)
      }
    }
    return { entries, truncated }
  }

  private async glob(
    uri: string,
    pattern: string,
    rawPathPrefix?: unknown,
    signal?: AbortSignal
  ): Promise<LocalFilesystemData> {
    throwIfAborted(signal)
    if (rawPathPrefix !== undefined && typeof rawPathPrefix !== 'string') {
      throw new LocalFilesystemError('INVALID_REQUEST', 'pathPrefix must be a string.')
    }
    const pathPrefix = typeof rawPathPrefix === 'string' ? stripTrailingSlashes(rawPathPrefix) : ''
    const matcher = compileGlob(pattern)
    const resolvedPath = await this.resolveUri(uri)
    const baseStat = await stat(resolvedPath.realPath)
    if (!baseStat.isDirectory()) {
      throw new LocalFilesystemError('NOT_A_DIRECTORY', 'The localfs URI is not a directory.')
    }

    const entries: LocalFilesystemEntry[] = []
    let scanned = 0
    let truncated = false
    const stack = [{ path: resolvedPath.realPath, relativeFromBase: '', depth: 0 }]

    while (stack.length > 0 && !truncated) {
      throwIfAborted(signal)
      const current = stack.pop()
      if (!current) break
      const remaining = MAX_SCAN_ENTRIES - scanned
      if (remaining <= 0) {
        truncated = true
        break
      }
      const selection = await selectDirectoryEntries(current.path, remaining, signal)
      scanned += selection.entries.length
      const childDirectories: Array<{ path: string; relativeFromBase: string; depth: number }> = []
      for (const child of selection.entries) {
        throwIfAborted(signal)
        const relativeFromBase = [current.relativeFromBase, child.name].filter(Boolean).join('/')
        const childPath = resolve(current.path, child.name)
        const mountRelativePath = [resolvedPath.relativePath, relativeFromBase]
          .filter(Boolean)
          .join('/')

        const candidatePath = pathPrefix ? `${pathPrefix}/${relativeFromBase}` : relativeFromBase
        if (matcher(candidatePath)) {
          const metadata = await lstat(childPath)
          entries.push({
            name: child.name,
            uri: localUri(resolvedPath.mount.id, mountRelativePath),
            kind: entryKind(child),
            size: metadata.size,
            modifiedAt: metadata.mtime.toISOString(),
          })
          if (entries.length >= MAX_GLOB_RESULTS) {
            truncated = true
            break
          }
        }

        if (child.isDirectory() && !child.isSymbolicLink() && current.depth < MAX_SCAN_DEPTH) {
          childDirectories.push({
            path: childPath,
            relativeFromBase,
            depth: current.depth + 1,
          })
        }
      }
      if (selection.truncated) {
        truncated = true
        break
      }
      for (let index = childDirectories.length - 1; index >= 0; index--) {
        stack.push(childDirectories[index])
      }
    }

    entries.sort((a, b) => a.uri.localeCompare(b.uri))
    return { entries, truncated }
  }

  private async readText(
    uri: string,
    rawStartLine: unknown,
    rawLineCount: unknown,
    signal?: AbortSignal
  ): Promise<LocalFilesystemData> {
    throwIfAborted(signal)
    const startLine = parsePositiveInteger(rawStartLine, 'startLine', 1, Number.MAX_SAFE_INTEGER)
    const lineCount = parsePositiveInteger(
      rawLineCount,
      'lineCount',
      DEFAULT_READ_LINES,
      MAX_READ_LINES
    )
    const resolvedPath = await this.resolveUri(uri)
    const fileStat = await stat(resolvedPath.realPath)
    if (!fileStat.isFile()) {
      throw new LocalFilesystemError('NOT_A_FILE', 'The localfs URI is not a file.')
    }
    if (fileStat.size > MAX_TEXT_FILE_BYTES) {
      throw new LocalFilesystemError(
        'FILE_TOO_LARGE',
        'The file is too large to read through user-local/.'
      )
    }

    const buffer = await readFile(resolvedPath.realPath, { signal })
    throwIfAborted(signal)
    const content = decodeTextFile(buffer)
    if (content === null) {
      throw new LocalFilesystemError(
        'BINARY_FILE',
        'The file is binary and cannot be read through user-local/.'
      )
    }
    const lines = content.length === 0 ? [] : content.split(/\r?\n/)
    const selectedLines = lines.slice(startLine - 1, startLine - 1 + lineCount)
    const endLine = selectedLines.length === 0 ? 0 : startLine + selectedLines.length - 1
    return {
      uri,
      content: selectedLines.join('\n'),
      startLine,
      endLine,
      totalLines: lines.length,
    }
  }

  private async grep(
    uri: string,
    request: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<LocalFilesystemData> {
    throwIfAborted(signal)
    const rawPattern = request.pattern
    const rawQuery = request.query
    if (rawPattern !== undefined && typeof rawPattern !== 'string') {
      throw new LocalFilesystemError('INVALID_REQUEST', 'pattern must be a string.')
    }
    if (rawQuery !== undefined && typeof rawQuery !== 'string') {
      throw new LocalFilesystemError('INVALID_REQUEST', 'query must be a string.')
    }
    const expression = rawPattern ?? rawQuery
    if (typeof expression !== 'string' || expression.length < 1 || expression.length > 1000) {
      throw new LocalFilesystemError('INVALID_REQUEST', 'grep pattern is invalid.')
    }
    if (request.include !== undefined && typeof request.include !== 'string') {
      throw new LocalFilesystemError('INVALID_REQUEST', 'include must be a glob string.')
    }
    if (request.caseSensitive !== undefined && typeof request.caseSensitive !== 'boolean') {
      throw new LocalFilesystemError('INVALID_REQUEST', 'caseSensitive must be a boolean.')
    }
    const outputMode = request.outputMode ?? 'content'
    if (!['content', 'files_with_matches', 'count'].includes(String(outputMode))) {
      throw new LocalFilesystemError('INVALID_REQUEST', 'outputMode is invalid.')
    }
    if (request.lineNumbers !== undefined && typeof request.lineNumbers !== 'boolean') {
      throw new LocalFilesystemError('INVALID_REQUEST', 'lineNumbers must be a boolean.')
    }
    const rawContext = request.context ?? 0
    if (
      !Number.isInteger(rawContext) ||
      (rawContext as number) < 0 ||
      (rawContext as number) > MAX_GREP_CONTEXT
    ) {
      throw new LocalFilesystemError(
        'INVALID_REQUEST',
        `context must be an integer from 0 to ${MAX_GREP_CONTEXT}.`
      )
    }
    const contextLines = rawContext as number
    const maxResults = parsePositiveInteger(
      request.maxResults,
      'maxResults',
      DEFAULT_GREP_RESULTS,
      MAX_GREP_RESULTS
    )

    const include = typeof request.include === 'string' ? request.include : '**/*'
    const matcher = compileGlob(include)
    const ignoreCase = request.caseSensitive !== true
    if (rawPattern !== undefined && !safeRegex(expression)) {
      throw new LocalFilesystemError(
        'INVALID_REQUEST',
        'grep pattern was rejected because it may cause catastrophic backtracking.'
      )
    }
    let regex: RegExp
    try {
      regex =
        rawPattern !== undefined
          ? new RegExp(expression, ignoreCase ? 'i' : '')
          : new RegExp(escapeRegExp(expression), ignoreCase ? 'i' : '')
    } catch {
      // An empty result set would tell the model the string appears nowhere in
      // the user's files — a factual claim it will act on, when in truth the
      // search never ran.
      throw new LocalFilesystemError(
        'INVALID_REQUEST',
        'grep pattern is not a valid regular expression.'
      )
    }
    const resolvedPath = await this.resolveUri(uri)
    const baseStat = await stat(resolvedPath.realPath)
    if (!baseStat.isDirectory() && !baseStat.isFile()) {
      throw new LocalFilesystemError('NOT_A_FILE', 'The localfs URI is not searchable.')
    }

    const matches: LocalFilesystemGrepMatch[] = []
    const files: string[] = []
    const counts: Array<{ uri: string; count: number }> = []
    let scanned = 0
    let scannedBytes = 0
    let truncated = false
    const stack = baseStat.isDirectory()
      ? [{ path: resolvedPath.realPath, relativeFromBase: '', depth: 0 }]
      : []

    const inspectFile = async (childPath: string, relativeFromBase: string): Promise<void> => {
      throwIfAborted(signal)
      if (baseStat.isDirectory() && !matcher(relativeFromBase)) return
      const fileStat = await stat(childPath)
      if (fileStat.size > MAX_TEXT_FILE_BYTES) return
      if (scannedBytes + fileStat.size > MAX_GREP_SCAN_BYTES) {
        truncated = true
        return
      }
      scannedBytes += fileStat.size
      const buffer = await readFile(childPath, { signal })
      const content = decodeTextFile(buffer)
      if (content === null) return
      const mountRelativePath = baseStat.isFile()
        ? resolvedPath.relativePath
        : [resolvedPath.relativePath, relativeFromBase].filter(Boolean).join('/')
      const resultUri = localUri(resolvedPath.mount.id, mountRelativePath)

      if (outputMode === 'files_with_matches') {
        regex.lastIndex = 0
        if (regex.test(content)) files.push(resultUri)
        return
      }

      const lines = content.split(/\r?\n/)
      let count = 0
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        throwIfAborted(signal)
        regex.lastIndex = 0
        if (!regex.test(lines[lineIndex])) continue
        count++
        if (outputMode !== 'content') continue

        const contextStart = Math.max(0, lineIndex - contextLines)
        const contextEnd = Math.min(lines.length - 1, lineIndex + contextLines)
        for (let contextIndex = contextStart; contextIndex <= contextEnd; contextIndex++) {
          const line = lines[contextIndex]
          matches.push({
            uri: resultUri,
            line: request.lineNumbers === false ? 0 : contextIndex + 1,
            text: truncate(line, MAX_GREP_LINE_LENGTH, '…'),
          })
          if (matches.length >= maxResults) {
            truncated = true
            return
          }
        }
      }
      if (outputMode === 'count' && count > 0) {
        counts.push({ uri: resultUri, count })
      }
    }

    if (baseStat.isFile()) {
      await inspectFile(resolvedPath.realPath, basename(resolvedPath.realPath))
    }

    while (stack.length > 0 && !truncated) {
      throwIfAborted(signal)
      const current = stack.pop()
      if (!current) break
      const remaining = MAX_SCAN_ENTRIES - scanned
      if (remaining <= 0) {
        truncated = true
        break
      }
      const selection = await selectDirectoryEntries(current.path, remaining, signal)
      scanned += selection.entries.length
      const childDirectories: Array<{ path: string; relativeFromBase: string; depth: number }> = []
      for (const child of selection.entries) {
        throwIfAborted(signal)
        const relativeFromBase = [current.relativeFromBase, child.name].filter(Boolean).join('/')
        const childPath = resolve(current.path, child.name)
        if (child.isDirectory() && !child.isSymbolicLink() && current.depth < MAX_SCAN_DEPTH) {
          childDirectories.push({
            path: childPath,
            relativeFromBase,
            depth: current.depth + 1,
          })
          continue
        }
        if (!child.isFile()) continue
        await inspectFile(childPath, relativeFromBase)
        if (truncated) break
        const resultCount =
          outputMode === 'files_with_matches'
            ? files.length
            : outputMode === 'count'
              ? counts.length
              : matches.length
        if (resultCount >= maxResults) {
          truncated = true
          break
        }
      }
      if (selection.truncated) {
        truncated = true
        break
      }
      for (let index = childDirectories.length - 1; index >= 0; index--) {
        stack.push(childDirectories[index])
      }
    }

    if (outputMode === 'files_with_matches') {
      files.sort()
      return { files: files.slice(0, maxResults), truncated }
    }
    if (outputMode === 'count') {
      counts.sort((a, b) => a.uri.localeCompare(b.uri))
      return { counts: counts.slice(0, maxResults), truncated }
    }
    matches.sort((a, b) => a.uri.localeCompare(b.uri) || a.line - b.line)
    return { matches, truncated }
  }

  private async statPath(uri: string): Promise<LocalFilesystemData> {
    const resolvedPath = await this.resolveUri(uri)
    const metadata = await lstat(resolvedPath.lexicalPath)
    return {
      name: basename(resolvedPath.lexicalPath) || resolvedPath.mount.name,
      uri,
      kind: entryKind(metadata),
      size: metadata.size,
      modifiedAt: metadata.mtime.toISOString(),
    }
  }
}
