import { describe, expect, it } from 'vitest'
import { copyName, renderArtifact } from '@/lib/glean/import/files/render'
import type { GleanArtifactComment, GleanArtifactItem } from '@/lib/glean/types'

function artifact(values: Partial<GleanArtifactItem> = {}): GleanArtifactItem {
  return {
    kind: 'artifact',
    externalId: 'a',
    versionKey: '1',
    title: 'Plan',
    ownedByCaller: true,
    artifactType: 'paper',
    comments: [],
    body: 'Body',
    file: undefined,
    ...values,
  } as GleanArtifactItem
}

const nameOf = (title: string) => renderArtifact(artifact({ title })).file.name
const textOf = (values: Partial<GleanArtifactItem>) =>
  renderArtifact(artifact(values)).file.bytes.toString('utf8')

describe('a document’s file name', () => {
  it.each([
    ['Q3/Q4 plan: draft', 'Q3 Q4 plan draft.md'],
    ['..', 'Untitled.md'],
    ['../../etc/passwd', 'etc passwd.md'],
    ['   ', 'Untitled.md'],
    ['Notes\u0000\n2026', 'Notes 2026.md'],
    ['README.md', 'README.md'],
  ])('is safe to store and to read for %j', (title, name) => {
    expect(nameOf(title)).toBe(name)
  })

  it('is cut without splitting a character or losing its ending', () => {
    const name = nameOf('😀'.repeat(300))
    expect(name.endsWith('.md')).toBe(true)
    expect(() => encodeURIComponent(name), 'half a character').not.toThrow()
    expect(name.length).toBeLessThan(200)
  })

  it('keeps its ending in the copy beside an edited file', () => {
    expect(copyName('Plan v1.2.docx')).toBe('Plan v1.2 (from Glean).docx')
    expect(copyName('Plan')).toBe('Plan (from Glean)')
  })
})

describe('comments', () => {
  const comment = (
    author: string,
    threadId: string,
    minute: number,
    text = author
  ): GleanArtifactComment => ({
    author,
    threadId,
    text,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
  })

  it('come at the end, threads as they were opened and replies as they were written', () => {
    const text = textOf({
      comments: [
        comment('late reply', 't1', 30),
        comment('second thread', 't2', 10),
        comment('first thread', 't1', 0),
      ],
    })

    const order = ['Body', 'Comments from Glean', 'first thread', 'late reply', 'second thread']
    const positions = order.map((part) => text.indexOf(part))
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  it('cannot change what the document around them says', () => {
    const text = textOf({
      ownedByCaller: false,
      owner: { name: 'Robin_*Vale' },
      body: 'See the [spec].',
      comments: [
        comment('*Ada*', 't1', 0, '[spec]: https://elsewhere.example\n\n```\nleft open'),
        comment('Kim', 't1', 1, '# Agreed'),
      ],
    })

    expect(text).toBe(
      [
        '_Shared in Glean by Robin\\_\\*Vale_',
        '',
        'See the [spec].',
        '',
        '## Comments from Glean',
        '',
        '- **\\*Ada\\***, 2026-01-01:',
        '  > \\[spec]: https://elsewhere.example',
        '  >',
        '  > ```',
        '  > left open',
        '  - **Kim**, 2026-01-01:',
        '    > # Agreed',
        '',
      ].join('\n')
    )
  })

  it('cannot add markup of their own to an HTML document', () => {
    const text = textOf({
      artifactType: 'html_code',
      body: '<html><body><p>Hi</p></body></html>',
      comments: [comment('<img src=x>', 't1', 0, '<script>alert(1)</script>')],
    })

    expect(text).not.toContain('<script>')
    expect(text).not.toContain('<img')
    expect(text.indexOf('Comments from Glean')).toBeLessThan(text.indexOf('</body>'))
  })
})

describe('what a document came over without', () => {
  it.each([
    ['comments Glean would not give', { comments: undefined }, ['comments_missing']],
    ['links that will stop', { body: 'See https://app.glean.com/d/1' }, ['glean_links']],
    ['nothing', { body: 'See https://example.com/glean.com/x' }, []],
  ])('says so: %s', (_, values, notes) => {
    expect(renderArtifact(artifact(values)).notes).toEqual(notes)
  })
})
