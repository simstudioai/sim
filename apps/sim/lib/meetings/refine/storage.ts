import { db } from '@sim/db'
import { meetingAudio } from '@sim/db/schema'
import { describeError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { and, eq } from 'drizzle-orm'
import { MEETING_AUDIO_CONTENT_TYPE, REFINE_URL_TTL_MS } from '@/lib/meetings/refine/constants'
import { type PendingUpload, uploadIdOf } from '@/lib/meetings/refine/schedule'
import { deleteFile, generatePresignedDownloadUrl } from '@/lib/uploads/core/storage-service'
import {
  createPutProviderTransfer,
  headProviderObject,
  uploadStorageProvider,
} from '@/lib/uploads/upload-session/provider'

const CONTEXT = 'meeting-audio'

/** Where the recorder puts a track's audio: a create-only PUT of exactly its size, briefly valid. */
interface AudioUpload {
  track: PendingUpload['track']
  url: string
  headers: Record<string, string>
  expiresAt: string
}

/** Signs the uploads still owed. Only storage ElevenLabs can read is ever asked for audio. */
export async function signAudioUploads(uploads: PendingUpload[]): Promise<AudioUpload[]> {
  const provider = uploadStorageProvider()
  return Promise.all(
    uploads.map(async ({ track, storageKey, bytes }) => {
      const transfer = await createPutProviderTransfer({
        provider,
        key: storageKey,
        contentType: MEETING_AUDIO_CONTENT_TYPE,
        fileSize: bytes,
        context: CONTEXT,
        uploadId: uploadIdOf(storageKey),
        uploadToken: '',
        expiresAt: new Date(Date.now() + REFINE_URL_TTL_MS),
        metadata: {},
        // S3 and GCS refuse any other size; Azure cannot be told to, so its size is checked by
        // the report's HEAD, and a mismatch deleted at once.
        bindsSize: true,
      })
      return { track, url: transfer.url, headers: transfer.headers, expiresAt: transfer.expiresAt }
    })
  )
}

/**
 * Whether the object stored for an upload is that upload, whole: its size, type and identity. A
 * storage error throws, so the recorder asks again rather than its audio being thrown away.
 */
export async function isUploadedWhole(storageKey: string, bytes: number): Promise<boolean> {
  const head = await headProviderObject({
    provider: uploadStorageProvider(),
    key: storageKey,
    context: CONTEXT,
  })
  return (
    head !== null &&
    head.size === bytes &&
    head.contentType === MEETING_AUDIO_CONTENT_TYPE &&
    head.uploadId === uploadIdOf(storageKey)
  )
}

/** A URL ElevenLabs can read the audio from, for as long as a transcription may take to start. */
export function audioReadUrl(storageKey: string): Promise<string> {
  return generatePresignedDownloadUrl(storageKey, CONTEXT, REFINE_URL_TTL_MS / 1_000)
}

/** Deletes the audio; one already gone is fine. */
export async function deleteAudio(storageKey: string): Promise<void> {
  try {
    await deleteFile({ key: storageKey, context: CONTEXT })
  } catch (error) {
    const { code } = describeError(error)
    const gone =
      code === 'ENOENT' ||
      code === 'BlobNotFound' ||
      code === 'NoSuchKey' ||
      (isRecordLike(error) && error.statusCode === 404)
    if (!gone) throw error
  }
}

/**
 * Deletes a row's audio from storage, and records that it is gone once its upload URL can no
 * longer write: until then an upload finishing late could store it again, so the row stays with
 * the audio sweep, which deletes it again.
 */
export async function deleteStoredAudio(row: {
  meetingId: string
  capture: number
  track: 'me' | 'others'
  storageKey: string
  createdAt: Date
}): Promise<void> {
  await deleteAudio(row.storageKey)
  if (Date.now() < row.createdAt.getTime() + REFINE_URL_TTL_MS) return
  await db
    .update(meetingAudio)
    .set({ objectDeletedAt: new Date() })
    .where(
      and(
        eq(meetingAudio.meetingId, row.meetingId),
        eq(meetingAudio.capture, row.capture),
        eq(meetingAudio.track, row.track)
      )
    )
}
