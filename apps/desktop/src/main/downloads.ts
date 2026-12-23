import { lstat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { createLogger } from '@sim/logger'
import { generateShortId } from '@sim/utils/id'
import type { DownloadItem, Session } from 'electron'
import { app, BrowserWindow } from 'electron'
import { isAgentWebContents } from '@/main/browser-agent/registry'
import type { EventRecorder } from '@/main/observability'
import { quarantineDownload } from '@/main/quarantine'
import { toWin32SafeFileName } from '@/main/win32-path'

const logger = createLogger('DesktopDownloads')

const MAX_FILENAME_LENGTH = 200
const MAX_DOWNLOAD_PATH_ATTEMPTS = 16
const DOWNLOAD_PATH_SUFFIX_LENGTH = 8

const MIME_EXTENSIONS: Record<string, string> = {
  'text/csv': '.csv',
  'application/json': '.json',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'text/plain': '.txt',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/svg+xml': '.svg',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
}

/**
 * C0 and C1 controls, plus the bidirectional marks and overrides that let a
 * name like `invoice\u202Efdp.exe` display as `invoiceexe.pdf`.
 */
const UNSAFE_FILENAME_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * Strips path separators, control characters and bidi overrides from a server-
 * or blob-suggested filename so it can never escape the chosen directory or
 * disguise its extension. On Windows it also becomes a name NTFS stores
 * exactly as spelled.
 */
export function sanitizeFilename(
  name: string,
  platform: NodeJS.Platform = process.platform
): string {
  const cleaned = name
    .replace(/[/\\]/g, '_')
    .replace(UNSAFE_FILENAME_CHARACTERS, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, MAX_FILENAME_LENGTH)
  if (platform !== 'win32') return cleaned
  const safe = toWin32SafeFileName(cleaned)
  return safe.length > MAX_FILENAME_LENGTH
    ? toWin32SafeFileName(cleaned.slice(0, MAX_FILENAME_LENGTH - 1))
    : safe
}

/**
 * Resolves the save-dialog default name. Blob downloads often arrive with no
 * usable filename — fall back to a timestamped name with a mime-derived
 * extension.
 */
export function suggestedFilename(
  rawName: string,
  mimeType: string,
  now: Date = new Date()
): string {
  const sanitized = sanitizeFilename(rawName)
  if (sanitized && sanitized !== 'download') {
    return sanitized
  }
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const extension = MIME_EXTENSIONS[mimeType] ?? ''
  return `download-${stamp}${extension}`
}

export interface UniqueDownloadPathOptions {
  /** Asynchronous filesystem seam used by tests and non-standard storage backends. */
  pathExists?: (path: string) => boolean | Promise<boolean>
  /** Atomically reserves a candidate against other allocations in this process. */
  reservePath?: (path: string) => boolean
  /** Stops an allocation whose owning download was torn down while I/O was pending. */
  isActive?: () => boolean
  /** Deterministic test seam for collision-resistant copy suffixes. */
  suffixForAttempt?: (attempt: number) => string
  maxAttempts?: number
}

async function downloadPathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function suffixedFilename(filename: string, suffix: string): string {
  const extension = extname(filename)
  const stem = basename(filename, extension)
  const marker = ` (${suffix})`
  const maxStemLength = Math.max(1, MAX_FILENAME_LENGTH - extension.length - marker.length)
  return `${stem.slice(0, maxStemLength)}${marker}${extension}`
}

/**
 * Asynchronously reserves a non-conflicting destination without blocking the
 * Electron main thread. The original filename remains the first choice; a
 * bounded number of collision-resistant alternatives avoids an unbounded scan
 * through attacker-controlled pre-existing copy names.
 */
export async function uniqueDownloadPath(
  directory: string,
  rawFilename: string,
  options: UniqueDownloadPathOptions = {}
): Promise<string | null> {
  const filename = sanitizeFilename(rawFilename) || 'download'
  const pathExists = options.pathExists ?? downloadPathExists
  const reservePath = options.reservePath ?? (() => true)
  const isActive = options.isActive ?? (() => true)
  const suffixForAttempt =
    options.suffixForAttempt ?? (() => generateShortId(DOWNLOAD_PATH_SUFFIX_LENGTH))
  const requestedAttempts = options.maxAttempts ?? MAX_DOWNLOAD_PATH_ATTEMPTS
  const maxAttempts = Math.max(
    1,
    Math.min(
      MAX_DOWNLOAD_PATH_ATTEMPTS,
      Number.isFinite(requestedAttempts)
        ? Math.trunc(requestedAttempts)
        : MAX_DOWNLOAD_PATH_ATTEMPTS
    )
  )

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (!isActive()) return null
    const suffix =
      attempt === 0
        ? ''
        : sanitizeFilename(suffixForAttempt(attempt)).slice(0, 32) ||
          generateShortId(DOWNLOAD_PATH_SUFFIX_LENGTH)
    const candidateFilename = attempt === 0 ? filename : suffixedFilename(filename, suffix)
    const candidate = join(directory, candidateFilename)
    if (await pathExists(candidate)) continue
    if (!isActive()) return null
    if (reservePath(candidate)) return candidate
  }
  return null
}

const activeAppDownloads = new Set<DownloadItem>()

/** App-window downloads (Files exports and saves) still receiving bytes, which a restart would cut off. */
export function countProgressingAppDownloads(): number {
  let count = 0
  for (const item of activeAppDownloads) {
    if (item.getState() === 'progressing') count += 1
  }
  return count
}

/** Windows flashing until focused, so several downloads finishing in the background share one listener. */
const flashingWindows = new WeakSet<BrowserWindow>()

/** The Windows counterpart of the Dock bounce: a taskbar flash for a backgrounded window. */
function flashUntilFocused(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed() || win.isFocused()) return
  if (!flashingWindows.has(win)) {
    flashingWindows.add(win)
    win.once('focus', () => {
      flashingWindows.delete(win)
      if (!win.isDestroyed()) win.flashFrame(false)
    })
  }
  win.flashFrame(true)
}

/**
 * Wires will-download so exports, blob URLs, and presigned-URL downloads all
 * get a native save dialog with a sensible default name, and completed
 * downloads bounce the Dock Downloads stack (or flash the taskbar button on
 * Windows).
 */
export function attachDownloadHandling(session: Session, events: EventRecorder): void {
  session.on('will-download', (_event, item, contents) => {
    if (contents && isAgentWebContents(contents)) return
    activeAppDownloads.add(item)
    const filename = suggestedFilename(item.getFilename(), item.getMimeType())
    item.setSaveDialogOptions({
      defaultPath: join(app.getPath('downloads'), filename),
    })
    item.once('done', (_doneEvent, state) => {
      activeAppDownloads.delete(item)
      if (state !== 'completed') {
        if (state === 'interrupted') {
          logger.warn('Download interrupted', { filename })
          events.record('load_failure', { kind: 'download-interrupted' })
        }
        return
      }
      // Chromium has already renamed the file to its final name; it is announced only once marked.
      void quarantineDownload(item.getSavePath(), item).then(() => {
        logger.info('Download completed', { filename })
        if (process.platform === 'darwin') {
          app.dock?.downloadFinished(item.getSavePath())
        } else if (process.platform === 'win32' && contents) {
          flashUntilFocused(BrowserWindow.fromWebContents(contents))
        }
      })
    })
  })
}
