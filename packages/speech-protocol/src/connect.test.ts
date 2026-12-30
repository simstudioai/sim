import { EventStreamCodec } from '@smithy/core/event-streams'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectSpeech } from './connect'
import type { SpeechSegment, SpeechSession, SpeechSessionEvents } from './types'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const codec = new EventStreamCodec(
  (bytes) => decoder.decode(bytes),
  (text) => encoder.encode(text)
)

/** A WebSocket that records what is sent and lets the test answer, with no network. */
class FakeSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 3
  static instances: FakeSocket[] = []
  readyState = FakeSocket.CONNECTING
  bufferedAmount = 0
  binaryType = 'blob'
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null

  constructor(
    readonly url: string,
    readonly protocols?: string[]
  ) {
    FakeSocket.instances.push(this)
  }

  send(data: unknown) {
    this.sent.push(data)
  }
  close() {
    this.readyState = FakeSocket.CLOSED
  }
  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }
  answer(data: unknown) {
    this.onmessage?.({ data })
  }
  json(message: Record<string, unknown>) {
    this.answer(JSON.stringify(message))
  }
  drop() {
    this.readyState = FakeSocket.CLOSED
    this.onclose?.()
  }
}

interface Heard {
  ready: number
  partials: string[]
  segments: SpeechSegment[]
  speakers: [number, string | null][]
  closed: number
}

function listen(): { heard: Heard; events: SpeechSessionEvents } {
  const heard: Heard = { ready: 0, partials: [], segments: [], speakers: [], closed: 0 }
  return {
    heard,
    events: {
      onReady: () => void heard.ready++,
      onPartial: (text) => void heard.partials.push(text),
      onSegment: (segment) => void heard.segments.push(segment),
      onSpeaker: (index, speaker) => void heard.speakers.push([index, speaker]),
      onSpeakersMerged: () => {},
      onClosed: () => void heard.closed++,
    },
  }
}

function open(session: SpeechSession) {
  const { heard, events } = listen()
  const connection = connectSpeech(session, events)
  const socket = FakeSocket.instances.at(-1)
  if (!socket) throw new Error('No socket was opened')
  return { heard, connection, socket }
}

let nowMs: number

beforeEach(() => {
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  nowMs = 0
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
})

afterEach(() => {
  vi.useRealTimers()
})

const LOUD = new Int16Array(1_600).fill(5_000)
const QUIET = new Int16Array(1_600)

/** Sends a chunk a second for `seconds`, as a recorder does, letting time pass. */
function speakFor(
  connection: { sendAudio(samples: Int16Array): void },
  seconds: number,
  chunk = LOUD
) {
  for (let i = 0; i < seconds; i += 1) {
    connection.sendAudio(chunk)
    nowMs += 1_000
  }
}

describe('OpenAI Realtime transcription', () => {
  const session: SpeechSession = {
    protocol: 'openai-realtime',
    url: 'wss://api.openai.com/v1/realtime?intent=transcription',
    subprotocols: ['realtime', 'openai-insecure-api-key.ek_secret'],
    sampleRate: 24_000,
    maxDurationMs: 900_000,
  }

  it('authenticates with the subprotocols Sim gave and sends 24 kHz sound', () => {
    const { connection, socket } = open(session)
    expect(socket.protocols).toEqual(session.subprotocols)
    socket.open()
    connection.sendAudio(new Int16Array(1_600))
    const [append] = socket.sent.map((data) => JSON.parse(String(data)))
    expect(append.type).toBe('input_audio_buffer.append')
    // 100 ms at 24 kHz, less the one sample that waits for the next chunk.
    expect(Buffer.from(append.audio, 'base64').length).toBe(2 * 2_399)
  })

  it('reports a turn as it is heard and once it completes', () => {
    const { heard, socket } = open(session)
    socket.open()
    socket.json({ type: 'session.created', session: { type: 'transcription' } })
    socket.json({
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'a',
      delta: 'Hel',
    })
    socket.json({
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'a',
      delta: 'lo there',
    })
    socket.json({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'a',
      transcript: ' Hello there. ',
    })
    expect(heard.ready).toBe(1)
    expect(heard.partials).toEqual(['Hel', 'Hello there'])
    expect(heard.segments).toEqual([{ text: 'Hello there.', words: null, index: null }])
  })

  it('ends a failed turn empty, and closes on an error that is not about an empty commit', () => {
    const { heard, connection, socket } = open(session)
    socket.open()
    connection.flush()
    expect(JSON.parse(String(socket.sent[0]))).toEqual({ type: 'input_audio_buffer.commit' })
    socket.json({ type: 'error', error: { code: 'input_audio_buffer_commit_empty' } })
    socket.json({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'b' })
    expect(heard.closed).toBe(0)
    expect(heard.segments).toEqual([{ text: '', words: null, index: null }])
    socket.json({ type: 'error', error: { code: 'session_expired' } })
    expect(heard.closed).toBe(1)
  })

  it('reports turns in the order they were spoken, whichever transcript comes first', () => {
    const { heard, connection, socket } = open(session)
    socket.open()
    socket.json({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null })
    socket.json({ type: 'input_audio_buffer.committed', item_id: 'c', previous_item_id: 'a' })
    // Committed late, but spoken between the two.
    socket.json({ type: 'input_audio_buffer.committed', item_id: 'b', previous_item_id: 'a' })
    const done = (item_id: string, transcript: string) =>
      socket.json({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id,
        transcript,
      })
    done('c', 'Third.')
    done('b', 'Second.')
    expect(heard.segments).toEqual([])
    done('a', 'First.')
    socket.json({ type: 'input_audio_buffer.committed', item_id: 'd', previous_item_id: 'c' })
    socket.json({ type: 'input_audio_buffer.committed', item_id: 'e', previous_item_id: 'd' })
    done('e', 'Fifth.')
    connection.close()
    expect(heard.segments.map(({ text }) => text)).toEqual([
      'First.',
      'Second.',
      'Third.',
      'Fifth.',
    ])
  })

  it('asks a session that sound goes to for an answer, and counts until any comes', () => {
    const { connection, socket } = open(session)
    socket.open()
    const probes = () =>
      socket.sent.filter((data) => JSON.parse(String(data)).type === 'session.update')
    connection.sendAudio(LOUD)
    expect(JSON.parse(String(probes()[0]))).toEqual({
      type: 'session.update',
      event_id: 'sim-liveness',
      session: { type: 'transcription' },
    })
    // A long, healthy turn: each probe is answered, so nothing goes unanswered for long.
    for (let second = 0; second < 30; second += 1) {
      nowMs += 1_000
      connection.sendAudio(LOUD)
      if (second % 3 === 0) socket.json({ type: 'session.updated', session: {} })
      expect(connection.unansweredMs).toBeLessThanOrEqual(3_000)
    }
    // A dead socket answers nothing, so the wait grows past any limit.
    speakFor(connection, 12)
    expect(connection.unansweredMs).toBeGreaterThanOrEqual(10_000)
    expect(probes().length).toBeLessThan(15)
  })

  it('keeps a session whose answer to the probe is an error about it', () => {
    const { heard, connection, socket } = open(session)
    socket.open()
    connection.sendAudio(LOUD)
    socket.json({ type: 'error', error: { code: 'invalid_value', event_id: 'sim-liveness' } })
    expect(heard.closed).toBe(0)
    expect(connection.unansweredMs).toBe(0)
  })

  it('places each turn in the sound by where OpenAI heard it begin and end', () => {
    const { heard, socket } = open(session)
    socket.open()
    socket.json({ type: 'input_audio_buffer.speech_started', item_id: 'a', audio_start_ms: 1_200 })
    socket.json({ type: 'input_audio_buffer.speech_stopped', item_id: 'a', audio_end_ms: 3_400 })
    socket.json({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null })
    socket.json({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'a',
      transcript: 'Hello.',
    })
    expect(heard.segments).toEqual([
      { text: 'Hello.', words: null, index: null, startMs: 1_200, endMs: 3_400 },
    ])
  })

  it.each([
    { caller: 'replays unsettled sound', replaysUnsettled: true, expected: ['closed'] },
    { caller: 'cannot replay', replaysUnsettled: false, expected: ['Second.', 'closed'] },
  ])(
    'on failing, holds a turn finished behind a missing one only for a caller that $caller',
    ({ replaysUnsettled, expected }) => {
      const order: string[] = []
      connectSpeech(session, {
        replaysUnsettled,
        onReady: () => {},
        onPartial: () => {},
        onSegment: ({ text }) => void order.push(text),
        onClosed: () => void order.push('closed'),
      })
      const socket = FakeSocket.instances.at(-1)
      if (!socket) throw new Error('No socket was opened')
      socket.open()
      socket.json({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null })
      socket.json({ type: 'input_audio_buffer.committed', item_id: 'b', previous_item_id: 'a' })
      socket.json({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'b',
        transcript: 'Second.',
      })
      socket.drop()
      expect(order).toEqual(expected)
    }
  )
})

describe('Amazon Transcribe streaming', () => {
  const session: SpeechSession = {
    protocol: 'aws-transcribe',
    url: 'wss://transcribestreaming.us-gov-west-1.amazonaws.com:8443/stream-transcription-websocket?X-Amz-Signature=x',
    sampleRate: 16_000,
    maxDurationMs: 900_000,
  }

  function transcriptEvent(results: unknown[]): ArrayBuffer {
    const bytes = codec.encode({
      headers: {
        ':content-type': { type: 'string', value: 'application/json' },
        ':event-type': { type: 'string', value: 'TranscriptEvent' },
        ':message-type': { type: 'string', value: 'event' },
      },
      body: encoder.encode(JSON.stringify({ Transcript: { Results: results } })),
    })
    return bytes.slice().buffer
  }

  it('is ready once connected, and sends sound as audio events', () => {
    const { heard, connection, socket } = open(session)
    expect(socket.binaryType).toBe('arraybuffer')
    socket.open()
    expect(heard.ready).toBe(1)
    connection.sendAudio(Int16Array.from([1, -1]))
    connection.sendAudio(new Int16Array(0))
    expect(socket.sent).toHaveLength(1)
    const message = codec.decode(socket.sent[0] as Uint8Array)
    expect(message.headers[':event-type']).toEqual({ type: 'string', value: 'AudioEvent' })
    expect(Array.from(message.body)).toEqual([1, 0, 255, 255])
  })

  it('reports partial results, then a final one with its words and main speaker', () => {
    const { heard, socket } = open(session)
    socket.open()
    socket.answer(
      transcriptEvent([{ IsPartial: true, Alternatives: [{ Transcript: 'Hi the', Items: [] }] }])
    )
    socket.answer(
      transcriptEvent([
        {
          IsPartial: false,
          Alternatives: [
            {
              Transcript: 'Hi there.',
              Items: [
                {
                  Content: 'Hi',
                  Type: 'pronunciation',
                  StartTime: 1.5,
                  EndTime: 1.75,
                  Speaker: '1',
                },
                {
                  Content: 'there',
                  Type: 'pronunciation',
                  StartTime: 1.75,
                  EndTime: 2,
                  Speaker: '1',
                },
                { Content: '.', Type: 'punctuation', StartTime: 2, EndTime: 2 },
              ],
            },
          ],
        },
      ])
    )
    expect(heard.partials).toEqual(['Hi the'])
    expect(heard.segments).toEqual([
      {
        text: 'Hi there.',
        index: 0,
        words: [
          { text: 'Hi', startMs: 1_500, endMs: 1_750, spoken: true },
          { text: ' ', startMs: 1_750, endMs: 1_750, spoken: false },
          { text: 'there', startMs: 1_750, endMs: 2_000, spoken: true },
          { text: '.', startMs: 2_000, endMs: 2_000, spoken: false },
        ],
      },
    ])
    expect(heard.speakers).toEqual([[0, 'speaker_1']])
  })

  it('ends the stream to settle it, and takes the close that follows as the end', () => {
    const { heard, connection, socket } = open(session)
    socket.open()
    connection.flush()
    expect(socket.sent).toHaveLength(0)
    connection.end()
    const end = codec.decode(socket.sent[0] as Uint8Array)
    expect(end.headers[':event-type']).toEqual({ type: 'string', value: 'AudioEvent' })
    expect(end.body).toHaveLength(0)
    connection.sendAudio(LOUD)
    expect(socket.sent).toHaveLength(1)
    socket.answer(
      transcriptEvent([
        { IsPartial: false, Alternatives: [{ Transcript: 'Last words.', Items: [] }] },
      ])
    )
    socket.drop()
    expect(heard.closed).toBe(0)
    expect(heard.segments.map(({ text }) => text)).toEqual(['Last words.', ''])
  })

  it('counts speech left unanswered until Transcribe says anything', () => {
    const { connection, socket } = open(session)
    socket.open()
    speakFor(connection, 12, QUIET)
    expect(connection.unansweredMs).toBe(0)
    speakFor(connection, 11)
    expect(connection.unansweredMs).toBe(11_000)
    socket.answer(transcriptEvent([]))
    expect(connection.unansweredMs).toBe(0)
  })

  it('closes on an exception', () => {
    const { heard, socket } = open(session)
    socket.open()
    const exception = codec.encode({
      headers: {
        ':content-type': { type: 'string', value: 'application/json' },
        ':exception-type': { type: 'string', value: 'LimitExceededException' },
        ':message-type': { type: 'string', value: 'exception' },
      },
      body: encoder.encode('{"Message":"Too many streams"}'),
    })
    socket.answer(exception.slice().buffer)
    expect(heard.closed).toBe(1)
  })
})

describe('ElevenLabs realtime', () => {
  it('sends sound as JSON chunks at 16 kHz and commits with an empty one', () => {
    const { connection, socket } = open({
      protocol: 'elevenlabs-realtime',
      url: 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?token=t',
      sampleRate: 16_000,
      maxDurationMs: 900_000,
    })
    socket.open()
    connection.sendAudio(Int16Array.from([1, 2]))
    connection.end()
    expect(socket.sent.map((data) => JSON.parse(String(data)))).toEqual([
      {
        message_type: 'input_audio_chunk',
        audio_base_64: 'AQACAA==',
        sample_rate: 16_000,
        commit: false,
      },
      { message_type: 'input_audio_chunk', audio_base_64: '', sample_rate: 16_000, commit: true },
    ])
  })

  /** A session as Sim opens one for the other people's track, and all it reports, in order. */
  function openMeeting(choices = 'include_timestamps=true&diarize=true') {
    const told: unknown[][] = []
    const names: ReadonlyMap<string, string>[] = []
    const rejected: string[] = []
    const connection = connectSpeech(
      {
        protocol: 'elevenlabs-realtime',
        url: `wss://api.elevenlabs.io/v1/speech-to-text/realtime?token=t&${choices}`,
        sampleRate: 16_000,
        maxDurationMs: 900_000,
      },
      {
        onReady: () => {},
        onPartial: () => {},
        onSegment: ({ text, index }) => void told.push(['segment', text, index]),
        onSpeaker: (index, speaker) => void told.push(['speaker', index, speaker]),
        onSpeakersMerged: (from, to) => void told.push(['merged', from, to]),
        onSpeakerNames: (named) => void names.push(named),
        onKeytermsRejected: (reason) => void rejected.push(reason),
        onClosed: () => void told.push(['closed']),
      }
    )
    const socket = FakeSocket.instances.at(-1)
    if (!socket) throw new Error('No socket was opened')
    socket.open()
    const committed = (index: number, text: string) =>
      socket.json({ message_type: 'committed_transcript', text, segment_index: index })
    const timed = (index: number, text: string) =>
      socket.json({
        message_type: 'committed_transcript_with_timestamps',
        text,
        segment_index: index,
        words: [{ text, start: 0, end: 0.5, type: 'word' }],
      })
    const diarized = (index: number, speaker: string | null) =>
      socket.json({
        message_type: 'diarized_transcript',
        segment_index: index,
        words: [{ text: 'hi', type: 'word', ...(speaker ? { speaker_id: speaker } : {}) }],
      })
    /** A segment of several words, each given as [text, start s, end s, speaker], settled at once. */
    const conversation = (index: number, ...said: [string, number, number, string | null][]) => {
      const words = said.flatMap(([text, start, end, speaker], i) => [
        ...(i > 0 ? [{ text: ' ', start, end: start, type: 'spacing', speaker_id: speaker }] : []),
        { text, start, end, type: 'word', speaker_id: speaker },
      ])
      const text = said.map(([word]) => word).join(' ')
      committed(index, text)
      socket.json({
        message_type: 'committed_transcript_with_timestamps',
        text,
        segment_index: index,
        words: words.map(({ speaker_id: _speaker, ...word }) => word),
      })
      socket.json({ message_type: 'diarized_transcript', segment_index: index, text, words })
    }
    return { told, names, rejected, connection, socket, committed, timed, diarized, conversation }
  }

  it('gives English the usual punctuation where speech-to-text wrote Chinese marks', () => {
    const { told, committed, timed } = openMeeting('include_timestamps=true')
    committed(0, 'blah, blah。right？5。3 left：(laughs) at 3：30, "yes。" „Ja。“ so。”ok')
    timed(0, 'blah, blah。right？5。3 left：(laughs) at 3：30, "yes。" „Ja。“ so。”ok')
    committed(1, '好的，谢谢。')
    timed(1, '好的，谢谢。')
    expect(told).toEqual([
      ['segment', 'blah, blah. right? 5. 3 left: (laughs) at 3:30, "yes." „Ja.“ so.” ok', null],
      ['segment', '好的，谢谢。', null],
    ])
  })

  it('names the speaker of a segment after it, though who spoke it comes before its times', () => {
    const { told, connection, committed, timed, diarized } = openMeeting()
    committed(0, 'Hello.')
    diarized(0, 'speaker_1')
    timed(0, 'Hello.')
    committed(1, 'Bye.')
    timed(1, 'Bye.')
    diarized(1, 'speaker_0')
    expect(told).toEqual([
      ['segment', 'Hello.', 0],
      ['speaker', 0, 'speaker_1'],
      ['segment', 'Bye.', 1],
      ['speaker', 1, 'speaker_0'],
    ])
    expect(connection.speakerStats).toEqual({
      segments: 2,
      told: 2,
      unrecognized: 0,
      early: 1,
      split: 0,
      late: 0,
    })
  })

  it('says a segment had nobody it recognized', () => {
    const { told, connection, committed, timed, diarized } = openMeeting()
    committed(0, 'Hello.')
    timed(0, 'Hello.')
    diarized(0, null)
    expect(told).toEqual([
      ['segment', 'Hello.', 0],
      ['speaker', 0, null],
    ])
    expect(connection.speakerStats).toMatchObject({ told: 1, unrecognized: 1 })
  })

  it.each([
    [
      'closed by its owner',
      (meeting: ReturnType<typeof openMeeting>) => meeting.connection.close(),
    ],
    ['dropped', (meeting: ReturnType<typeof openMeeting>) => meeting.socket.drop()],
  ])('names the speaker of a segment still waiting for its times when %s', (_how, end) => {
    const meeting = openMeeting()
    meeting.committed(0, 'Last words.')
    meeting.diarized(0, 'speaker_2')
    end(meeting)
    expect(meeting.told.filter(([kind]) => kind !== 'closed')).toEqual([
      ['segment', 'Last words.', 0],
      ['speaker', 0, 'speaker_2'],
    ])
  })

  it('names a speaker held for its segment by whom they turned out to be', () => {
    const { told, committed, timed, diarized, socket } = openMeeting()
    committed(0, 'Hello.')
    diarized(0, 'speaker_1')
    socket.json({
      message_type: 'speakers_merged',
      from_speaker_id: 'speaker_1',
      to_speaker_id: 'speaker_0',
    })
    timed(0, 'Hello.')
    expect(told).toEqual([
      ['merged', 'speaker_1', 'speaker_0'],
      ['segment', 'Hello.', 0],
      ['speaker', 0, 'speaker_0'],
    ])
  })

  it('splits a segment into a line for each speaker, each told right after it', () => {
    const { told, connection, conversation } = openMeeting()
    conversation(
      0,
      ['So', 0, 0.2, 'speaker_0'],
      ['we', 0.2, 0.4, 'speaker_0'],
      ['agree.', 0.4, 0.8, 'speaker_0'],
      ['Yes,', 1.5, 1.8, 'speaker_1'],
      ['we', 1.8, 2, 'speaker_1'],
      ['do.', 2, 2.4, 'speaker_1']
    )
    conversation(1, ['Good.', 3, 3.4, 'speaker_0'])
    expect(told).toEqual([
      ['segment', 'So we agree.', 0],
      ['speaker', 0, 'speaker_0'],
      ['segment', 'Yes, we do.', 1],
      ['speaker', 1, 'speaker_1'],
      ['segment', 'Good.', 2],
      ['speaker', 2, 'speaker_0'],
    ])
    expect(connection.speakerStats).toMatchObject({ segments: 3, told: 2, split: 1 })
  })

  it('keeps a word the diarizer gave someone else for a moment with those around it', () => {
    const { told, conversation } = openMeeting()
    conversation(
      0,
      ['I', 0, 0.2, 'speaker_0'],
      ['think', 0.2, 0.5, 'speaker_0'],
      ['so', 0.5, 0.7, 'speaker_1'],
      ['too,', 0.7, 0.9, 'speaker_0'],
      ['honestly.', 0.9, 1.4, null]
    )
    expect(told).toEqual([
      ['segment', 'I think so too, honestly.', 0],
      ['speaker', 0, 'speaker_0'],
    ])
  })

  it('reports a segment whole once it has waited too long for who spoke it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { told, connection, committed, timed, diarized } = openMeeting()
    committed(0, 'Hello.')
    timed(0, 'Hello.')
    committed(1, 'Bye.')
    timed(1, 'Bye.')
    diarized(1, 'speaker_1')
    vi.advanceTimersByTime(1_000)
    expect(told).toEqual([])
    vi.advanceTimersByTime(500)
    expect(told).toEqual([
      ['segment', 'Hello.', 0],
      ['segment', 'Bye.', 1],
      ['speaker', 1, 'speaker_1'],
    ])
    diarized(0, 'speaker_0')
    expect(told.at(-1)).toEqual(['speaker', 0, 'speaker_0'])
    expect(connection.speakerStats).toMatchObject({ segments: 2, late: 1 })
  })

  it('waits for nobody once it is told to end, whose owner waits only so long', () => {
    const { told, connection, committed, timed, diarized } = openMeeting()
    committed(0, 'Hello.')
    timed(0, 'Hello.')
    connection.end()
    committed(1, 'Bye.')
    timed(1, 'Bye.')
    expect(told).toEqual([
      ['segment', 'Hello.', 0],
      ['segment', 'Bye.', 1],
    ])
    diarized(0, 'speaker_0')
    diarized(1, 'speaker_1')
    expect(told.slice(2)).toEqual([
      ['speaker', 0, 'speaker_0'],
      ['speaker', 1, 'speaker_1'],
    ])
  })

  it('numbers no segment of a session that tells no speakers apart', () => {
    const { told, connection, committed, timed } = openMeeting('include_timestamps=true')
    committed(0, 'Hello.')
    timed(0, 'Hello.')
    expect(told).toEqual([['segment', 'Hello.', null]])
    expect(connection.speakerStats).toBeUndefined()
  })

  it('tells what speakers are called, and nothing for a message that names nobody', () => {
    const { names, socket } = openMeeting()
    for (const speakerNames of ['Dana', ['Dana'], null, {}, { speaker_0: 7, speaker_1: ' ' }]) {
      socket.json({ message_type: 'speaker_names', speaker_names: speakerNames })
    }
    socket.json({
      message_type: 'speaker_names',
      speaker_names: { speaker_0: ' Dana Kim ', speaker_1: 3, speaker_2: 'Lee' },
    })
    expect(names).toEqual([
      new Map([
        ['speaker_0', 'Dana Kim'],
        ['speaker_2', 'Lee'],
      ]),
    ])
  })

  it('sends key terms only when they differ from those it has, and survives a refusal', () => {
    const { connection, socket, rejected, told } = openMeeting(
      'diarize=true&keyterms=Dana+Kim&keyterms=Sim'
    )
    connection.updateKeyterms?.(['Dana Kim', 'Sim'])
    connection.updateKeyterms?.(['Dana Kim', 'Lee'])
    connection.updateKeyterms?.(['Dana Kim', 'Lee'])
    expect(socket.sent.map((data) => JSON.parse(String(data)))).toEqual([
      { message_type: 'update_keyterms', keyterms: ['Dana Kim', 'Lee'] },
    ])
    socket.json({ message_type: 'keyterms_updated' })
    socket.json({ message_type: 'keyterms_update_rejected', reason: 'too_many', detail: 'x' })
    expect(rejected).toEqual(['too_many'])
    expect(told).toEqual([])
  })
})
