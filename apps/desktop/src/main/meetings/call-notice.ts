/**
 * Posts the organization's recording notice in the chat of the call about to be recorded, through
 * the macOS Accessibility API, before the recording starts. Only Zoom's call window, and a Google
 * Meet or Microsoft Teams call's own page, are ever acted on.
 */
import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { type CallSurface, type CallTarget, callTargets } from '@/main/meetings/speaker-apps'

const logger = createLogger('MeetingCallNotice')

/** Beyond the native poster's own few seconds, for a post that never answers. */
const POST_TIMEOUT_MS = 10_000

/** `call-notice.node`, which posts in the call's chat. */
interface NoticePoster {
  post(request: string): Promise<string>
}

function isPoster(value: unknown): value is NoticePoster {
  return isRecordLike(value) && typeof value.post === 'function'
}

let poster: NoticePoster | null | undefined

/** The native poster, loaded at its first post; null where it cannot run. */
function loadPoster(): NoticePoster | null {
  if (poster !== undefined) return poster
  poster = null
  if (process.platform !== 'darwin') return poster
  try {
    const loaded: unknown = require(join(__dirname, 'native', 'call-notice.node'))
    if (!isPoster(loaded)) throw new Error('Not the notice poster')
    poster = loaded
  } catch (error) {
    logger.warn('The recording notice will not be posted in calls', {
      error: getErrorMessage(error),
    })
  }
  return poster
}

/** How one app's call took the notice, as the native poster says. */
async function postIn(loaded: NoticePoster, target: CallTarget, text: string): Promise<string> {
  let timer: NodeJS.Timeout | undefined
  try {
    const answer: unknown = JSON.parse(
      await Promise.race([
        loaded.post(JSON.stringify({ ...target, text })),
        new Promise<string>((resolve) => {
          timer = setTimeout(
            () => resolve(JSON.stringify({ status: 'timed_out' })),
            POST_TIMEOUT_MS
          )
        }),
      ])
    )
    return isRecordLike(answer) && typeof answer.status === 'string' ? answer.status : 'invalid'
  } catch (error) {
    logger.warn('Could not post the recording notice', { error: getErrorMessage(error) })
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Posts `text` in the chat of the call in one of `apps`, the call watcher's names for the apps in a
 * call now, and says where. An app that showed no call is passed over for the next, but once one
 * was acted on, no other is, so a notice is never posted twice. Once `signal` aborts, no other app
 * is tried; a post already under way finishes, as it cannot be stopped halfway.
 */
export async function postCallNotice(
  apps: readonly string[],
  text: string,
  signal: AbortSignal
): Promise<CallSurface | undefined> {
  const loaded = loadPoster()
  if (!loaded) return undefined
  const targets = callTargets(apps)
  let status = 'no_call'
  for (const target of targets) {
    if (signal.aborted) return undefined
    status = await postIn(loaded, target, text)
    if (status === 'posted') {
      logger.info('Posted the recording notice', { surface: target.surface })
      return target.surface
    }
    if (status !== 'no_call') break
  }
  logger.warn('The recording notice was not posted', { status, apps: targets.length })
  return undefined
}
