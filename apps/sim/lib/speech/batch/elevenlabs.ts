import { isRecordLike } from '@sim/utils/object'
import { z } from 'zod'
import { env } from '@/lib/core/config/env'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { readResponseTextWithLimit, tryParseJson } from '@/lib/core/utils/stream-limits'
import { ELEVENLABS_BATCH_MODEL } from '@/lib/speech/batch/catalog'

const ELEVENLABS_BATCH_URL = 'https://api.elevenlabs.io/v1/speech-to-text'
/** Far more than three hours of words with their timings come to. */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024
/** A refusal is a short JSON error; more is not read. */
const MAX_REFUSAL_BYTES = 16 * 1024
const MAX_REFUSAL_CHARACTERS = 300
/** ElevenLabs tells at most this many voices apart. */
const MAX_SPEAKERS = 32

/** Why a batch transcription failed, and whether trying again could help. */
export class BatchSpeechError extends Error {
  constructor(
    readonly reason: 'unconfigured' | 'unreachable' | 'refused' | 'invalid' | 'timed_out',
    readonly retryable: boolean,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'BatchSpeechError'
  }
}

interface BatchRequest {
  /** A URL ElevenLabs fetches the audio from itself, or the audio, for the evaluation harness. */
  source: { url: string } | { file: Blob; name: string }
  /** Tells voices apart and names them. The owner's own track is one person, so it does neither. */
  diarize: boolean
  keyterms: readonly string[]
  /** The most voices there can be, when known. */
  numSpeakers?: number
}

/**
 * A word as ElevenLabs timed it, in seconds from the start of the file. In languages written
 * without spaces, such as Japanese, Chinese and Thai, it is often a single character.
 */
export interface BatchWord {
  text: string
  /** Whether a space comes before it. */
  spaced: boolean
  start: number
  end: number
  speakerId: string | null
}

export interface BatchTranscript {
  words: BatchWord[]
  /** What voices are called, by speaker ID, where the conversation said so. */
  speakerNames: Record<string, string>
  /** The answer's top-level fields, so an evaluation can see what the provider sends. */
  fields: string[]
}

/**
 * The request for one track: word timings, the meeting's key terms, and voices told apart and named
 * on the other people's track. It keeps ElevenLabs' standard retention: zero retention on batch
 * needs an enterprise plan.
 */
export function buildBatchRequest(
  request: BatchRequest,
  endpoint = ELEVENLABS_BATCH_URL
): { url: string; body: FormData } {
  const body = new FormData()
  body.append('model_id', ELEVENLABS_BATCH_MODEL)
  if ('url' in request.source) body.append('source_url', request.source.url)
  else body.append('file', request.source.file, request.source.name)
  body.append('timestamps_granularity', 'word')
  body.append('tag_audio_events', 'false')
  if (request.diarize) {
    body.append('diarize', 'true')
    body.append('infer_speaker_names', 'true')
    if (request.numSpeakers !== undefined && request.numSpeakers > 0) {
      body.append('num_speakers', String(Math.min(request.numSpeakers, MAX_SPEAKERS)))
    }
  }
  for (const term of request.keyterms) body.append('keyterms', term)
  return { url: endpoint, body }
}

const wordSchema = z.object({
  text: z.string(),
  type: z.string(),
  start: z.number().nullish(),
  end: z.number().nullish(),
  speaker_id: z.string().nullish(),
})
const answerSchema = z.object({ words: z.array(z.unknown()) })

/**
 * Names the answer gives voices. Batch has no documented field for them, so both shapes ElevenLabs
 * uses elsewhere are read: a map by speaker ID, or a list of speakers with names.
 */
function speakerNamesOf(answer: Record<string, unknown>): Record<string, string> {
  const names: Record<string, string> = {}
  const map = answer.speaker_names
  if (isRecordLike(map)) {
    for (const [id, name] of Object.entries(map)) {
      if (typeof name === 'string' && name.trim()) names[id] = name.trim()
    }
  }
  const list = answer.speakers
  if (Array.isArray(list)) {
    for (const entry of list) {
      if (!isRecordLike(entry)) continue
      const id = entry.speaker_id ?? entry.id
      const name = entry.name ?? entry.speaker_name
      if (typeof id === 'string' && typeof name === 'string' && name.trim()) {
        names[id] = name.trim()
      }
    }
  }
  return names
}

/** The words of an answer, in order. Audio events and untimed words are left out. */
export function parseBatchTranscript(text: string): BatchTranscript {
  const answer = tryParseJson(text)
  const parsed = answerSchema.safeParse(answer)
  if (!parsed.success || !isRecordLike(answer)) {
    throw new BatchSpeechError('invalid', false, 'Speech-to-text answered without words')
  }
  const words: BatchWord[] = []
  let untimed = 0
  let spaced = false
  for (const entry of parsed.data.words) {
    const word = wordSchema.safeParse(entry)
    if (word.data?.type === 'spacing') spaced = true
    if (word.data?.type !== 'word') continue
    const { text: spoken, start, end, speaker_id: speakerId } = word.data
    if (!spoken.trim()) continue
    if (start == null || end == null) {
      untimed += 1
      continue
    }
    words.push({
      text: spoken.trim(),
      spaced,
      start,
      end: Math.max(start, end),
      speakerId: speakerId ?? null,
    })
    spaced = false
  }
  // Words it heard but could not place cannot become lines; that is no transcript, not silence.
  if (words.length === 0 && untimed > 0) {
    throw new BatchSpeechError('invalid', false, 'Speech-to-text answered without word times')
  }
  return { words, speakerNames: speakerNamesOf(answer), fields: Object.keys(answer).sort() }
}

/** What ElevenLabs says of a refusal: its own status code and message, never the request. */
export function refusalDetail(text: string): { status: string | null; message: string | null } {
  const answer = tryParseJson(text)
  const detail = isRecordLike(answer) ? answer.detail : null
  // A URL it names may be the signed one it was asked to read, which must not reach a log.
  const said = (value: unknown) =>
    typeof value === 'string' && value.trim()
      ? value
          .replace(/https?:\/\/\S+/g, '[url]')
          .trim()
          .slice(0, MAX_REFUSAL_CHARACTERS)
      : null
  if (isRecordLike(detail)) return { status: said(detail.status), message: said(detail.message) }
  return { status: null, message: said(detail) }
}

/**
 * Sends a built batch request and reads the transcript, with a byte cap. A refusal carries
 * ElevenLabs' own status and message.
 */
async function sendBatchRequest(
  { url, body }: { url: string; body: FormData },
  { signal }: { signal: AbortSignal }
): Promise<BatchTranscript> {
  const apiKey = env.ELEVENLABS_API_KEY?.trim()
  if (!apiKey) throw new BatchSpeechError('unconfigured', false, 'ElevenLabs is not configured')
  let response: Response
  try {
    response = await outboundFetch(url, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey },
      body,
      signal,
    })
  } catch (error) {
    // The organization's own egress refused it: not the provider's failure, and not worth retrying.
    if (error instanceof OutboundRoutingError) throw error
    if (signal.aborted)
      throw new BatchSpeechError('timed_out', false, 'Transcription took too long')
    throw new BatchSpeechError('unreachable', true, 'Speech-to-text could not be reached', {
      cause: error,
    })
  }
  if (!response.ok) {
    const text = await readResponseTextWithLimit(response, {
      maxBytes: MAX_REFUSAL_BYTES,
      label: 'speech-to-text refusal',
      signal,
    }).catch(() => '')
    const { status, message } = refusalDetail(text)
    const retryable = response.status === 429 || response.status >= 500
    const said = [status, message].filter(Boolean).join(': ')
    throw new BatchSpeechError(
      'refused',
      retryable,
      `Speech-to-text answered ${response.status}${said ? ` (${said})` : ''}`
    )
  }
  try {
    const text = await readResponseTextWithLimit(response, {
      maxBytes: MAX_RESPONSE_BYTES,
      label: 'speech-to-text transcript',
      signal,
    })
    return parseBatchTranscript(text)
  } catch (error) {
    if (error instanceof BatchSpeechError) throw error
    if (signal.aborted)
      throw new BatchSpeechError('timed_out', false, 'Transcription took too long')
    throw new BatchSpeechError('invalid', false, 'Speech-to-text answer could not be read', {
      cause: error,
    })
  }
}

/** Transcribes one track with ElevenLabs' batch API, as the request for it says. */
export function transcribeBatch(
  request: BatchRequest,
  { signal, endpoint }: { signal: AbortSignal; endpoint?: string }
): Promise<BatchTranscript> {
  return sendBatchRequest(buildBatchRequest(request, endpoint), { signal })
}
