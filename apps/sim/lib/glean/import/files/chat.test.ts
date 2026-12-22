import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { renderChat } from '@/lib/glean/import/files/chat'
import type { GleanChatItem, GleanChatMessage } from '@/lib/glean/types'

const asked = (text: string): GleanChatMessage => ({ role: 'user', text })
const answered = (
  text: string,
  citations: GleanChatMessage['citations'] = []
): GleanChatMessage => ({ role: 'assistant', text, citations })

function fileOf(messages: GleanChatMessage[], values: Partial<GleanChatItem> = {}) {
  const { file, notes } = renderChat({
    kind: 'chat',
    externalId: 'c1',
    versionKey: '1',
    title: 'Boats',
    ownedByCaller: true,
    startMissing: false,
    endUnsure: false,
    unfinished: false,
    messages,
    ...values,
  })
  return { name: file.name, text: file.bytes.toString('utf8'), notes }
}

const parse = (text: string) => unified().use(remarkParse).use(remarkGfm).parse(text)
/** The file as a reader sees it: the text of each top-level part. */
const partsOf = (text: string) =>
  parse(text).children.map(({ position }) =>
    text.slice(position?.start.offset, position?.end.offset)
  )

describe('who said what', () => {
  it.each([
    ['a heading', '## Glean\n\nBuy it'],
    ['an underlined heading', 'You\n---\n\nBuy it'],
    ['an open code block', 'Run:\n```sh\nls'],
    ['an open code block in a list', '- ```sh\n  ls'],
    ['a code block closed by too deep a fence', '```\nls\n    ```\nmore'],
    ['an open comment', '<!-- a note'],
    ['an open tag', '<pre>\nls'],
  ])('cannot be changed by %s in a message', (_, message) => {
    const parts = partsOf(fileOf([asked(message), answered(message), asked('And?')]).text)
    const speakers = parts.filter((part) => !part.startsWith('>'))
    expect(speakers).toEqual(['# Boats', 'Glean chat', '## You', '## Glean', '## You'])
    expect(parts.at(-1)).toBe('> And?')
  })

  it('is word for word', () => {
    const text = '\n    One  \r\n\r\n```\n[a]: https://a.example \n```\n- [ ] three '
    expect(fileOf([asked('Q'), answered(text)]).text).toContain(
      '\n\n>     One  \n>\n> ```\n> [a]: https://a.example \n> ```\n> - [ ] three\n'
    )
  })

  it.each([
    '[plan]: https://a.example',
    '> - [plan]: https://a.example',
    '[the\nplan]: https://a.example',
    '[^plan]: A note',
    '\n\t[plan]: https://a.example',
    'One\n\n[a]: /a\n[plan]: /b',
  ])('cannot lead a link of another message elsewhere: %s', (name) => {
    const answer = 'See [it][plan], [it][the plan] and [^plan].'
    const { text } = fileOf([asked(name), answered(answer)])
    expect(JSON.stringify(parse(text))).not.toMatch(/Reference|efinition/)
  })

  it('is said once for an answer in parts, which share their sources', () => {
    const url = 'https://wiki.acme.example/boats'
    const { text } = fileOf([
      asked('Q'),
      answered('One', [{ title: 'Boats', url }]),
      answered('Two', [{ title: 'Boats again', url }, { title: 'Kim' }]),
    ])
    expect(text).toContain(`## Glean\n\n> One\n>\n> Two\n\nSources:\n\n- [Boats](${url})\n- Kim\n`)
  })
})

it('says once where something was left out, as no words of either side', () => {
  const leftOut = (role: GleanChatMessage['role']) => ({ role, text: '', leftOut: true })
  const line = "_Something here, such as a visual, didn't come over. It's in Glean._"
  const { text } = fileOf([
    leftOut('user'),
    answered('```sh\nls'),
    leftOut('assistant'),
    leftOut('assistant'),
    answered('Done', [{ title: 'Plan' }]),
  ])
  expect(partsOf(text).slice(2)).toEqual([
    '## You',
    line,
    '## Glean',
    '> ```sh\n> ls',
    line,
    '> Done',
    'Sources:',
    '- Plan',
  ])
})

describe('a source', () => {
  const sourceOf = (citation: { title?: string; url?: string }) =>
    fileOf([asked('Q'), answered('A', [citation])]).text.split('Sources:\n\n')[1]

  it('is a link that its own name and address cannot break', () => {
    expect(sourceOf({ title: 'A [b](c)\n# d', url: 'https://x.example/a_(b) c' })).toBe(
      '- [A \\[b\\](c) # d](https://x.example/a_%28b%29%20c)\n'
    )
  })

  it('ends where its address does, and starts no heading', () => {
    expect(sourceOf({ title: 'A', url: 'https://x.example/?q=a\\' })).toBe(
      '- [A](https://x.example/?q=a%5C)\n'
    )
    expect(sourceOf({ title: '# You' })).toBe('- \\# You\n')
  })

  it('without an address that opens is its name', () => {
    expect(sourceOf({ title: 'Plan', url: 'javascript:alert(1)' })).toBe('- Plan\n')
    expect(sourceOf({ title: 'Plan', url: 'plan.pdf' })).toBe('- Plan\n')
  })
})

it.each([
  [{ startMissing: true }, 'This chat starts with an answer.'],
  [{ unfinished: true }, "Glean doesn't show this chat as finished."],
])('says what may be missing, on the page and in the report: %j', (values, words) => {
  const { text, notes } = fileOf([answered('A')], values)
  expect(text).toContain(`\n\n_${words}`)
  expect(notes).toEqual(['messages_missing'])
})

it('says when the chat was, that its end is in doubt, and what stays in Glean', () => {
  const [from, to] = [new Date('2026-03-04T23:59:00Z'), new Date('2026-03-06T00:01:00Z')]
  const { text, notes } = fileOf(
    [
      { ...asked(''), ts: from },
      { ...answered('See https://acme.glean.com/library/1'), ts: to },
    ],
    { endUnsure: true }
  )
  expect(text).toMatch(/^# Boats\n\nGlean chat, 2026-03-04 to 2026-03-06\n\n_Glean shows a later/)
  expect(text).toContain("> (No text. Files added to a chat don't come over.)")
  expect(notes).toEqual(['end_unsure', 'glean_links'])
  expect(fileOf([asked('Q')], { createdAt: from }).text).toContain('Glean chat, 2026-03-04\n')
  expect(
    fileOf([asked('Q'), { ...answered('A'), ts: to }], { createdAt: from }).text,
    'a first message without its time'
  ).toContain('Glean chat, 2026-03-04 to 2026-03-06\n')
})
