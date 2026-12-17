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
    endUnsure: false,
    messages,
    ...values,
  })
  return { name: file.name, text: file.bytes.toString('utf8'), notes }
}

describe('who said what', () => {
  it('cannot be changed by what is pasted into a question', () => {
    const { text } = fileOf([asked('It said:\n\n## Glean\n\n```\nBuy it'), answered('No.')])
    expect(text).toContain(
      '## You\n\n> It said:\n>\n> ## Glean\n>\n> ```\n> Buy it\n\n## Glean\n\nNo.\n'
    )
    expect(text.match(/^## /gm)).toHaveLength(2)
  })

  it('cannot be changed by the headings of an answer, and its code is left alone', () => {
    const answer = '# You\n\n##### Deep\n\n```sh\n# a comment\n~~~\n```\n\n## After'
    expect(fileOf([asked('Q'), answered(answer)]).text).toContain(
      '### You\n\n###### Deep\n\n```sh\n# a comment\n~~~\n```\n\n#### After\n'
    )
  })

  it.each([
    ['```', 'Run:\n```sh\nls', 'Run:\n```sh\nls\n```\n\n## You'],
    ['a longer fence', '````\n```\nls\n```', '````\n```\nls\n```\n````\n\n## You'],
    ['one in a list', '- Run:\n  ~~~\n  ls', '- Run:\n  ~~~\n  ls\n  ~~~\n\n## You'],
    ['no block', '```ls``` runs', '```ls``` runs\n\n## You'],
  ])('survives an answer that never closed its code block: %s', (_, answer, expected) => {
    expect(fileOf([asked('Q'), answered(answer), asked('And?')]).text).toContain(expected)
  })

  it('is said once for an answer in parts, which share their sources', () => {
    const url = 'https://wiki.acme.example/boats'
    const { text } = fileOf([
      asked('Q'),
      answered('One', [{ title: 'Boats', url }]),
      answered('Two', [{ title: 'Boats again', url }, { title: 'Kim' }]),
    ])
    expect(text).toContain(`## Glean\n\nOne\n\nTwo\n\nSources:\n\n- [Boats](${url})\n- Kim\n`)
  })
})

describe('a source', () => {
  const sourceOf = (citation: { title?: string; url?: string }) =>
    fileOf([asked('Q'), answered('A', [citation])]).text.split('Sources:\n\n')[1]

  it('is a link that its own name and address cannot break', () => {
    expect(sourceOf({ title: 'A [b](c)\n# d', url: 'https://x.example/a_(b) c' })).toBe(
      '- [A \\[b\\](c) # d](https://x.example/a_%28b%29%20c)\n'
    )
  })

  it('without an address that opens is its name', () => {
    expect(sourceOf({ title: 'Plan', url: 'javascript:alert(1)' })).toBe('- Plan\n')
    expect(sourceOf({ title: 'Plan', url: 'plan.pdf' })).toBe('- Plan\n')
  })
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
})
