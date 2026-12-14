import {
  createPartFromUri,
  type GenerateContentResponse,
  GoogleGenAI,
  type Part,
  ThinkingLevel,
} from '@google/genai'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import {
  HostedKeyRequiresPaidPlanError,
  mayUseHostedKey,
} from '@/lib/billing/core/hosted-key-access'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { resolveGeminiImageKey } from '@/lib/knowledge/documents/image-extraction-gemini'
import {
  recordServiceCost,
  recordServiceMeteringFailure,
} from '@/lib/mothership/billing/service-observer'
import { getContentType } from '@/lib/uploads/utils/file'
import { normalizeMimeType } from '@/lib/uploads/utils/mime'
import { type ProviderFileRemoval, uploadGeminiBlob } from '@/providers/file-attachments.server'
import { getProviderFileAttachment, INLINE_ATTACHMENT_MAX_BYTES } from '@/providers/models'
import { calculateCost } from '@/providers/utils'

const logger = createLogger('ObserveMedia')

/** The Gemini model that listens to and watches attachments for the assistant. */
const MEDIA_UNDERSTANDING_MODEL = 'gemini-3.8-flash'

/** The service name the worker bills hosted Gemini media reads under, at its standard markup. */
const MEDIA_SERVICE = 'gemini_media'

/** The largest file sent, matching what agent blocks may send Gemini. */
const MEDIA_MAX_BYTES = getProviderFileAttachment('google').maxBytes

/** Long transcripts fit; a reply cut here is marked truncated. */
const MAX_OUTPUT_TOKENS = 32_768

/** Gemini rejects Matroska even though Sim accepts it as an upload. */
const UNSUPPORTED_MEDIA_TYPES = new Set(['video/x-matroska'])

type MediaKind = 'audio' | 'video'

const MEDIA_KINDS: Record<
  MediaKind,
  { prompt: string; verb: string; action: string; derivedFrom: string }
> = {
  audio: {
    prompt:
      'Transcribe this audio verbatim. Label speakers (Speaker 1, Speaker 2, ...) when there is more than one, and add [MM:SS] timestamps at each change of speaker or topic. If there is no speech, describe what can be heard instead. Reply with the transcript only.',
    verb: 'transcribed',
    action: 'Transcribing audio',
    derivedFrom: 'audio-transcript',
  },
  video: {
    prompt:
      'Describe this video for someone who cannot watch it. Start with a short summary, then a timeline of what happens with [MM:SS] timestamps, including any on-screen text. End with a verbatim transcript of the speech under the heading "Transcript", labelling speakers, or "Transcript: none" when nobody speaks.',
    verb: 'watched',
    action: 'Watching video',
    derivedFrom: 'video-description',
  },
}

/** `audio` or `video` for an audio or video MIME type, otherwise `null`. */
export function understandableMediaKind(type: string): MediaKind | null {
  const kind = getContentType(normalizeMimeType(type))
  return kind === 'audio' || kind === 'video' ? kind : null
}

/** Who pays for a hosted read, and where its abort comes from. */
export interface MediaObservationScope {
  /** Absent for organization chats: no workspace key, and only an admitted payer may use Sim's. */
  workspaceId?: string
  billingAttribution?: BillingAttributionSnapshot
  signal?: AbortSignal
}

/** Gemini's account of a media file: a transcript, or a description with its transcript. */
export interface ObservedMedia {
  text: string
  /** Gemini stopped at its output limit before finishing. */
  truncated: boolean
  model: string
  derivedFrom: string
}

/**
 * `null` when the bytes may not leave for a provider: the caller keeps its binary answer, as
 * before. `reason` says why Gemini was not asked or could not answer.
 */
type MediaObservation = ({ ok: true } & ObservedMedia) | { ok: false; reason: string } | null

/**
 * Asks Gemini for an audio file's transcript, or a video's description with the transcript of its
 * speech. Uses the workspace's own Gemini key when it has one; Sim's hosted key only for a paid
 * payer, metered to the running tool call. The size, key and plan are checked before `load` runs,
 * so a read that cannot be answered never downloads the file. Never throws for a file Gemini
 * cannot read, a missing key, or a provider failure; a metering failure after a hosted read
 * propagates as itself.
 */
export async function observeMedia(
  file: {
    size: number
    type: string
    load: () => Promise<Buffer | null>
    /** The caller's own byte ceiling, when it asked for less than the media limit. */
    maxBytes?: number
  },
  kind: MediaKind,
  scope: MediaObservationScope
): Promise<MediaObservation> {
  const { prompt, verb, action, derivedFrom } = MEDIA_KINDS[kind]
  if (UNSUPPORTED_MEDIA_TYPES.has(normalizeMimeType(file.type))) {
    return {
      ok: false,
      reason: `Gemini cannot read this format; convert it to MP4 with run_code (ffmpeg) to have it ${verb}.`,
    }
  }
  if (file.size === 0) return { ok: false, reason: 'The file is empty.' }
  if (file.maxBytes !== undefined && file.size > file.maxBytes) {
    return { ok: false, reason: `The file is larger than the requested ${file.maxBytes} bytes.` }
  }
  if (file.size > MEDIA_MAX_BYTES) {
    return {
      ok: false,
      reason: `The file is larger than the ${Math.round(MEDIA_MAX_BYTES / (1024 * 1024))}MB that can be ${verb}.`,
    }
  }

  let key: Awaited<ReturnType<typeof resolveGeminiImageKey>>
  try {
    key = await resolveGeminiImageKey(scope.workspaceId)
    if (!key)
      return { ok: false, reason: 'No Gemini API key is configured to listen to or watch files.' }
    if (!key.isBYOK && !(await mayUseHostedKey(scope.workspaceId, scope.billingAttribution))) {
      return { ok: false, reason: new HostedKeyRequiresPaidPlanError(action).message }
    }
  } catch (error) {
    scope.signal?.throwIfAborted()
    logger.warn('Gemini access for a media file could not be resolved', {
      kind,
      error: getErrorMessage(error),
    })
    return { ok: false, reason: `Access to Gemini could not be checked for this ${kind} file.` }
  }

  const buffer = await file.load()
  if (!buffer) return null
  scope.signal?.throwIfAborted()

  const mimeType = normalizeMimeType(file.type)
  const ai = new GoogleGenAI({ apiKey: key.apiKey, httpOptions: { fetch: outboundFetch } })
  const removals: ProviderFileRemoval[] = []
  let response: GenerateContentResponse
  try {
    const media: Part =
      buffer.length <= INLINE_ATTACHMENT_MAX_BYTES
        ? { inlineData: { mimeType, data: buffer.toString('base64') } }
        : createPartFromUri(
            await uploadGeminiBlob(
              ai,
              new Blob([new Uint8Array(buffer)], { type: mimeType }),
              mimeType,
              kind,
              removals,
              scope.signal
            ),
            mimeType
          )
    scope.signal?.throwIfAborted()
    response = await ai.models.generateContent({
      model: MEDIA_UNDERSTANDING_MODEL,
      contents: [{ role: 'user', parts: [media, { text: prompt }] }],
      config: {
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: scope.signal,
      },
    })
  } catch (error) {
    scope.signal?.throwIfAborted()
    logger.warn('Gemini could not read a media file', { kind, error: getErrorMessage(error) })
    return { ok: false, reason: `Gemini could not read this ${kind} file.` }
  } finally {
    for (const remove of removals) void remove()
  }

  if (!key.isBYOK) {
    const usage = response.usageMetadata
    if (usage) {
      const { total } = calculateCost(
        MEDIA_UNDERSTANDING_MODEL,
        usage.promptTokenCount ?? 0,
        (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0)
      )
      await recordServiceCost(MEDIA_SERVICE, total)
    } else {
      await recordServiceMeteringFailure(
        `Hosted ${MEDIA_SERVICE} ${MEDIA_UNDERSTANDING_MODEL}: response had no usage metadata; reconciliation required`
      )
    }
  }

  const candidate = response.candidates?.[0]
  const text = response.text?.trim() ?? ''
  if (!text) {
    const blocked = candidate?.finishReason ?? response.promptFeedback?.blockReason
    return {
      ok: false,
      reason: blocked ? `Gemini returned no text (${blocked}).` : 'Gemini returned no text.',
    }
  }
  return {
    ok: true,
    text,
    truncated: candidate?.finishReason === 'MAX_TOKENS',
    model: MEDIA_UNDERSTANDING_MODEL,
    derivedFrom,
  }
}

/** Bytes holding resolved secrets never leave for a provider. */
export const SECRET_MEDIA_REASON: MediaObservation = {
  ok: false,
  reason: 'Not sent for transcription or description because the file may contain secrets.',
}

/** The binary answer's note, led by why the media was not transcribed or described. */
export function withMediaReason(media: MediaObservation, note: string): string {
  return media && !media.ok ? `${media.reason} ${note}` : note
}
