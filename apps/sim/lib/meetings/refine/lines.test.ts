import { describe, expect, it } from 'vitest'
import {
  buildLines,
  countWords,
  type HeardLine,
  inSpokenOrder,
  isClearlyWorse,
  joinPieces,
  labelVoices,
  toMeetingTime,
  withinCapture,
} from '@/lib/meetings/refine/lines'
import type { BatchWord } from '@/lib/speech/batch/elevenlabs'

const word = (text: string, start: number, end = start + 0.3, speakerId: string | null = null) =>
  ({ text, spaced: true, start, end, speakerId }) satisfies BatchWord

/** Paused at 10 s of file for a minute, then the Mac slept for 30 s after 20 s of file. */
const TIMELINE = [
  { fileMs: 0, meetingMs: 5_000 },
  { fileMs: 10_000, meetingMs: 75_000 },
  { fileMs: 20_000, meetingMs: 115_000 },
]

describe('toMeetingTime', () => {
  it('places a time in its stretch, and a stretch’s first moment in that stretch', () => {
    expect(toMeetingTime(TIMELINE, 2_000, 'start')).toBe(7_000)
    expect(toMeetingTime(TIMELINE, 10_000, 'start')).toBe(75_000)
    expect(toMeetingTime(TIMELINE, 10_000, 'end')).toBe(15_000)
    expect(toMeetingTime(TIMELINE, 25_000, 'start')).toBe(120_000)
  })

  it('treats file time as meeting time without a timeline', () => {
    expect(toMeetingTime([], 1_234.4, 'start')).toBe(1_234)
  })
})

describe('buildLines', () => {
  it('ends a line where the voice changes, at a pause, and where the audio was cut', () => {
    const lines = buildLines(
      [
        word('hi', 0, 0.3, 'a'),
        word('there', 0.4, 0.7, 'a'),
        word('hello', 0.8, 1.1, 'b'),
        word('again', 2, 2.3, 'b'),
        word('before', 9.5, 9.8, 'b'),
        word('after', 10.1, 10.4, 'b'),
      ],
      'others',
      TIMELINE
    )
    expect(lines.map(({ text, voice }) => [text, voice])).toEqual([
      ['hi there', 'a'],
      ['hello', 'b'],
      ['again', 'b'],
      ['before', 'b'],
      ['after', 'b'],
    ])
    expect(lines[4]).toMatchObject({ startMs: 75_100, endMs: 75_400 })
  })

  it('gives the owner’s own track no voices', () => {
    const lines = buildLines([word('one', 0, 0.3, 'x'), word('two', 0.4, 0.7, 'y')], 'me', [])
    expect(lines).toEqual([
      { track: 'me', text: 'one two', startMs: 0, endMs: 700, voice: null, spaced: true },
    ])
  })

  it('puts a space only where the provider heard one', () => {
    const characters = [...'今日の会議'].map((text, index) => ({
      ...word(text, index * 0.2, index * 0.2 + 0.2),
      spaced: false,
    }))
    const [line] = buildLines([...characters, word('Sim', 1.1)], 'me', [])
    expect(line.text).toBe('今日の会議 Sim')
  })

  it('starts a new line before one grows past what a line may hold', () => {
    const long = 'x'.repeat(2_500)
    const lines = buildLines([word(long, 0), word(long, 0.4)], 'me', [])
    expect(lines).toHaveLength(2)
  })
})

describe('countWords', () => {
  it('counts words however the language separates them', () => {
    expect(countWords([{ text: "Today, we're" }, { text: 'discussing the launch.' }])).toBe(5)
    const japanese = '今日の会議では、新しい製品の発売日について話し合います。'
    expect(countWords([{ text: japanese }])).toBeGreaterThan(8)
  })
})

describe('isClearlyWorse', () => {
  it.each([
    [0, 20, true],
    [0, 1, true],
    [0, 0, false],
    [29, 50, true],
    [30, 50, false],
    [5, 49, false],
    [100, 50, false],
  ])('%i words heard again against %i live: %s', (heard, live, worse) => {
    expect(isClearlyWorse(heard, live)).toBe(worse)
  })
})

describe('a piece of unbroken speech', () => {
  it('ends before it runs longer than a line may', () => {
    const words = Array.from({ length: 100 }, (_, index) =>
      word('go', index * 0.4, index * 0.4 + 0.3)
    )
    const lines = buildLines(words, 'me', [])
    expect(lines.map(({ startMs }) => startMs)).toEqual([0, 30_000])
    expect(lines.every(({ startMs, endMs }) => endMs - startMs <= 30_000)).toBe(true)
  })
})

describe('joinPieces', () => {
  const piece = (text: string, startMs: number, endMs: number, voice: string | null = null) =>
    ({ track: 'me', text, startMs, endMs, voice, spaced: true }) satisfies HeardLine
  const texts = (lines: HeardLine[]) => lines.map(({ text }) => text)

  it('keeps a sentence said slowly on one line', () => {
    const lines = joinPieces(
      [
        piece('What I want to see', 0, 1_300),
        piece('is', 2_900, 3_300),
        piece('when other companies', 5_100, 6_600),
        piece('start to sue.', 7_700, 9_900),
      ],
      []
    )
    expect(lines).toEqual([
      piece('What I want to see is when other companies start to sue.', 0, 9_900),
    ])
  })

  it('ends a line at a sentence that ends before a pause, or at a long pause', () => {
    const lines = joinPieces(
      [
        piece('Done.', 0, 500),
        piece('Next', 1_500, 2_000),
        piece('thing', 4_600, 5_000),
        piece('Right.', 5_200, 5_600),
        piece('then', 5_900, 6_200),
      ],
      []
    )
    expect(texts(lines)).toEqual(['Done.', 'Next', 'thing Right. then'])
  })

  it('ends a sentence by the marks of any script', () => {
    const lines = joinPieces(
      [
        piece('यह हो गया।', 0, 500),
        piece('C’est «fini.»', 1_500, 2_000),
        piece('تم؟', 3_000, 3_500),
        piece('next', 4_500, 5_000),
      ],
      []
    )
    expect(texts(lines)).toEqual(['यह हो गया।', 'C’est «fini.»', 'تم؟', 'next'])
  })

  it('ends a line where the other track speaks in the pause, or another voice does', () => {
    const lines = joinPieces(
      [piece('one', 0, 500), piece('two', 1_000, 1_500), piece('three', 1_600, 2_000, 'b')],
      [{ startMs: 700, endMs: 900 }]
    )
    expect(texts(lines)).toEqual(['one', 'two', 'three'])
    const unknown = (text: string, startMs: number) => ({
      ...piece(text, startMs, startMs + 400),
      track: 'others' as const,
    })
    expect(texts(joinPieces([unknown('one', 0), unknown('two', 900)], []))).toEqual(['one', 'two'])
    const underway = [{ startMs: 300, endMs: 800 }]
    expect(texts(joinPieces([piece('one', 0, 500), piece('two', 1_000, 1_500)], underway))).toEqual(
      ['one', 'two']
    )
    const before = [{ startMs: 0, endMs: 400 }]
    expect(texts(joinPieces([piece('one', 0, 500), piece('two', 1_000, 1_500)], before))).toEqual([
      'one two',
    ])
  })

  it('starts a new line rather than run past half a minute', () => {
    const pieces = Array.from({ length: 40 }, (_, index) =>
      piece('word', index * 1_000, index * 1_000 + 400)
    )
    expect(joinPieces(pieces, []).map(({ startMs }) => startMs)).toEqual([0, 30_000])
    const long = [piece('one', 0, 500), piece('two', 1_000, 31_000)]
    expect(texts(joinPieces(long, []))).toEqual(['one', 'two'])
  })

  it('joins words of a language written without spaces without adding any', () => {
    const lines = joinPieces(
      [piece('今日は', 0, 500), { ...piece('晴れ', 900, 1_200), spaced: false }],
      []
    )
    expect(texts(lines)).toEqual(['今日は晴れ'])
  })
})

describe('withinCapture', () => {
  it('leaves out, and counts, words placed before or after the capture', () => {
    const line = (startMs: number, endMs: number, text: string): HeardLine => ({
      track: 'me',
      text,
      startMs,
      endMs,
      voice: null,
      spaced: true,
    })
    const { kept, outsideWords } = withinCapture(
      [
        line(1_000, 2_000, 'before it began'),
        line(5_000, 6_000, 'in here'),
        line(9_000, 11_000, 'past the end now'),
      ],
      { startMs: 3_000, endMs: 10_000 }
    )
    expect(kept.map(({ text }) => text)).toEqual(['in here'])
    expect(outsideWords).toBe(7)
  })
})

describe('labelVoices', () => {
  const heard = (voice: string, startMs: number, endMs: number): HeardLine => ({
    track: 'others',
    text: 'words',
    startMs,
    endMs,
    voice,
    spaced: true,
  })
  const live = (speakerLabel: string, startMs: number, endMs: number) => ({
    speakerLabel,
    startMs,
    endMs,
  })

  it('pairs each voice with the live label it shares most speech with, one to one', () => {
    const labels = labelVoices(
      [heard('a', 0, 4_000), heard('b', 5_000, 9_000), heard('b', 20_000, 22_000)],
      [
        live('Speaker 2', 0, 4_000),
        live('Speaker 7', 5_000, 9_000),
        live('Speaker 2', 20_000, 21_000),
      ],
      7
    )
    expect(labels).toEqual(
      new Map([
        ['a', 'Speaker 2'],
        ['b', 'Speaker 7'],
      ])
    )
  })

  it('counts a live line that crosses a window once, so the label it shares most with wins', () => {
    const labels = labelVoices(
      [heard('a', 3_000, 12_000)],
      [live('Speaker 2', 3_000, 9_900), live('Speaker 1', 8_000, 12_000)],
      2
    )
    expect(labels.get('a')).toBe('Speaker 2')
  })

  it('keeps one live voice’s label for both halves the provider split it into', () => {
    const labels = labelVoices(
      [heard('a', 0, 10_000), heard('b', 10_000, 12_000)],
      [live('Speaker 1', 0, 12_000)],
      1
    )
    expect(labels.get('a')).toBe('Speaker 1')
    expect(labels.get('b')).toBe('Speaker 1')
  })

  it('gives a voice nobody heard live a label no line of the meeting has', () => {
    const labels = labelVoices([heard('new', 50_000, 52_000)], [live('Speaker 1', 0, 4_000)], 4)
    expect(labels.get('new')).toBe('Speaker 5')
  })

  it('leaves a voice without a label once all of them are taken', () => {
    expect(labelVoices([heard('late', 0, 1_000)], [], 999).has('late')).toBe(false)
  })
})

describe('inSpokenOrder', () => {
  it('orders by start, the owner first where two start together', () => {
    const line = (track: 'me' | 'others', startMs: number) => ({
      kind: 'speech' as const,
      track,
      speakerLabel: null,
      text: `${track}@${startMs}`,
      startMs,
      endMs: startMs + 1,
    })
    expect(
      inSpokenOrder([line('others', 5), line('others', 0), line('me', 0)]).map(({ text }) => text)
    ).toEqual(['me@0', 'others@0', 'others@5'])
  })
})
