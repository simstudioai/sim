import { describe, expect, it } from 'vitest'
import {
  BatchSpeechError,
  buildBatchRequest,
  parseBatchTranscript,
  refusalDetail,
} from '@/lib/speech/batch/elevenlabs'

describe('buildBatchRequest', () => {
  it('sends the audio by URL, with word timings', () => {
    const { url, body } = buildBatchRequest({
      source: { url: 'https://storage.test/audio.ogg' },
      diarize: false,
      keyterms: ['Ada Lovelace', 'Acme'],
    })
    expect(new URL(url).searchParams.has('enable_logging')).toBe(false)
    expect(body.get('source_url')).toBe('https://storage.test/audio.ogg')
    expect(body.get('cloud_storage_url')).toBeNull()
    expect(body.getAll('keyterms')).toEqual(['Ada Lovelace', 'Acme'])
    expect(body.get('diarize')).toBeNull()
    expect(body.get('infer_speaker_names')).toBeNull()
  })

  it('tells voices apart and names them on the other people’s track, at most 32', () => {
    const { body } = buildBatchRequest({
      source: { url: 'https://storage.test/audio.ogg' },
      diarize: true,
      keyterms: [],
      numSpeakers: 40,
    })
    expect(body.get('diarize')).toBe('true')
    expect(body.get('infer_speaker_names')).toBe('true')
    expect(body.get('num_speakers')).toBe('32')
  })
})

describe('parseBatchTranscript', () => {
  it('keeps timed words, and the names the answer gives voices in either shape', () => {
    const transcript = parseBatchTranscript(
      JSON.stringify({
        text: 'Hi there',
        words: [
          { text: 'Hi', start: 0, end: 0.2, type: 'word', speaker_id: 'speaker_0' },
          { text: ' ', start: 0.2, end: 0.3, type: 'spacing', speaker_id: 'speaker_0' },
          { text: '(laughs)', start: 0.3, end: 0.5, type: 'audio_event' },
          { text: 'there', start: null, end: null, type: 'word' },
          { text: 'you', start: 0.6, end: 0.5, type: 'word' },
        ],
        speaker_names: { speaker_0: ' Dana Kim ' },
        speakers: [{ speaker_id: 'speaker_1', name: 'Lee' }],
      })
    )
    expect(transcript.words).toEqual([
      { text: 'Hi', spaced: false, start: 0, end: 0.2, speakerId: 'speaker_0' },
      { text: 'you', spaced: true, start: 0.6, end: 0.6, speakerId: null },
    ])
    expect(transcript.speakerNames).toEqual({ speaker_0: 'Dana Kim', speaker_1: 'Lee' })
    expect(transcript.fields).toEqual(['speaker_names', 'speakers', 'text', 'words'])
  })

  it('refuses an answer whose words have no times, which no line can be made of', () => {
    expect(() =>
      parseBatchTranscript(
        JSON.stringify({ words: [{ text: 'Hi', start: null, end: null, type: 'word' }] })
      )
    ).toThrow(BatchSpeechError)
  })

  it('refuses an answer without words, which nothing can be made of', () => {
    expect(() => parseBatchTranscript('{"detail":"oops"}')).toThrow(BatchSpeechError)
    expect(() => parseBatchTranscript('not json')).toThrow(BatchSpeechError)
  })
})

describe('refusalDetail', () => {
  it('reads ElevenLabs’ own reason, in either shape it gives one', () => {
    expect(
      refusalDetail(
        JSON.stringify({ detail: { status: 'missing_permissions', message: 'No access' } })
      )
    ).toEqual({ status: 'missing_permissions', message: 'No access' })
    expect(refusalDetail(JSON.stringify({ detail: 'Not allowed' }))).toEqual({
      status: null,
      message: 'Not allowed',
    })
    expect(refusalDetail('<html>Forbidden</html>')).toEqual({ status: null, message: null })
  })

  it('never repeats a URL it names, which may be the signed one it was asked to read', () => {
    const { message } = refusalDetail(
      JSON.stringify({
        detail: { message: 'Could not read https://bucket.test/a.ogg?X-Amz-Signature=secret' },
      })
    )
    expect(message).toBe('Could not read [url]')
  })
})
