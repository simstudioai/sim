import { describe, expect, it } from 'vitest'
import { decodeToon, ToonDecodeError } from '@/lib/glean/toon'

describe('decodeToon', () => {
  it('reads an array that opens a list item when its rows sit level with the item’s other fields', () => {
    const decoded = decodeToon(
      [
        'documents[2]:',
        '  - attachments[2]{fileId}:',
        '    ARTIFACTS_scribe_aa',
        '    ASSISTANT_chat_bb',
        '    docType: scribe',
        '    owner:',
        '      name: Robin Vale',
        '  - docType: paper',
      ].join('\n')
    )

    expect(decoded).toEqual({
      documents: [
        {
          attachments: [{ fileId: 'ARTIFACTS_scribe_aa' }, { fileId: 'ASSISTANT_chat_bb' }],
          docType: 'scribe',
          owner: { name: 'Robin Vale' },
        },
        { docType: 'paper' },
      ],
    })
  })

  it('reads the same array when its rows are indented below the item’s other fields', () => {
    const decoded = decodeToon(
      ['documents[1]:', '  - attachments[1]{fileId}:', '      A_1', '    docType: scribe'].join(
        '\n'
      )
    )

    expect(decoded).toEqual({
      documents: [{ attachments: [{ fileId: 'A_1' }], docType: 'scribe' }],
    })
  })

  it('reads nested lists, objects and inline arrays', () => {
    const decoded = decodeToon(
      [
        'versions[2]:',
        '  - contentSize: 542',
        '    createdBy:',
        '      email: robin@example.com',
        '    hasInPlaceUpdates: true',
        '  - contentSize: 0',
        '    labels[2]: one,"two, three"',
        '    note: null',
        'threads[0]:',
      ].join('\n')
    )

    expect(decoded).toEqual({
      versions: [
        {
          contentSize: 542,
          createdBy: { email: 'robin@example.com' },
          hasInPlaceUpdates: true,
        },
        { contentSize: 0, labels: ['one', 'two, three'], note: null },
      ],
      threads: [],
    })
  })

  it('keeps separators, quotes and line breaks inside a quoted string', () => {
    const decoded = decodeToon(
      [
        'documents[1]{problemMessage,problemType,url}:',
        '  "Glean\'s reader, \\"v2\\": failed\\n- item: 1",UNKNOWN_ERROR_LINK,"https://x.example/a,b"',
        '"Odd key: yes"[1]: "a:b"',
      ].join('\n')
    )

    expect(decoded).toEqual({
      documents: [
        {
          problemMessage: 'Glean\'s reader, "v2": failed\n- item: 1',
          problemType: 'UNKNOWN_ERROR_LINK',
          url: 'https://x.example/a,b',
        },
      ],
      'Odd key: yes': ['a:b'],
    })
  })

  it('takes a Unicode line separator for text, which is what it is inside a value', () => {
    expect(
      decodeToon('notes[1]: "one\u2028two"\nitems[1]:\n  - a\u2029b\ntitle: x\u2028y')
    ).toEqual({
      notes: ['one\u2028two'],
      items: ['a\u2029b'],
      title: 'x\u2028y',
    })
  })

  it('reads a string of several megabytes', () => {
    const text = 'a "quoted" word\n'.repeat(800_000)

    expect(decodeToon(`content: ${JSON.stringify(text)}`)).toEqual({ content: text })
    expect(decodeToon(`parts[1]:\n  - ${JSON.stringify(text)}`)).toEqual({ parts: [text] })
  })

  it('keeps every escape and the whitespace at the edge of a value', () => {
    expect(decodeToon('a: "\\b\\f\\u00e9\\/"\nb: \u00a0x\u2028\r')).toEqual({
      a: '\b\f\u00e9/',
      b: '\u00a0x\u2028',
    })
  })

  it('is not held up by a long run of spaces', () => {
    const text = `a${' '.repeat(300_000)}b`

    expect(decodeToon(`content: ${JSON.stringify(text)}`)).toEqual({ content: text })
  })

  it('leaves an unquoted ID that only looks partly numeric as text', () => {
    expect(decodeToon('id: 19e47d0123456789abcdef0123456789\nrevision: 007')).toEqual({
      id: '19e47d0123456789abcdef0123456789',
      revision: '007',
    })
  })

  it.each([
    ['a list cut short', 'versions[2]:\n  - version: 1'],
    ['a table cut short', 'documents[2]{id}:\n  one'],
    ['more items than the header says', 'versions[1]:\n  - version: 1\n  - version: 2'],
    ['a row with a missing cell', 'documents[1]{id,url}:\n  one'],
    ['an escape it does not know', 'title: "a \\x b"'],
    ['a string cut short', 'title: "half a ti'],
    ['a line that is neither a field nor an item', 'documents[0]:\nSorry, try again later'],
  ])('refuses %s', (_name, text) => {
    expect(() => decodeToon(text)).toThrow(ToonDecodeError)
  })
})
