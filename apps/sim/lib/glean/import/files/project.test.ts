/**
 * @vitest-environment jsdom
 */
import type { JSONContent } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { renderChat } from '@/lib/glean/import/files/chat'
import { renderProject } from '@/lib/glean/import/files/project'
import type { GleanProjectEntry } from '@/lib/glean/types'
import { parseMarkdownToDoc } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/markdown-parse'
import { isRoundTripSafe } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/round-trip-safety'

const item = { externalId: '1', versionKey: '1', ownedByCaller: true }

function pageOf(entries: Partial<GleanProjectEntry>[], description?: string) {
  const { file } = renderProject({
    ...item,
    kind: 'project',
    title: 'Boats',
    name: 'Boats',
    description,
    items: entries.map((entry) => ({ isNote: false, ...entry })),
    missing: 0,
  })
  return file.bytes.toString('utf8')
}

const textOf = ({ text = '', content = [] }: JSONContent): string =>
  text + content.map(textOf).join('')

/** The links of a file as Sim's own editor opens it: what each says, and where a click leads. */
function linksIn(text: string): [string | undefined, string][] {
  const within = (node: JSONContent): [string | undefined, string][] => [
    ...(node.marks ?? []).flatMap(({ type, attrs }): [string | undefined, string][] =>
      type === 'link' ? [[node.text, attrs?.href]] : []
    ),
    ...(node.content ?? []).flatMap(within),
  ]
  return within(parseMarkdownToDoc(text))
}

describe('a link in an imported file, opened in Sim', () => {
  it.each([
    ['an ordinary page', 'Plan', 'https://docs.example/d/1aB_c-D/edit?tab=t.0&x=1#h-2'],
    [
      'a name with Markdown in it',
      'Plan [v2] *final* ~~old~~ <b> `x` #1 | 50%',
      'https://a.example/1',
    ],
    ['an address with brackets and spaces', 'Plan', 'https://a.example/x_(y) z'],
    ['no name', undefined, 'https://a.example/long_path/to_it'],
  ])('leads where it did: %s', (_, title, url) => {
    const { href } = new URL(url)
    const text = pageOf([{ title, url, description: 'Why [it](x) is here' }])
    const [link, ...others] = linksIn(text)
    expect([link[0], decodeURI(link[1])]).toEqual([title ?? url, decodeURI(href)])
    expect(others).toEqual([])
    expect(isRoundTripSafe(text), 'it can be edited without losing anything').toBe(true)
  })

  it.each([
    ['Read https://a.example/my_page, then rest_up.', 'https://a.example/my_page'],
    ['On https://a.example/Boat_(sailing)', 'https://a.example/Boat_(sailing)'],
    ['See [the plan](https://a.example/my_plan).', 'https://a.example/my_plan'],
    ['https://a.example/my_page', 'https://a.example/my_page'],
  ])('leads where one in a note or a description does: %s', (words, address) => {
    const text = pageOf([
      { isNote: true, description: words },
      { title: 'Page', description: words },
    ])
    expect(linksIn(text).map(([, href]) => decodeURI(href))).toEqual([address, address])
    const shown = words.replace(/\[(.*)\]\(.*\)/, '$1')
    expect(textOf(parseMarkdownToDoc(text))).toBe(`BoatsNote${shown}Page: ${shown}`)
    expect(isRoundTripSafe(text)).toBe(true)
  })

  it('leads there from a chat’s sources too', () => {
    const url = 'https://a.example/x_(y)'
    const { file } = renderChat({
      ...item,
      kind: 'chat',
      title: 'Boats',
      startMissing: false,
      endUnsure: false,
      unfinished: false,
      messages: [
        { role: 'user', text: 'Which?' },
        { role: 'assistant', text: 'Blue.', citations: [{ title: 'Plan', url }] },
      ],
    })
    const links = linksIn(file.bytes.toString('utf8'))
    expect(links.map(([name, href]) => [name, decodeURI(href)])).toEqual([['Plan', url]])
  })
})

describe('what is in a project', () => {
  it('is in Glean’s order, with where each thing lives, and notes written out', () => {
    const text = pageOf([
      { title: 'Plan', url: 'https://wiki.example/1', source: 'CONFLUENCE', description: 'First' },
      { title: 'Costs', url: 'https://drive.example/2', source: 'GDRIVE' },
      { isNote: true, title: 'Remember', description: 'Paint it\nblue\n\n# Loud' },
      { isNote: true, description: 'And sail' },
      { isNote: true, title: '3. Ship' },
      { title: 'Odd', url: 'javascript:alert(1)' },
    ])
    expect(text).toBe(
      [
        '# Boats\n',
        '- [Plan](https://wiki.example/1) (Confluence): First',
        '- [Costs](https://drive.example/2) (Google Drive)',
        '- Remember\n',
        '  > Paint it',
        '  > blue',
        '  >',
        '  > # Loud\n',
        '- Note\n',
        '  > And sail\n',
        '- 3\\. Ship',
        '- Odd\n',
      ].join('\n')
    )
    expect(parseMarkdownToDoc(text).content?.map(({ type }) => type)).toEqual([
      'heading',
      'bulletList',
    ])
    expect(isRoundTripSafe(text)).toBe(true)
  })

  it('says once that links to Glean need Glean, and only if it has any', () => {
    const said = (...urls: string[]) =>
      pageOf(urls.map((url) => ({ title: 'A', url }))).split('only open while you have Glean')
        .length - 1
    const inGlean = 'https://acme.glean.com/chat/agents/1'
    expect(said(inGlean, inGlean, 'https://a.example')).toBe(1)
    const inNote = pageOf([{ isNote: true, description: `See ${inGlean}` }])
    expect(inNote).toContain('only open while you have Glean')
    expect(said('https://a.example')).toBe(0)
  })

  it('says so when there is nothing, and cannot be taken over by its description', () => {
    expect(pageOf([], '## Mine\n```')).toBe('# Boats\n\n> ## Mine\n> ```\n\nNothing was in it.\n')
  })
})
