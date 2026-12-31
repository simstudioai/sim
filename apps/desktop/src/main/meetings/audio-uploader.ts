/**
 * Sends a stopped meeting's audio where Sim said to, tells Sim how that went, and then deletes it
 * from this Mac whatever happened. Apart from the lines, so a slow upload holds up nothing else.
 */
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'
import { net } from 'electron'
import type { AudioTarget, AudioVault } from '@/main/meetings/audio-vault'
import type { AudioReport, AudioUpload, MeetingTarget } from '@/main/meetings/client'
import { MeetingRequestError } from '@/main/meetings/client'

const logger = createLogger('MeetingAudioUploader')

const BACKOFF = { baseMs: 2_000, maxMs: 30_000 }
/** Sim is told how an upload went for a while after its URL has expired, should it be away. */
const REPORT_GRACE_MS = 5 * 60_000

/** What the storage service answered; a network failure throws instead. */
export type PutAudio = (input: {
  url: string
  headers: Record<string, string>
  body: AsyncIterable<Uint8Array>
  bytes: number
  signal: AbortSignal
}) => Promise<number>

interface AudioUploaderDeps {
  vault: Pick<AudioVault, 'sealed' | 'read' | 'discard'>
  report(meeting: MeetingTarget, body: AudioReport): Promise<void>
  put: PutAudio
  /** Aborted at sign-out: stops an upload under way, and any more tries. */
  disposal: AbortSignal
}

/** Whether trying again could go differently. */
const isTransientStatus = (status: number) => status === 408 || status === 429 || status >= 500

/** The audio of a capture never leaves this Mac but by Sim's own upload URL, and then is gone. */
export class AudioUploader {
  constructor(private readonly deps: AudioUploaderDeps) {}

  /** Sends what Sim asked for; deletes the capture's audio once that is over, sent or not. */
  async upload(meeting: MeetingTarget, capture: number, uploads: AudioUpload[]): Promise<void> {
    const target: AudioTarget = { meetingId: meeting.id, capture }
    try {
      await Promise.all(uploads.map((upload) => this.send(meeting, target, upload)))
    } finally {
      await this.deps.vault.discard(meeting.id, capture)
    }
  }

  private async send(meeting: MeetingTarget, target: AudioTarget, upload: AudioUpload) {
    // A deadline that is not a time is taken as passed, never as one that leaves no wait at all.
    const expiresAt = Date.parse(upload.expiresAt)
    const deadline = Number.isFinite(expiresAt) ? expiresAt : 0
    const outcome = await this.put(target, upload, deadline)
    const audio = outcome === 'uploaded' ? this.deps.vault.sealed(target, upload.track) : null
    const body: AudioReport = audio
      ? {
          capture: target.capture,
          track: upload.track,
          outcome: 'uploaded',
          durationMs: audio.durationMs,
          bytes: audio.bytes,
          timeline: audio.timeline,
        }
      : { capture: target.capture, track: upload.track, outcome: 'unavailable' }
    await this.tell(meeting, body, Math.max(deadline, Date.now()) + REPORT_GRACE_MS)
  }

  private async put(
    target: AudioTarget,
    upload: AudioUpload,
    deadline: number
  ): Promise<'uploaded' | 'unavailable'> {
    const audio = this.deps.vault.sealed(target, upload.track)
    if (!audio) return 'unavailable'
    for (let attempt = 0; !this.deps.disposal.aborted; attempt++) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) return 'unavailable'
      let unreadable = false
      const vault = this.deps.vault
      const body = (async function* () {
        try {
          yield* vault.read(target, upload.track)
        } catch (error) {
          unreadable = true
          throw error
        }
      })()
      try {
        const status = await this.deps.put({
          url: upload.url,
          headers: upload.headers,
          body,
          bytes: audio.bytes,
          signal: AbortSignal.any([AbortSignal.timeout(remainingMs), this.deps.disposal]),
        })
        if (status >= 200 && status < 300) return 'uploaded'
        // The URL only creates: already there means an earlier try stored it, its answer lost.
        // Sim checks what storage holds before it takes it.
        if (status === 409 || status === 412) return 'uploaded'
        if (!isTransientStatus(status)) {
          logger.warn('Meeting audio was refused', { track: upload.track, status })
          return 'unavailable'
        }
      } catch (error) {
        if (unreadable || error instanceof UnsendableAudioError) {
          logger.error('Meeting audio could not be sent', { error: getErrorMessage(error) })
          return 'unavailable'
        }
        logger.warn('Meeting audio did not get through', { error: getErrorMessage(error) })
      }
      await sleep(Math.min(backoffWithJitter(attempt + 1, null, BACKOFF), remainingMs))
    }
    return 'unavailable'
  }

  /** Tells Sim, trying again while that could still help. */
  private async tell(meeting: MeetingTarget, body: AudioReport, until: number): Promise<void> {
    for (let attempt = 0; !this.deps.disposal.aborted && Date.now() < until; attempt++) {
      let retryAfterMs: number | null = null
      try {
        await this.deps.report(meeting, body)
        return
      } catch (error) {
        if (!(error instanceof MeetingRequestError) || !error.transient) {
          logger.warn('Sim did not take word of meeting audio', { error: getErrorMessage(error) })
          return
        }
        retryAfterMs = error.detail.retryAfterMs ?? null
      }
      await sleep(
        Math.min(
          backoffWithJitter(attempt + 1, retryAfterMs, BACKOFF),
          Math.max(until - Date.now(), 0)
        )
      )
    }
  }
}

/** A PUT that can never succeed as asked, so trying it again would only wait out the URL. */
class UnsendableAudioError extends Error {}

/**
 * PUTs the audio with Electron's network stack, so it goes through the Mac's proxy settings as the
 * rest of Sim Desktop does. The body is gathered first, at most a track's size cap, so storage gets
 * the exact `Content-Length` it signed for rather than a chunked upload it would refuse.
 */
export const putAudioOverNet: PutAudio = async ({ url, headers, body, bytes, signal }) => {
  if (new URL(url).protocol !== 'https:')
    throw new UnsendableAudioError('Audio goes over HTTPS only')
  const chunks: Uint8Array[] = []
  let gathered = 0
  for await (const chunk of body) {
    gathered += chunk.byteLength
    if (gathered > bytes) throw new UnsendableAudioError('The audio is larger than declared')
    chunks.push(chunk)
  }
  if (gathered !== bytes) throw new UnsendableAudioError('The audio is smaller than declared')
  const response = await net.fetch(url, {
    method: 'PUT',
    headers,
    body: Buffer.concat(chunks, bytes),
    credentials: 'omit',
    signal,
  })
  await response.body?.cancel().catch(() => {})
  return response.status
}
