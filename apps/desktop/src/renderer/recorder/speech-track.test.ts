import type { SpeakerStats, SpeechSessionEvents, SpokenWord } from '@sim/speech-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChunkPlacer } from '@/renderer/recorder/audio-timeline'
import { SpeechTrack } from '@/renderer/recorder/speech-track'
import { type CaptureEvent, type HeardLine, MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const CHUNK_MS = 250
const MAX_SESSION_MS = 15 * MINUTE

/** A speech-to-text session, spoken for by the test in its own time: seconds of sound sent. */
class FakeSession {
  sentMs = 0
  backlog = 0
  unansweredMs = 0
  closed = false
  flushes = 0
  ends = 0
  /** Set for a session that tells speakers after their segments. */
  speakerStats?: SpeakerStats
  /** Each list of key terms it was told to listen for. */
  keyterms: (readonly string[])[] = []

  constructor(readonly events: SpeechSessionEvents) {}

  updateKeyterms(terms: readonly string[]) {
    this.keyterms.push(terms)
  }

  sendAudio(samples: Int16Array) {
    this.sentMs += (samples.length / MEETING_SAMPLE_RATE) * 1_000
  }
  flush() {
    this.flushes += 1
  }
  end() {
    this.ends += 1
  }
  close() {
    this.closed = true
  }
  die() {
    this.events.onClosed()
  }
  /** Settles words, each given as [text, startMs, endMs]. */
  hear(...spoken: [string, number, number][]) {
    if (this.closed) return
    const words = spoken.flatMap(([text, startMs, endMs], i): SpokenWord[] => [
      ...(i > 0 ? [{ text: ' ', startMs, endMs: startMs, spoken: false }] : []),
      { text, startMs, endMs, spoken: true },
    ])
    this.events.onSegment({ text: spoken.map(([text]) => text).join(' '), words, index: null })
  }
}

let sessions: FakeSession[]
let events: CaptureEvent[]
let available: boolean
let asked: number
let retryAfterMs: number | null
let connects: boolean
let nowMs: number
/** How loud the meeting is now. */
let loudness: number
/** The meeting's key terms, as the page last heard them. */
let keyterms: readonly string[] | null
let track: SpeechTrack

const lines = (): HeardLine[] => events.flatMap((e) => (e.type === 'line' ? [e.line] : []))
const summary = () =>
  lines().map(({ kind, text, startMs, endMs }) => [kind === 'gap' ? '[gap]' : text, startMs, endMs])

/** Lets the meeting go on, sound and all. */
async function listen(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= CHUNK_MS) {
    const sound = new Int16Array((MEETING_SAMPLE_RATE * CHUNK_MS) / 1_000).fill(loudness)
    track.push(sound, nowMs)
    nowMs += CHUNK_MS
    await vi.advanceTimersByTimeAsync(CHUNK_MS)
  }
}

beforeEach(async () => {
  vi.useFakeTimers()
  // Retries wait exactly as long as their backoff says, with no jitter either way.
  const random = crypto.getRandomValues.bind(crypto)
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
    if (!(array instanceof Uint32Array) || array.length !== 1) return random(array)
    array[0] = 0x80000000
    return array
  })
  sessions = []
  events = []
  available = true
  asked = 0
  retryAfterMs = null
  connects = true
  nowMs = 0
  loudness = 5_000
  keyterms = null
  track = new SpeechTrack({
    track: 'me',
    openSession: async () => {
      asked += 1
      return available
        ? {
            protocol: 'elevenlabs-realtime',
            url: 'wss://x.elevenlabs.io',
            sampleRate: 16_000,
            maxDurationMs: MAX_SESSION_MS,
          }
        : { retryAfterMs }
    },
    connect: (_url, sessionEvents) => {
      const session = new FakeSession(sessionEvents)
      sessions.push(session)
      if (connects) queueMicrotask(() => sessionEvents.onReady())
      return session
    },
    emit: (event) => events.push(event),
    keyterms: () => keyterms,
  })
  await vi.advanceTimersByTimeAsync(0)
})

afterEach(() => {
  void track.finish()
  vi.useRealTimers()
})

describe('reconnecting', () => {
  it('repeats unsettled sound to the next session, at its place in the meeting', async () => {
    await listen(10 * SECOND)
    sessions[0].hear(['settled', 1_000, 4_000])
    sessions[0].die()
    await listen(6 * SECOND)

    // From 4.0s on, the second session hears everything again; its 2s is the meeting's 6s.
    expect(sessions[1].sentMs).toBe(12 * SECOND)
    sessions[1].hear(['unsettled', 2_000, 2_500])
    expect(summary()).toEqual([
      ['settled', 1_000, 4_000],
      ['unsettled', 6_000, 6_500],
    ])
  })

  it('repeats to the next session the sound after a turn given only by its bounds', async () => {
    await listen(10 * SECOND)
    sessions[0].events.onSegment({
      text: 'first turn',
      words: null,
      index: null,
      startMs: 1_000,
      endMs: 3_000,
    })
    sessions[0].die()
    await listen(6 * SECOND)

    // As much as when the session gives the turn's words: all that came after it, and 6s more.
    expect(sessions[1].sentMs).toBe(12_750)
    expect(summary()).toEqual([['first turn', 1_000, 3_000]])
  })

  it('keeps the last 30 seconds of a longer outage, and says that the rest is missing', async () => {
    await listen(10 * SECOND)
    sessions[0].hear(['before', 0, 8_000])
    available = false
    sessions[0].die()
    await listen(60 * SECOND)
    available = true
    await listen(10 * SECOND)

    const [, gap] = summary()
    expect(gap[0]).toBe('[gap]')
    expect(gap[1]).toBe(8_000)
    const resumesAt = Number(gap[2])
    expect(resumesAt).toBeGreaterThanOrEqual(40_000)
    expect(resumesAt).toBeLessThanOrEqual(50_000)

    sessions[1].hear(['after', 1_000, 2_000])
    expect(summary()[2]).toEqual(['after', resumesAt + 1_000, resumesAt + 2_000])
  })

  it('catches up faster than speech, but not all at once', async () => {
    available = false
    await listen(30 * SECOND)
    available = true
    while (sessions.length === 0) await listen(CHUNK_MS)
    await listen(2 * SECOND)
    expect(sessions[0].sentMs).toBeGreaterThan(5 * SECOND)
    expect(sessions[0].sentMs).toBeLessThan(15 * SECOND)
  })

  it('says nothing is missing where nothing was said', async () => {
    available = false
    await listen(SECOND)
    loudness = 0
    await listen(40 * SECOND)
    loudness = 5_000
    available = true
    await listen(10 * SECOND)
    expect(summary()[0]).toEqual(['[gap]', 0, 1_000])
  })

  it('maps times on both sides of a stretch that no sound was heard in', async () => {
    await listen(5 * SECOND)
    nowMs += 20 * MINUTE
    await listen(5 * SECOND)
    sessions[0].hear(['about', 3_000, 5_000])
    sessions[0].hear(['lid', 4_000, 5_000], ['closed', 5_000, 6_000])
    sessions[0].hear(['open', 5_000, 6_000])
    expect(summary()).toEqual([
      ['about', 3_000, 5_000],
      ['lid closed', 4_000, 20 * MINUTE + 6_000],
      ['open', 20 * MINUTE + 5_000, 20 * MINUTE + 6_000],
    ])
  })

  it('gives up on a connection that never becomes ready', async () => {
    await listen(SECOND)
    connects = false
    sessions[0].die()
    await listen(12 * SECOND)
    expect(sessions[1].closed).toBe(true)
    connects = true
    await listen(5 * SECOND)
    expect(events.at(-1)).toMatchObject({ type: 'track', status: 'live' })
  })

  it('asks less often the longer an outage lasts', async () => {
    await listen(SECOND)
    available = false
    asked = 0
    sessions[0].die()
    await listen(60 * SECOND)
    expect(asked).toBeGreaterThan(3)
    expect(asked).toBeLessThan(16)
  })

  it('backs off from sessions that end as soon as they begin', async () => {
    asked = 0
    for (let i = 0; i < 600; i += 1) {
      await listen(CHUNK_MS)
      if (sessions.at(-1)?.closed === false && i % 2 === 1) sessions.at(-1)?.die()
    }
    expect(asked).toBeLessThan(10)
  })

  it('leaves Sim alone for as long as it asked', async () => {
    available = false
    retryAfterMs = 3 * MINUTE
    await listen(3 * MINUTE - SECOND)
    expect(asked).toBe(1)
    await listen(2 * SECOND)
    expect(asked).toBe(2)
  })

  it('gives up on a session that no longer answers, and tells the next one what it missed', async () => {
    await listen(2 * SECOND)
    sessions[0].hear(['settled', 0, 2_000])
    await listen(10 * SECOND)
    sessions[0].unansweredMs = 10_000
    await listen(5 * SECOND)
    expect(sessions[0].closed).toBe(true)
    expect(sessions).toHaveLength(2)
    await listen(8 * SECOND)
    expect(sessions[1].sentMs).toBeGreaterThan(14 * SECOND)
    expect(lines().filter(({ kind }) => kind === 'gap')).toEqual([])
  })

  it('waits for a network that is slow but still there', async () => {
    await listen(2 * SECOND)
    sessions[0].backlog = 1_000_000
    sessions[0].unansweredMs = 9_000
    await listen(20 * SECOND)
    sessions[0].backlog = 0
    await listen(15 * SECOND)
    expect(sessions[0].sentMs).toBe(37 * SECOND)
    expect(sessions).toHaveLength(1)
  })

  it('says which words of a long speech can no longer be sent again', async () => {
    await listen(2 * SECOND)
    sessions[0].events.onPartial('So')
    await listen(33 * SECOND)
    sessions[0].die()
    await listen(3 * SECOND)
    expect(summary()).toEqual([['[gap]', 0, 6_000]])
  })

  it('misses nothing where one talked on and on and was settled in time', async () => {
    await listen(2 * SECOND)
    sessions[0].events.onPartial('So')
    await listen(33 * SECOND)
    sessions[0].hear(['So', 0, 34_000])
    sessions[0].die()
    await listen(3 * SECOND)
    expect(lines().filter(({ kind }) => kind === 'gap')).toEqual([])
  })
})

describe('saying whether it transcribes', () => {
  const statuses = () => events.flatMap((e) => (e.type === 'track' ? [e.status] : []))

  it('is not live again until it has a session, however often it is asked', async () => {
    available = false
    await listen(5 * SECOND)
    track.report()
    expect(statuses()).toEqual(['reconnecting', 'reconnecting'])
    available = true
    await listen(6 * SECOND)
    track.report()
    expect(statuses().slice(2)).toEqual(['live', 'live'])
  })

  it('finds out that an outage is over though nobody speaks any more', async () => {
    available = false
    await listen(5 * SECOND)
    loudness = 0
    await listen(MINUTE)
    expect(statuses().at(-1)).toBe('reconnecting')
    available = true
    await listen(10 * SECOND)
    expect(statuses().at(-1)).toBe('live')
  })

  it('says it is untranscribed once no session Sim gives has become ready for two minutes', async () => {
    connects = false
    await listen(2 * MINUTE - 15 * SECOND)
    expect(statuses().at(-1)).toBe('reconnecting')
    await listen(90 * SECOND)
    expect(statuses().at(-1)).toBe('untranscribed')
    // It goes on trying all the same.
    connects = true
    await listen(MINUTE)
    expect(statuses().at(-1)).toBe('live')
  })

  it('is reconnecting, never untranscribed, however long Sim has no session to give', async () => {
    available = false
    await listen(5 * MINUTE)
    expect(statuses()).not.toContain('untranscribed')
  })

  it('counts the two minutes from the first session Sim gives, not from its refusals', async () => {
    available = false
    await listen(3 * MINUTE)
    available = true
    connects = false
    await listen(90 * SECOND)
    expect(statuses().at(-1)).toBe('reconnecting')
    await listen(90 * SECOND)
    expect(statuses().at(-1)).toBe('untranscribed')
  })

  it('tries again at once when asked to, after it was untranscribed', async () => {
    connects = false
    for (let i = 0; i < 180; i += 1) {
      await listen(SECOND)
      // Every session closes before it is ready, so none is ever left trying.
      for (const session of sessions) if (!session.closed) session.die()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(statuses().at(-1)).toBe('untranscribed')
    connects = true
    const asking = asked
    track.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toBe(asking + 1)
    expect(statuses().slice(-2)).toEqual(['reconnecting', 'live'])
  })

  it('asks no more often after a retry that fails than before it', async () => {
    connects = false
    /** Lets the meeting go on while every session closes before it is ready. */
    const failing = async (seconds: number) => {
      for (let i = 0; i < seconds; i += 1) {
        await listen(SECOND)
        for (const session of sessions) if (!session.closed) session.die()
      }
    }
    await failing(180)
    expect(statuses().at(-1)).toBe('untranscribed')
    const beforeRetry = asked
    await failing(120)
    const askedBefore = asked - beforeRetry
    track.retry()
    const afterRetry = asked
    await failing(120)
    // The retry's own ask, and then the same pace as before.
    expect(asked - afterRetry).toBeLessThanOrEqual(askedBefore + 1)
  })
})

describe('silence', () => {
  it('opens no session, and what comes before the first words is not missed', async () => {
    loudness = 20
    await listen(10 * MINUTE)
    expect(asked).toBe(0)
    loudness = 5_000
    await listen(SECOND)
    expect(asked).toBe(1)
    sessions[0].hear(['hello', 600, 900])
    expect(lines()[0].startMs).toBe(10 * MINUTE + 100)
  })

  it('outlasts the provider hanging up, without another session or a gap', async () => {
    await listen(5 * SECOND)
    sessions[0].hear(['before', 0, 5_000])
    loudness = 0
    for (let i = 0; i < 20; i += 1) {
      await listen(30 * SECOND)
      sessions.at(-1)?.die()
    }
    expect(asked).toBe(1)
    expect(events.filter(({ type }) => type === 'track')).toEqual([])
    expect(lines()).toHaveLength(1)
  })

  it('is not missed when the meeting ends in it', async () => {
    loudness = 20
    await listen(MINUTE)
    await track.finish()
    expect(lines()).toEqual([])
  })

  it('needs no new session when one grows old', async () => {
    await listen(SECOND)
    sessions[0].hear(['said', 0, 1_000])
    loudness = 0
    await listen(30 * MINUTE)
    expect(sessions[0].closed).toBe(true)
    expect(asked).toBe(1)
  })
})

describe('rotating', () => {
  async function overlap(): Promise<void> {
    while (sessions.length < 2) await listen(CHUNK_MS)
  }

  it('gives each word to one session, though both hear those at the boundary', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(1_500)
    expect(sessions[0].ends).toBe(1)
    const heardTwice: [string, number, number][] = [
      ['one', 0, 200],
      ['two', 250, 450],
      ['three', 600, 800],
    ]
    sessions[0].hear(
      ...heardTwice.map(([text, from, to]): [string, number, number] => [
        text,
        startMs + from,
        startMs + to,
      ])
    )
    sessions[1].hear(...heardTwice, ['four', 1_100, 1_300])
    expect(lines().map(({ text }) => text)).toEqual(['one two', 'three four'])
    expect(lines()[0].endMs).toBeLessThanOrEqual(lines()[1].startMs)
    await listen(2 * SECOND)
    expect(sessions[0].closed).toBe(true)
    expect(events.filter((e) => e.type === 'track')).toEqual([])
  })

  it('loses nothing the old session was too slow to be sent', async () => {
    await listen(MAX_SESSION_MS * 0.75 - SECOND)
    sessions[0].hear(['before', 0, sessions[0].sentMs])
    while (sessions.length < 2) await listen(CHUNK_MS)
    // From here on neither is sent anything, until the new one takes over.
    sessions[0].backlog = 1_000_000
    await listen(3 * SECOND)
    expect(sessions[0].ends).toBe(1)
    sessions[1].hear(['next', 0, 100])
    expect(lines().at(-1)?.text).toBe('next')
  })

  it('replaces every session before its time is up, even when the first try fails', async () => {
    const openedAt: number[] = []
    const seen = () => {
      while (openedAt.length < sessions.length) openedAt.push(nowMs)
    }
    seen()
    let failed = false
    while (nowMs < 60 * MINUTE) {
      await listen(SECOND)
      seen()
      if (sessions.length === 3 && !failed) {
        failed = true
        sessions[2].die()
      }
    }
    expect(sessions.length).toBeGreaterThan(4)
    for (const [i, session] of sessions.entries()) {
      if (!session.closed) continue
      expect(session.sentMs, `session ${i}`).toBeLessThan(MAX_SESSION_MS - MINUTE)
    }
  })

  it('drops a line both sessions settled, when they give no times', async () => {
    await overlap()
    await listen(SECOND / 2)
    sessions[1].events.onPartial('Thank')
    await listen(SECOND)
    sessions[0].events.onSegment({ text: 'Thank you.', words: null, index: null })
    sessions[1].events.onSegment({ text: 'thank you', words: null, index: null })
    expect(lines()).toHaveLength(1)
  })

  it.each([
    {
      given: 'words',
      hear: (session: FakeSession, fromMs: number, toMs: number) =>
        session.hear(['past', fromMs, toMs]),
    },
    {
      given: 'only its bounds',
      hear: (session: FakeSession, startMs: number, endMs: number) =>
        session.events.onSegment({ text: 'past', words: null, index: null, startMs, endMs }),
    },
  ])(
    'reports what the old session hears past the boundary, once, after the new one fails ($given)',
    async ({ hear }) => {
      await overlap()
      const startMs = sessions[0].sentMs
      sessions[1].die()
      await listen(750)
      hear(sessions[0], startMs + 600, startMs + 700)
      expect(lines().map(({ text }) => text)).toEqual(['past'])
      await listen(SECOND)
      expect(lines().map(({ text }) => text)).toEqual(['past'])
      await listen(5 * SECOND)
      expect(lines().map(({ text }) => text)).toEqual(['past'])
    }
  )

  it('does not repeat what the new session already reported before it failed', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[1].hear(['one', 600, 640])
    sessions[1].hear(['two', 660, 700])
    sessions[0].hear(['one', startMs + 600, startMs + 640], ['two', startMs + 660, startMs + 700])
    sessions[1].die()
    await listen(SECOND)
    await listen(SECOND)
    sessions[0].hear(['after', startMs + 1_600, startMs + 1_700])
    expect(lines().map(({ text }) => text)).toEqual(['one', 'two', 'after'])
  })

  it('takes no line without times as the reach of what the new session reported', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['past', startMs + 600, startMs + 700])
    sessions[1].events.onSegment({ text: 'Mm.', words: null, index: null })
    sessions[1].die()
    await listen(SECOND)
    expect(lines().map(({ text }) => text)).toEqual(['Mm.', 'past'])
  })

  it('reports what the new session skipped, between lines it did report, when it fails', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['lost', startMs + 560, startMs + 600], ['kept', startMs + 660, startMs + 700])
    sessions[1].events.onSegment({ text: '', words: null, index: null })
    sessions[1].hear(['kept', 660, 700])
    sessions[1].die()
    expect(lines().map(({ text }) => text)).toEqual(['kept', 'lost'])
  })

  it('reports what was set aside when the new session fails and the meeting stops at once', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['past', startMs + 600, startMs + 700])
    sessions[1].die()
    const finished = track.finish()
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await finished
    expect(
      lines()
        .filter(({ kind }) => kind === 'speech')
        .map(({ text }) => text)
    ).toEqual(['past'])
  })

  it('names the speaker of a line set aside once that line is reported', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].events.onSegment({
      text: 'past',
      words: [{ text: 'past', startMs: startMs + 600, endMs: startMs + 700, spoken: true }],
      index: 3,
    })
    sessions[0].events.onSpeaker?.(3, 'speaker_1')
    expect(events.filter((e) => e.type === 'speaker')).toEqual([])
    sessions[1].die()
    const [line] = lines()
    expect(line?.text).toBe('past')
    expect(events.filter((e) => e.type === 'speaker')).toEqual([
      expect.objectContaining({ ref: line?.ref, speaker: 'speaker_1' }),
    ])
  })

  it('reports a word the new session left out of a line it reported', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(
      ['a', startMs + 600, startMs + 620],
      ['b', startMs + 640, startMs + 660],
      ['c', startMs + 680, startMs + 700]
    )
    sessions[1].hear(['a', 600, 620], ['c', 680, 700])
    sessions[1].die()
    expect(lines().map(({ text }) => text)).toEqual(['a c', 'b'])
  })

  it('remembers what every failed hand-over reported, not just the last', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[1].hear(['one', 600, 640])
    sessions[1].hear(['two', 660, 700])
    sessions[1].die()
    while (sessions.length < 3) await listen(CHUNK_MS)
    await listen(CHUNK_MS)
    sessions[2].die()
    sessions[0].hear(['one', startMs + 600, startMs + 640], ['two', startMs + 660, startMs + 700])
    expect(lines().map(({ text }) => text)).toEqual(['one', 'two'])
  })

  it('names a set-aside line by whom its speaker turned out to be', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].events.onSegment({
      text: 'past',
      words: [{ text: 'past', startMs: startMs + 600, endMs: startMs + 700, spoken: true }],
      index: 3,
    })
    sessions[0].events.onSpeaker?.(3, 'speaker_1')
    sessions[0].events.onSpeakersMerged?.('speaker_1', 'speaker_0')
    sessions[1].die()
    expect(events.filter((e) => e.type === 'speaker')).toEqual([
      expect.objectContaining({ speaker: 'speaker_0' }),
    ])
  })

  it('knows a word the new session reported though the old one timed it a little apart', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(
      ['a', startMs + 630, startMs + 650],
      ['b', startMs + 660, startMs + 670],
      ['c', startMs + 690, startMs + 710]
    )
    sessions[1].hear(['a', 600, 620], ['c', 680, 700])
    sessions[1].die()
    expect(lines().map(({ text }) => text)).toEqual(['a c', 'b'])
  })

  it('reports what the old session set aside when it is lost mid hand-over', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['past', startMs + 600, startMs + 700])
    sessions[0].die()
    expect(lines().map(({ text }) => text)).toEqual(['past'])
  })

  it('does not take a word for another the new session reported at the same moment', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['hello', startMs + 610, startMs + 690])
    sessions[1].hear(['world', 600, 700])
    sessions[1].die()
    expect(lines().map(({ text }) => text)).toEqual(['world', 'hello'])
  })

  it('keeps a word said twice when the new session reported it once', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['no', startMs + 560, startMs + 580], ['no', startMs + 700, startMs + 720])
    sessions[1].hear(['no', 560, 580])
    sessions[1].hear(['yes', 800, 820])
    sessions[1].die()
    expect(lines().map(({ text }) => text)).toEqual(['no', 'yes', 'no'])
  })

  it('sends again to the next session what the new one transcribed, if the old one is lost', async () => {
    await listen(MAX_SESSION_MS * 0.75 - 8 * SECOND)
    await overlap()
    await listen(750)
    sessions[1].hear(['taken', 600, 700])
    sessions[0].die()
    while (sessions.length < 3) await listen(CHUNK_MS)
    const liveFromMs = nowMs
    await listen(5 * SECOND)
    // The old session settled none of the last seconds it heard, so all of them go again.
    expect(sessions[2].sentMs - (nowMs - liveFromMs)).toBeGreaterThanOrEqual(5 * SECOND)
  })

  it('lets a word the new session reported answer for only one line of the old one', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['no', startMs + 560, startMs + 580])
    sessions[0].hear(['no', startMs + 700, startMs + 720])
    sessions[1].hear(['no', 560, 580])
    sessions[1].hear(['yes', 800, 820])
    sessions[1].die()
    expect(lines().map(({ text }) => text)).toEqual(['no', 'yes', 'no'])
  })

  it('does not repeat, in the next session, what the new one reported before the old was lost', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[1].hear(['one', 600, 640])
    sessions[1].hear(['two', 660, 700])
    sessions[0].die()
    while (sessions.length < 3) await listen(CHUNK_MS)
    // Once it has caught up on what was held, the next session's sound runs right up to now.
    await listen(MINUTE)
    const at = (meetingMs: number) => sessions[2].sentMs - (nowMs - meetingMs)
    sessions[2].hear(
      ['one', at(startMs + 600), at(startMs + 640)],
      ['two', at(startMs + 660), at(startMs + 700)],
      ['three', at(startMs + 760), at(startMs + 800)]
    )
    const speech = lines().filter(({ kind }) => kind === 'speech')
    expect(speech.map(({ text }) => text)).toEqual(['one', 'two', 'three'])
  })

  it('does not repeat, after the old session is lost, a set-aside line the new one reported', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['see', startMs + 600, startMs + 640], ['you', startMs + 660, startMs + 700])
    sessions[1].hear(['see', 600, 640], ['you', 660, 700])
    sessions[1].die()
    sessions[0].die()
    while (sessions.length < 3) await listen(CHUNK_MS)
    await listen(MINUTE)
    const at = (meetingMs: number) => sessions[2].sentMs - (nowMs - meetingMs)
    sessions[2].hear(
      ['see', at(startMs + 600), at(startMs + 640)],
      ['you', at(startMs + 660), at(startMs + 700)],
      ['later', at(startMs + 760), at(startMs + 800)]
    )
    const speech = lines().filter(({ kind }) => kind === 'speech')
    expect(speech.map(({ text }) => text)).toEqual(['see you', 'later'])
  })

  it('keeps a word said again just across the boundary from where the new session heard it', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[1].hear(['no', 550, 590])
    sessions[1].hear(['yes', 620, 660])
    sessions[0].hear(['no', startMs + 300, startMs + 340])
    expect(lines().map(({ text }) => text)).toEqual(['no', 'yes', 'no'])
  })

  it('names the speaker of both parts of a line split at the boundary, as lines of their own', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].events.onSegment({
      text: 'hi there',
      words: [
        { text: 'hi', startMs: startMs + 300, endMs: startMs + 340, spoken: true },
        { text: ' ', startMs: startMs + 340, endMs: startMs + 340, spoken: false },
        { text: 'there', startMs: startMs + 600, endMs: startMs + 700, spoken: true },
      ],
      index: 4,
    })
    sessions[0].events.onSpeaker?.(4, 'speaker_1')
    sessions[1].die()
    const [first, rest] = lines()
    expect([first?.text, rest?.text]).toEqual(['hi', 'there'])
    expect(first?.ref).not.toBe(rest?.ref)
    expect(events.flatMap((e) => (e.type === 'speaker' ? [[e.ref, e.speaker]] : []))).toEqual([
      [first?.ref, 'speaker_1'],
      [rest?.ref, 'speaker_1'],
    ])
  })

  it('reports what the old session set aside when the meeting stops mid hand-over', async () => {
    await overlap()
    const startMs = sessions[0].sentMs
    await listen(750)
    sessions[0].hear(['past', startMs + 600, startMs + 700])
    expect(lines()).toEqual([])
    const finished = track.finish()
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await finished
    expect(
      lines()
        .filter(({ kind }) => kind === 'speech')
        .map(({ text }) => text)
    ).toEqual(['past'])
  })

  it('stays with the old session when the new one fails, and tries again', async () => {
    await overlap()
    sessions[1].die()
    await listen(5 * SECOND)
    const { sentMs } = sessions[0]
    sessions[0].hear(['still', sentMs - 1_000, sentMs])
    expect(lines().at(-1)?.text).toBe('still')
    await listen(2 * MINUTE)
    expect(sessions[0].closed).toBe(true)
    expect(sessions).toHaveLength(3)
  })
})

it('settles what is being said when asked, but not over and over', async () => {
  await listen(2 * SECOND)
  const ask = async () => {
    sessions[0].events.onPartial('So')
    void track.flush()
    await listen(2 * SECOND)
  }
  await ask()
  await ask()
  expect(sessions[0].flushes).toBe(1)
  await listen(2 * SECOND)
  await ask()
  expect(sessions[0].flushes).toBe(2)
})

describe('finishing', () => {
  it('waits for the last words, then closes', async () => {
    await listen(3 * SECOND)
    const finished = vi.fn()
    void track.finish().then(finished)
    await vi.advanceTimersByTimeAsync(200)
    expect(sessions[0].ends).toBe(1)
    sessions[0].hear(['earlier', 0, 1_000])
    await vi.advanceTimersByTimeAsync(200)
    sessions[0].hear(['goodbye', 2_000, 3_000])
    await vi.advanceTimersByTimeAsync(400)
    expect(finished).toHaveBeenCalled()
    expect(lines().map(({ text }) => text)).toEqual(['earlier', 'goodbye'])
    expect(sessions[0].closed).toBe(true)
  })

  it('does not wait long for a session that says nothing', async () => {
    await listen(SECOND)
    const finished = vi.fn()
    void track.finish().then(finished)
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    expect(finished).toHaveBeenCalled()
    expect(summary()).toEqual([])
  })

  it.each([
    ['heard words it never settled', () => sessions[0].events.onPartial('So')],
    ['no longer answered', () => Object.assign(sessions[0], { unansweredMs: 6 * SECOND })],
    ['ended', () => sessions[0].die()],
  ])('says what is missing when its session %s', async (_what, happens) => {
    await listen(4 * SECOND)
    sessions[0].hear(['heard', 0, 2_000])
    await listen(2 * SECOND)
    const finished = track.finish()
    happens()
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await finished
    expect(summary()).toEqual([
      ['heard', 0, 2_000],
      ['[gap]', 2_000, 6_000],
    ])
  })

  it('says what is missing of sound sent too late to be settled', async () => {
    await listen(4 * SECOND)
    sessions[0].hear(['heard', 0, 4_000])
    sessions[0].backlog = 1_000_000
    await listen(2 * SECOND)
    const finished = track.finish()
    await vi.advanceTimersByTimeAsync(200)
    sessions[0].backlog = 0
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await finished
    expect(summary().at(-1)).toEqual(['[gap]', 4_000, 6_000])
  })

  it('marks what was held for a session that never came', async () => {
    await listen(5 * SECOND)
    sessions[0].hear(['heard', 0, 5_000])
    available = false
    sessions[0].die()
    await listen(8 * SECOND)
    await track.finish()
    expect(summary().at(-1)).toEqual(['[gap]', 5_000, 13_000])
  })
})

describe('speakers', () => {
  const speakers = () => events.flatMap((e) => (e.type === 'speaker' ? [[e.ref, e.speaker]] : []))
  const say = (session: FakeSession, text: string, index: number) =>
    session.events.onSegment({
      text,
      words: [{ text, startMs: 0, endMs: 500, spoken: true }],
      index,
    })

  it.each<[string, string | null]>([
    ['who it was', 'speaker_1'],
    ['that nobody was recognized', null],
  ])('waits to close a session until it tells %s for the last words', async (_what, who) => {
    await listen(3 * SECOND)
    const finished = vi.fn()
    void track.finish().then(finished)
    await vi.advanceTimersByTimeAsync(200)
    say(sessions[0], 'goodbye', 7)
    await vi.advanceTimersByTimeAsync(600)
    expect(finished).not.toHaveBeenCalled()
    sessions[0].events.onSpeaker?.(7, who)
    await vi.advanceTimersByTimeAsync(400)
    expect(finished).toHaveBeenCalled()
    const [line] = lines()
    expect(speakers()).toEqual(who ? [[line?.ref, who]] : [])
  })

  it('closes a session whose last speaker never comes, though not at once', async () => {
    await listen(3 * SECOND)
    const finished = vi.fn()
    void track.finish().then(finished)
    say(sessions[0], 'goodbye', 7)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(finished).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(finished).toHaveBeenCalled()
  })

  it('says who spoke a segment that made no line, under a ref no line has', async () => {
    await listen(3 * SECOND)
    sessions[0].events.onSegment({ text: '', words: null, index: 2 })
    sessions[0].events.onSpeaker?.(2, 'speaker_0')
    say(sessions[0], 'hello', 3)
    sessions[0].events.onSpeaker?.(3, 'speaker_1')
    const [{ ref = '' }] = lines()
    const session = ref.slice(0, ref.lastIndexOf(':'))
    expect(lines()).toHaveLength(1)
    expect(speakers()).toEqual([
      [`${session}:2`, 'speaker_0'],
      [ref, 'speaker_1'],
    ])
  })

  it('tells what the people of a session are called, by that session', async () => {
    await listen(3 * SECOND)
    say(sessions[0], 'hello', 0)
    sessions[0].events.onSpeakerNames?.(new Map([['speaker_0', 'Dana Kim']]))
    const ref = lines()[0]?.ref ?? ''
    expect(events.filter((e) => e.type === 'speaker-names')).toEqual([
      {
        type: 'speaker-names',
        session: ref.slice(0, ref.lastIndexOf(':')),
        names: { speaker_0: 'Dana Kim' },
      },
    ])
  })

  it('says how well a session told speakers apart once it is over', async () => {
    await listen(3 * SECOND)
    const stats = { segments: 4, told: 3, unrecognized: 1, early: 2, split: 1, late: 0 }
    sessions[0].speakerStats = stats
    const finished = track.finish()
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await finished
    expect(events.filter((e) => e.type === 'speaker-stats')).toEqual([
      expect.objectContaining(stats),
    ])
  })
})

describe('key terms', () => {
  it('tells the session listening now, and the next ones once they are ready', async () => {
    keyterms = ['Dana Kim']
    await listen(SECOND)
    expect(sessions[0].keyterms).toEqual([['Dana Kim']])
    keyterms = ['Dana Kim', 'Sim']
    track.applyKeyterms()
    expect(sessions[0].keyterms).toEqual([['Dana Kim'], ['Dana Kim', 'Sim']])
    sessions[0].die()
    while (sessions.length < 2) await listen(CHUNK_MS)
    await listen(CHUNK_MS)
    expect(sessions[1].keyterms).toEqual([['Dana Kim', 'Sim']])
  })

  it('tells both sessions of a hand-over', async () => {
    while (sessions.length < 2) await listen(CHUNK_MS)
    await listen(CHUNK_MS)
    keyterms = ['Dana Kim']
    track.applyKeyterms()
    expect(sessions.map(({ keyterms }) => keyterms)).toEqual([[['Dana Kim']], [['Dana Kim']]])
  })
})

describe('placing chunks', () => {
  it('follows the sound through a late chunk, and the clock through a real skip', () => {
    const placer = new ChunkPlacer()
    let arrivedMs = CHUNK_MS
    const next = (lateMs = 0) => {
      const startMs = placer.place(CHUNK_MS, arrivedMs + lateMs)
      arrivedMs += CHUNK_MS
      return startMs
    }
    const starts = Array.from({ length: 100 }, (_, i) =>
      next(i % 20 === 0 && i > 0 ? 2 * SECOND : 0)
    )
    expect(starts).toEqual(Array.from({ length: 100 }, (_, i) => i * CHUNK_MS))

    arrivedMs += MINUTE
    const after = Array.from({ length: 60 }, () => next())
    expect(after.at(-1)).toBe(159 * CHUNK_MS + MINUTE)
    expect(after.every((startMs, i) => i === 0 || startMs > after[i - 1])).toBe(true)
  })
})
