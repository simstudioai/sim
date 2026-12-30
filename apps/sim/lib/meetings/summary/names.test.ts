import { describe, expect, it } from 'vitest'
import {
  applyNames,
  type NameClaim,
  type NamingContext,
  verifyNames,
} from '@/lib/meetings/summary/names'
import type { SummaryLine } from '@/lib/meetings/summary/prompt'

const OWNER = 'Avery Stone'

/** Lines said in turn, five seconds apart, by the owner (`me`) or a voice. */
function conversation(...turns: [by: string, text: string][]): SummaryLine[] {
  return turns.map(([by, text], index): SummaryLine => ({
    seq: index + 1,
    kind: 'speech',
    track: by === 'me' ? 'me' : 'others',
    speakerLabel: by === 'me' ? null : by,
    speakerName: null,
    text,
    startMs: index * 5_000,
    endMs: index * 5_000 + 4_000,
  }))
}

const verify = (lines: SummaryLine[], claims: NameClaim[], context: Partial<NamingContext> = {}) =>
  verifyNames(claims, {
    lines,
    ownerName: OWNER,
    givenNames: [],
    attendees: [],
    ownAddress: null,
    ...context,
  })

const addressed = (label: string, name: string, addressLine: number, replyLine: number) => ({
  label,
  name,
  addressLine,
  replyLine,
  introLine: null,
})
const introduced = (label: string, name: string, introLine: number) => ({
  label,
  name,
  addressLine: null,
  replyLine: null,
  introLine,
})

const ASKED = conversation(
  ['me', 'Theo, can you take the pricing page?'],
  ['Speaker 1', 'Sure, I will have it by Friday.'],
  ['me', 'Great, thanks.'],
  ['Speaker 2', 'Next is the launch plan.']
)

describe('verifyNames', () => {
  it('names a voice that answers when someone else says its name', () => {
    expect(verify(ASKED, [addressed('Speaker 1', 'Theo', 1, 2)])).toEqual([
      { label: 'Speaker 1', name: 'Theo' },
    ])
  })

  it.each([
    ['decorated', 'Theo ✅'],
    ['marked up', '**Theo**'],
    ['in lower case', 'theo'],
    ['in capitals', 'THEO'],
    ['with an invisible direction mark', 'Theo\u202E'],
  ])('stores the name as the transcript spells it, not as the model wrote it %s', (_case, name) => {
    expect(verify(ASKED, [addressed('Speaker 1', name, 1, 2)])).toEqual([
      { label: 'Speaker 1', name: 'Theo' },
    ])
  })

  it('refuses a name longer than a name', () => {
    const long = `${'Bartholomew'.repeat(3)} ${'Fitzwilliam'.repeat(3)} ${'Montgomery'.repeat(3)}`
    const lines = conversation(['me', `${long}, can you take it?`], ['Speaker 1', 'Sure.'])
    expect(verify(lines, [addressed('Speaker 1', long, 1, 2)])).toEqual([])
  })

  it('spells the name as the one person invited by it does', () => {
    const lines = conversation(['me', 'Jose, can you take it?'], ['Speaker 1', 'Sure.'])
    expect(
      verify(lines, [addressed('Speaker 1', 'Jose', 1, 2)], {
        attendees: [
          { name: 'José', email: 'jose@example.com' },
          { name: 'Dana Whitfield', email: 'dana@example.com' },
        ],
      })
    ).toEqual([{ label: 'Speaker 1', name: 'José' }])
  })

  it('gives a first name said alone no invitee’s surname', () => {
    expect(
      verify(ASKED, [addressed('Speaker 1', 'Theo', 1, 2)], {
        attendees: [{ name: 'Theo Marchetti', email: 'theo@example.com' }],
      })
    ).toEqual([{ label: 'Speaker 1', name: 'Theo' }])
  })

  it.each([
    ['speaks of them', 'I sent Theo the deck yesterday.', 'Theo'],
    ['tells someone about them', 'Theo will send it, he said.', 'Theo'],
    ['names them in a list', 'We have Ana, Theo and Bo on it.', 'Theo'],
    ['speaks of what is theirs', "Thanks, James'.", 'James'],
    ['speaks of them by title', 'I talked to Mr. Smith, and he agreed.', 'Smith'],
    ['names them last in a list', 'We need Ana, Bo, Theo.', 'Theo'],
    ['names them first in a list', 'Theo, Bo and I will take it.', 'Theo'],
    ['names them first in a list with and', 'Can you, Theo, and Dana take it?', 'Theo'],
    ['names them after someone greeted', 'Hi Ana, Theo.', 'Theo'],
    ['names two people', 'Ana, Theo.', 'Theo'],
    ['names them before a hyphenated name', 'Theo, Jean-Luc and I will take it.', 'Theo'],
    ['describes them between commas', 'I told my manager, Theo, about it.', 'Theo'],
    ['stops mid-sentence after it', 'It is in your thread, Theo,', 'Theo'],
  ])('refuses a name someone %s rather than says to them', (_case, text, name) => {
    const lines = conversation(['me', text], ['Speaker 1', 'Sure.'])
    expect(verify(lines, [addressed('Speaker 1', name, 1, 2)])).toEqual([])
  })

  it.each([
    ['after a lead-in', 'So Theo, do you know?'],
    ['at the end of a question', 'Can you take it, Theo?'],
    ['on its own', 'Theo?'],
    ['after thanks', 'Thanks Theo.'],
    ['between commas after you', 'The next one is yours, Theo, actually.'],
    ['before what they say of themselves', 'Theo, I need the deck.'],
    ['before someone they speak of', 'Theo, Maria is waiting for your approval.'],
    ['after a word that starts the sentence', 'Sorry, Theo.'],
  ])('takes a name said to someone %s', (_case, text) => {
    const lines = conversation(['me', text], ['Speaker 1', 'Sure.'])
    expect(verify(lines, [addressed('Speaker 1', 'Theo', 1, 2)])).toEqual([
      { label: 'Speaker 1', name: 'Theo' },
    ])
  })

  it('keeps a name’s apostrophe and hyphen as the transcript writes them', () => {
    const lines = conversation(
      ['me', "Siobhan O'Connor, can you take it?"],
      ['Speaker 1', 'Sure.'],
      ['me', 'Jean-Luc, and you?'],
      ['Speaker 2', 'Yes.']
    )
    expect(
      verify(lines, [
        addressed('Speaker 1', 'Siobhan O’Connor', 1, 2),
        addressed('Speaker 2', 'Jean Luc', 3, 4),
      ])
    ).toEqual([
      { label: 'Speaker 1', name: "Siobhan O'Connor" },
      { label: 'Speaker 2', name: 'Jean-Luc' },
    ])
  })

  it('keeps every part of a hyphenated owner’s name off other voices', () => {
    const lines = conversation(['Speaker 1', 'Kate, is the deck ready?'], ['Speaker 2', 'Almost.'])
    expect(
      verify(lines, [addressed('Speaker 2', 'Kate', 1, 2)], { ownerName: 'Mary-Kate Stone' })
    ).toEqual([])
  })

  it('keeps every run of the owner’s name off other voices, and no other name', () => {
    const hyphenated = conversation(
      ['me', 'Jean-Luc, is the deck ready?'],
      ['Speaker 1', 'Almost.']
    )
    const claim = [addressed('Speaker 1', 'Jean-Luc', 1, 2)]
    expect(verify(hyphenated, claim, { ownerName: 'Jean-Luc Picard' })).toEqual([])
    expect(verify(hyphenated, claim, { ownerName: 'Mary-Kate O’Connor' })).toEqual([
      { label: 'Speaker 1', name: 'Jean-Luc' },
    ])
  })

  it.each([
    ['a word that starts the sentence', 'So Avery, is the deck ready?', 'So Avery'],
    ['a surname', 'Avery Lindqvist, is the deck ready?', 'Avery Lindqvist'],
    ['a lead-in', 'So Theo, is the deck ready?', 'So Theo'],
    ['another name', 'Theo and Dana, is the deck ready?', 'Theo and Dana'],
  ])('refuses the owner’s name, or a lead-in, with %s', (_case, text, name) => {
    const lines = conversation(['Speaker 1', text], ['Speaker 2', 'Almost.'])
    expect(verify(lines, [addressed('Speaker 2', name, 1, 2)])).toEqual([])
  })

  it('keeps the names the owner is invited by off other voices', () => {
    const lines = conversation(['Speaker 1', 'Ave, is the deck ready?'], ['Speaker 2', 'Almost.'])
    const attendees = [{ name: 'Ave Marchetti', email: 'avery@example.com' }]
    const claim = [addressed('Speaker 2', 'Ave', 1, 2)]
    expect(verify(lines, claim, { attendees, ownAddress: 'avery@example.com' })).toEqual([])
    expect(verify(lines, claim, { attendees, ownAddress: 'other@example.com' })).toEqual([
      { label: 'Speaker 2', name: 'Ave' },
    ])
  })

  it('reads the lines in the order they were said, not the order they arrived', () => {
    const lines = conversation(['Speaker 1', 'Sure, I will.'], ['me', 'Theo, can you take it?'])
    lines[0] = { ...lines[0], startMs: 6_000, endMs: 8_000 }
    lines[1] = { ...lines[1], startMs: 0, endMs: 4_000 }
    expect(verify(lines, [addressed('Speaker 1', 'Theo', 2, 1)])).toEqual([
      { label: 'Speaker 1', name: 'Theo' },
    ])
  })

  it('refuses a reply that started before the name was said', () => {
    const lines = conversation(['me', 'Theo, can you take it?'], ['Speaker 1', 'Sure.'])
    lines[0] = { ...lines[0], startMs: 1_000, endMs: 4_000 }
    lines[1] = { ...lines[1], startMs: 0, endMs: 2_000 }
    expect(verify(lines, [addressed('Speaker 1', 'Theo', 1, 2)])).toEqual([])
  })

  it('refuses a name the voice itself said to someone else', () => {
    const lines = conversation(
      ['Speaker 1', 'Theo, are you there?'],
      ['Speaker 1', 'I think we lost him.']
    )
    expect(verify(lines, [addressed('Speaker 1', 'Theo', 1, 2)])).toEqual([])
  })

  it('refuses a name the address line does not say, or says only in lower case', () => {
    expect(verify(ASKED, [addressed('Speaker 1', 'Dana', 1, 2)])).toEqual([])
    const lowered = conversation(['me', 'the rose, can you take it?'], ['Speaker 1', 'Sure.'])
    expect(verify(lowered, [addressed('Speaker 1', 'Rose', 1, 2)])).toEqual([])
  })

  it('refuses a reply that is not the voice’s own line', () => {
    expect(verify(ASKED, [addressed('Speaker 1', 'Theo', 1, 3)])).toEqual([])
    expect(verify(ASKED, [addressed('Speaker 2', 'Theo', 1, 2)])).toEqual([])
  })

  it('refuses a reply more than three lines later', () => {
    const lines = conversation(
      ['me', 'Theo, can you take the pricing page?'],
      ['me', 'It needs the new tiers.'],
      ['me', 'And the comparison table.'],
      ['me', 'By Friday ideally.'],
      ['Speaker 1', 'Sure.']
    )
    expect(verify(lines, [addressed('Speaker 1', 'Theo', 1, 5)])).toEqual([])
  })

  it('refuses a reply more than thirty seconds later', () => {
    const lines = conversation(
      ['me', 'Theo, can you take the pricing page?'],
      ['Speaker 1', 'Sure.']
    )
    lines[1] = { ...lines[1], startMs: 40_000, endMs: 42_000 }
    expect(verify(lines, [addressed('Speaker 1', 'Theo', 1, 2)])).toEqual([])
  })

  it('names neither voice when the next to speak is not the only one to answer', () => {
    const lines = conversation(
      ['me', 'Marisol, do you know what happens to the old laptops?'],
      ['Speaker 2', 'Mm-hmm. We could wipe them first.'],
      ['Speaker 1', 'Yes, the vendor destroys the drives.'],
      ['me', 'Good to know.']
    )
    expect(
      verify(lines, [
        addressed('Speaker 2', 'Marisol', 1, 2),
        addressed('Speaker 1', 'Marisol', 1, 3),
      ])
    ).toEqual([])
  })

  it('never gives the owner’s name, or a part of it, to another voice', () => {
    const lines = conversation(
      ['Speaker 1', 'Avery, is the deck ready?'],
      ['Speaker 2', 'Almost, one more slide.']
    )
    expect(verify(lines, [addressed('Speaker 2', 'Avery', 1, 2)])).toEqual([])
    expect(verify(lines, [addressed('Speaker 2', 'Avery Stone', 1, 2)])).toEqual([])
  })

  it('names neither voice when both are proven to have one name', () => {
    const lines = conversation(
      ['me', 'Theo, can you take the pricing page?'],
      ['Speaker 1', 'Sure.'],
      ['me', 'Theo, and the launch plan?'],
      ['Speaker 2', 'That one too.']
    )
    expect(
      verify(lines, [addressed('Speaker 1', 'Theo', 1, 2), addressed('Speaker 2', 'Theo', 3, 4)])
    ).toEqual([])
  })

  it('names neither voice when one is proven to have part of the name of the other', () => {
    const lines = conversation(
      ['Speaker 1', "Hi, I'm Theo Marchetti."],
      ['me', 'Theo, can you take the launch plan?'],
      ['Speaker 2', 'Sure.']
    )
    expect(
      verify(lines, [
        introduced('Speaker 1', 'Theo Marchetti', 1),
        addressed('Speaker 2', 'Theo', 2, 3),
      ])
    ).toEqual([])
    const apostrophes = conversation(
      ['Speaker 1', "Hi, I'm Siobhan O'Connor."],
      ['Speaker 2', "And I'm Liam O'Brien."]
    )
    expect(
      verify(apostrophes, [
        introduced('Speaker 1', "Siobhan O'Connor", 1),
        introduced('Speaker 2', "Liam O'Brien", 2),
      ])
    ).toEqual([
      { label: 'Speaker 1', name: "Siobhan O'Connor" },
      { label: 'Speaker 2', name: "Liam O'Brien" },
    ])
  })

  it('names neither voice when both are proven to have one name, however its apostrophe is written', () => {
    const lines = conversation(
      ['me', "Siobhan O'Connor, can you take the pricing page?"],
      ['Speaker 1', 'Sure.'],
      ['me', 'Siobhan O’Connor, and the launch plan?'],
      ['Speaker 2', 'That one too.']
    )
    expect(
      verify(lines, [
        addressed('Speaker 1', "Siobhan O'Connor", 1, 2),
        addressed('Speaker 2', 'Siobhan O’Connor', 3, 4),
      ])
    ).toEqual([])
  })

  it('names no voice proven to have two names', () => {
    const lines = conversation(
      ['Speaker 1', "Hi, I'm Theo."],
      ['me', 'Dana, welcome.'],
      ['Speaker 1', 'Thanks.']
    )
    expect(
      verify(lines, [introduced('Speaker 1', 'Theo', 1), addressed('Speaker 1', 'Dana', 2, 3)])
    ).toEqual([])
  })

  it('leaves a name the owner or the meeting app gave as it is, and lends it to no other voice', () => {
    const givenNames = [{ label: 'Speaker 1', name: 'Theo Marchetti' }]
    expect(verify(ASKED, [addressed('Speaker 1', 'Theo', 1, 2)], { givenNames })).toEqual([])
    const lines = conversation(
      ['me', 'Theo, can you take the pricing page?'],
      ['Speaker 2', 'Sure.']
    )
    expect(verify(lines, [addressed('Speaker 2', 'Theo', 1, 2)], { givenNames })).toEqual([])
  })

  it('refuses lines and voices the transcript does not have', () => {
    expect(verify(ASKED, [addressed('Speaker 1', 'Theo', 1, 99)])).toEqual([])
    expect(verify(ASKED, [introduced('Speaker 1', 'Theo', 42)])).toEqual([])
    expect(verify(ASKED, [addressed('Speaker 7', 'Theo', 1, 2)])).toEqual([])
  })

  it('names a voice that says its own name, and only then', () => {
    const lines = conversation(
      ['Speaker 1', "Hi all, I'm Dana, I run support."],
      ['Speaker 2', "I'm Theo's manager."],
      ['Speaker 3', 'This is Marisol, she joined Monday.'],
      ['Speaker 4', 'You can call me Tuesday.'],
      ['Speaker 5', "I think I'm Canadian."],
      ['Speaker 6', "She goes, I'm Rachel."],
      ['Speaker 7', 'My name is Daniel Oh.']
    )
    expect(
      verify(lines, [
        introduced('Speaker 1', 'Dana', 1),
        introduced('Speaker 2', 'Theo', 2),
        introduced('Speaker 3', 'Marisol', 3),
        introduced('Speaker 2', 'Dana', 1),
        introduced('Speaker 4', 'Tuesday', 4),
        introduced('Speaker 5', 'Canadian', 5),
        introduced('Speaker 6', 'Rachel', 6),
        introduced('Speaker 7', 'Daniel Oh', 7),
      ])
    ).toEqual([
      { label: 'Speaker 1', name: 'Dana' },
      { label: 'Speaker 7', name: 'Daniel Oh' },
    ])
  })

  it('takes the full name of a voice called by its first name that says its full name', () => {
    const lines = conversation(
      ['me', 'Theo, can you take it?'],
      ['Speaker 1', "Sure. I'm Theo Marchetti, by the way."]
    )
    expect(
      verify(lines, [
        addressed('Speaker 1', 'Theo', 1, 2),
        introduced('Speaker 1', 'Theo Marchetti', 2),
      ])
    ).toEqual([{ label: 'Speaker 1', name: 'Theo Marchetti' }])
  })
})

describe('applyNames', () => {
  it('calls each voice by its given name, else the proven one, and forgets a guess', () => {
    const lines = conversation(['Speaker 1', 'Hello.'], ['Speaker 2', 'Hi.'], ['Speaker 3', 'Hey.'])
    const guessed = lines.map((line) => ({ ...line, speakerName: 'Live Guess' }))
    expect(
      applyNames(
        guessed,
        [{ label: 'Speaker 1', name: 'Theo Marchetti' }],
        [
          { label: 'Speaker 1', name: 'Dana' },
          { label: 'Speaker 2', name: 'Dana' },
        ]
      ).map(({ speakerName }) => speakerName)
    ).toEqual(['Theo Marchetti', 'Dana', null])
  })
})
