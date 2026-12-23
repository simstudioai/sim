import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import type { DownloadItem } from 'electron'

const logger = createLogger('DesktopQuarantine')
/**
 * How long a download waits to be marked before it moves on unmarked, as on a
 * stalled volume. The native work keeps its threadpool thread until the volume answers.
 */
const QUARANTINE_TIMEOUT_MS = 5_000

interface NativeQuarantine {
  quarantineFile: (path: string, sourceUrl: string, referrerUrl: string) => Promise<boolean>
}

let native: NativeQuarantine | null | undefined
/**
 * Native marks run one at a time, each on a libuv thread that `fs` and DNS
 * lookups share, so a stalled volume ties up one thread at most.
 */
let marking = false
/** A mark outlived its deadline and still holds its thread; files skip marking until it ends. */
let markingStuck = false
/** Files waiting their turn, told whether to mark (false once the running mark is stuck). */
const waitingToMark: Array<(mark: boolean) => void> = []

function takeMarkingTurn(): Promise<boolean> {
  if (markingStuck) return Promise.resolve(false)
  if (!marking) {
    marking = true
    return Promise.resolve(true)
  }
  return new Promise((resolve) => waitingToMark.push(resolve))
}

function passMarkingTurn(): void {
  const next = waitingToMark.shift()
  if (next) next(true)
  else marking = false
}

/** Every waiting file skips marking rather than queue behind a stuck one. */
function markingGotStuck(write: Promise<boolean>): void {
  markingStuck = true
  for (const skip of waitingToMark.splice(0)) skip(false)
  const settled = () => {
    markingStuck = false
    passMarkingTurn()
  }
  void write.then(settled, settled)
}

function isNativeQuarantine(value: unknown): value is NativeQuarantine {
  return isRecordLike(value) && typeof value.quarantineFile === 'function'
}

function loadNative(): NativeQuarantine | null {
  if (native !== undefined) return native
  native = null
  try {
    const bridge: unknown = require(join(__dirname, 'native', 'quarantine.node'))
    if (isNativeQuarantine(bridge)) native = bridge
    else logger.warn('Native quarantine addon has an invalid interface')
  } catch (error) {
    logger.warn('Native quarantine addon is unavailable', { error: getErrorMessage(error) })
  }
  return native
}

/**
 * An address as the file's provenance records it: no credentials, a blob's
 * creator origin rather than its random id, and nothing for a `data:` URL,
 * whose whole content is the address, as Chrome records it. Unlike Chrome, no
 * query or fragment either, where presigned and tokenized links keep their
 * signatures, since the record travels with the file.
 */
function provenanceUrl(raw: string, redact: (text: string) => string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return ''
  }
  if (url.protocol === 'blob:' || url.protocol === 'filesystem:') {
    // A filesystem: URL's own origin is opaque; its creator is the URL inside it.
    const origin = url.protocol === 'blob:' ? url.origin : URL.parse(url.pathname)?.origin
    return origin && origin !== 'null' ? `${origin}/` : ''
  }
  if (url.origin === 'null') return ''
  // Redaction writes `[redacted]`, which is not valid in a path, so it is escaped.
  const path = redact(url.pathname).replace(/[[\]]/g, (bracket) => encodeURIComponent(bracket))
  return `${url.origin}${path}`
}

/**
 * Marks a finished download as coming from the internet, so macOS Gatekeeper
 * checks it on first open and Finder shows where it came from, as for a file
 * Chrome or Safari downloaded, which Electron does not do on macOS. Best
 * effort: a failure, no answer within {@link QUARANTINE_TIMEOUT_MS} of the
 * write starting (files are marked one at a time), or an earlier file still
 * stuck being marked is logged and never fails the download. `redact` strikes secrets from the recorded address.
 */
export async function quarantineDownload(
  path: string,
  item: DownloadItem,
  redact: (text: string) => string = (text) => text
): Promise<void> {
  if (process.platform !== 'darwin' || !process.versions.electron) return
  const bridge = loadNative()
  if (!bridge) return
  let timer: NodeJS.Timeout | undefined
  try {
    const referrer = provenanceUrl(item.getInitiatorOrigin(), redact)
    const source = provenanceUrl(item.getURLChain().at(-1) ?? item.getURL(), redact) || referrer
    if (!(await takeMarkingTurn())) throw new Error('An earlier file is still being marked')
    let write: Promise<boolean>
    try {
      write = bridge.quarantineFile(path, source, referrer === source ? '' : referrer)
    } catch (error) {
      passMarkingTurn()
      throw error
    }
    // The deadline runs from the write's start, so time spent waiting a turn never counts.
    let timedOut = false
    const marked = await Promise.race([
      write,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          reject(new Error('Marking the file timed out'))
        }, QUARANTINE_TIMEOUT_MS)
      }),
    ]).finally(() => {
      if (timedOut) markingGotStuck(write)
      else passMarkingTurn()
    })
    if (!marked) throw new Error('The file could not be marked')
  } catch (error) {
    logger.warn('Could not quarantine a download', {
      error: getErrorMessage(error),
      filename: item.getFilename(),
    })
  } finally {
    clearTimeout(timer)
  }
}
