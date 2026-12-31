/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import {
  nameVoices,
  type Span,
  type SpeakerTurn,
  type VoiceSpeech,
} from '@/lib/meetings/voice-names'

const said = (label: string, startMs: number, endMs: number): VoiceSpeech => ({
  label,
  startMs,
  endMs,
})
const shown = (name: string, startMs: number, endMs: number): SpeakerTurn => ({
  kind: 'speaking',
  name,
  startMs,
  endMs,
})
const alone = (name: string, startMs: number, endMs: number): SpeakerTurn => ({
  kind: 'roster',
  name,
  startMs,
  endMs,
})
const names = (
  others: VoiceSpeech[],
  turns: SpeakerTurn[],
  me: Span[] = [],
  ownerName: string | null = null
) => Object.fromEntries(nameVoices({ others, me, turns, ownerName }))

describe('nameVoices', () => {
  it('names each voice after whoever was shown speaking while it spoke', () => {
    expect(
      names(
        [said('Speaker 1', 0, 4_000), said('Speaker 2', 5_000, 9_000)],
        [shown('Dana', 0, 4_000), shown('Sam', 5_000, 9_000)]
      )
    ).toEqual({ 'Speaker 1': 'Dana', 'Speaker 2': 'Sam' })
  })

  it('finds how far the indicator runs behind the sound before crediting anyone', () => {
    // Two-second turns, each shown 1.2 s late: at the default lag every voice looks shared.
    const others: VoiceSpeech[] = []
    const turns: SpeakerTurn[] = []
    for (let i = 0; i < 40; i++) {
      const [label, name] = i % 2 === 0 ? ['Speaker 1', 'Dana'] : ['Speaker 2', 'Sam']
      others.push(said(label, i * 2_000, i * 2_000 + 2_000))
      turns.push(shown(name, i * 2_000 + 1_200, i * 2_000 + 3_200))
    }
    expect(names(others, turns)).toEqual({ 'Speaker 1': 'Dana', 'Speaker 2': 'Sam' })
  })

  it('credits nobody while two people are shown speaking at once', () => {
    expect(
      names([said('Speaker 1', 0, 4_000)], [shown('Dana', 0, 4_000), shown('Sam', 0, 4_000)])
    ).toEqual({})
  })

  it('leaves a voice unnamed when two names were shown about as long', () => {
    expect(
      names([said('Speaker 1', 0, 10_000)], [shown('Dana', 0, 5_000), shown('Sam', 5_000, 10_300)])
    ).toEqual({ 'Speaker 1': null })
  })

  it('does not name a voice after the owner, whose own tile lights while they speak', () => {
    expect(
      names(
        [said('Speaker 1', 0, 4_000)],
        [shown('Owen', 0, 4_000), shown('Owen', 10_000, 20_000)],
        [{ startMs: 10_000, endMs: 20_000 }]
      )
    ).toEqual({})
  })

  it('names a colleague who shares the owner’s name, heard on the others’ track', () => {
    expect(
      names(
        [said('Speaker 1', 0, 8_000)],
        [shown('Owen', 0, 8_000), shown('Owen', 10_000, 12_000)],
        [{ startMs: 10_000, endMs: 12_000 }]
      )
    ).toEqual({ 'Speaker 1': 'Owen' })
  })

  it('gives one name to every voice speech-to-text split one person into', () => {
    expect(
      names(
        [said('Speaker 1', 0, 4_000), said('Speaker 3', 10_000, 14_000)],
        [shown('Dana', 0, 4_000), shown('Dana', 10_000, 14_000)]
      )
    ).toEqual({ 'Speaker 1': 'Dana', 'Speaker 3': 'Dana' })
  })

  it('needs enough speech, and enough of it shown, to name a voice', () => {
    expect(names([said('Speaker 1', 0, 2_500)], [shown('Dana', 0, 2_500)])).toEqual({
      'Speaker 1': null,
    })
    expect(names([said('Speaker 1', 0, 10_000)], [shown('Dana', 0, 2_800)])).toEqual({
      'Speaker 1': null,
    })
  })

  it('does not name a short voice after the one before, whose indicator stayed lit into it', () => {
    // Sam speaks 3.2 s right after Dana; Zoom keeps Dana lit over 2.2 s of it, then shows Sam.
    expect(
      names(
        [said('Speaker 1', 0, 10_000), said('Speaker 2', 10_000, 13_200)],
        [shown('Dana', 0, 12_500), shown('Sam', 12_500, 13_500)]
      )
    ).toEqual({ 'Speaker 1': 'Dana', 'Speaker 2': null })
  })

  it('does not name a voice that only interjects while someone else stays lit after them', () => {
    const others: VoiceSpeech[] = []
    for (let i = 0; i < 10; i++) {
      others.push(said('Speaker 1', i * 5_000, i * 5_000 + 4_000))
      others.push(said('Speaker 2', i * 5_000 + 4_000, i * 5_000 + 5_000))
    }
    expect(names(others, [shown('Dana', 0, 51_000)])).toEqual({
      'Speaker 1': 'Dana',
      'Speaker 2': null,
    })
  })

  it('names the only other person in the call when they were shown speaking too briefly', () => {
    const others = [said('Speaker 1', 0, 5_000)]
    const pair = [alone('Owen', 0, 60_000), alone('Dana', 0, 60_000)]
    expect(names(others, [shown('Dana', 0, 3_300), ...pair], [], 'Owen')).toEqual({
      'Speaker 1': 'Dana',
    })
    expect(names(others, [shown('Sam', 0, 3_300), ...pair], [], 'Owen')).toEqual({
      'Speaker 1': null,
    })
  })

  it('names no voice after a device, a room or a placeholder shown in place of a person', () => {
    for (const name of [
      'Dana’s iPhone',
      'iPhone 15',
      'Galaxy S23',
      'Pixel 8',
      'Dana’s Pixel',
      'Conference Room 4B',
      'Boardroom',
      'Board Room',
      'Conf Room 3',
      'Huddle Room 2',
      'Room 12',
      'Guest',
      'Guest 2',
      'Guest (unverified)',
      'Zoom user',
      'Call-in User 2',
      '+1 (415) 555-0100',
    ]) {
      expect(names([said('Speaker 1', 0, 4_000)], [shown(name, 0, 4_000)])).toEqual({
        'Speaker 1': null,
      })
    }
  })

  it('names a voice after a person whose name reads like a device, a room or a guest', () => {
    for (const name of [
      'Guest, John',
      'Room, Adrian',
      'Galaxy Smith',
      'Ana Pixel',
      'Roomi Pixley',
      'Iphoneé Diaz',
    ]) {
      expect(names([said('Speaker 1', 0, 4_000)], [shown(name, 0, 4_000)])).toEqual({
        'Speaker 1': name,
      })
    }
  })

  it('says nothing of a voice the app showed nobody for, so its name stands', () => {
    expect(
      names(
        [said('Speaker 1', 0, 4_000), said('Speaker 2', 20_000, 24_000)],
        [shown('Dana', 0, 4_000)]
      )
    ).toEqual({ 'Speaker 1': 'Dana' })
  })

  it('names voices after the only other person in the call when nobody was shown speaking', () => {
    expect(
      names(
        [said('Speaker 1', 0, 4_000), said('Speaker 2', 30_000, 34_000)],
        [alone('Dana', 0, 60_000)]
      )
    ).toEqual({ 'Speaker 1': 'Dana', 'Speaker 2': 'Dana' })
  })

  it('takes the other of two people in the call when the app could not tell which is the owner', () => {
    const others = [said('Speaker 1', 0, 4_000)]
    const pair = [alone('Dana Kim', 0, 60_000), alone('Owen  Lee', 0, 60_000)]
    expect(names(others, pair, [], 'owen lee')).toEqual({ 'Speaker 1': 'Dana Kim' })
    expect(names(others, pair, [], 'Someone Else')).toEqual({})
    expect(names(others, pair)).toEqual({})
  })

  it('prefers who was shown speaking over who was in the call', () => {
    expect(
      names(
        [said('Speaker 1', 0, 4_000), said('Speaker 2', 30_000, 34_000)],
        [alone('Dana', 0, 60_000), shown('Sam', 0, 4_000)]
      )
    ).toEqual({ 'Speaker 1': 'Sam', 'Speaker 2': 'Dana' })
  })

  it('names from the roster a voice the app showed too little of speaking', () => {
    expect(
      names([said('Speaker 1', 0, 10_000)], [alone('Dana', 0, 60_000), shown('Dana', 0, 2_300)])
    ).toEqual({ 'Speaker 1': 'Dana' })
  })

  it('leaves speech the call had more people for unnamed by the roster', () => {
    expect(
      names(
        [said('Speaker 1', 0, 4_000), said('Speaker 2', 30_000, 34_000)],
        [alone('Dana', 0, 10_000)]
      )
    ).toEqual({ 'Speaker 1': 'Dana' })
  })

  it('names nothing without lines or turns', () => {
    expect(names([], [shown('Dana', 0, 4_000)])).toEqual({})
    expect(names([said('Speaker 1', 0, 4_000)], [])).toEqual({})
  })
})
