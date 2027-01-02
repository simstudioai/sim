/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest'
import {
  findTextRanges,
  type FindTextShape,
} from '@/app/workspace/[workspaceId]/components/find-bar/text-ranges'

const SHAPE: FindTextShape = {
  excluded: 'style, [aria-hidden="true"]',
  block: 'p, li',
  boundary: 'img',
}

function render(html: string): Element {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe('findTextRanges', () => {
  it('finds a word a Word run or a PDF text item splits across inline nodes', () => {
    const ranges = findTextRanges(render('<p>Quar<b>terly</b> plan</p>'), 'QUARTERLY', SHAPE, 10)
    expect(ranges.map((range) => range.toString())).toEqual(['Quarterly'])
  })

  it('never joins the end of one paragraph to the start of the next', () => {
    const root = render('<p>alpha</p><p>beta</p>')
    expect(findTextRanges(root, 'alphabeta', SHAPE, 10)).toEqual([])
    expect(findTextRanges(root, 'alpha beta', SHAPE, 10)).toEqual([])
    expect(findTextRanges(root, 'beta', SHAPE, 10)).toHaveLength(1)
  })

  it('skips a rendered document stylesheet and hidden text', () => {
    const root = render(
      '<style>.docx p { color: red }</style><p aria-hidden="true">docx</p><p>docx file</p>'
    )
    const ranges = findTextRanges(root, 'docx', SHAPE, 10)
    expect(ranges.map((range) => range.startContainer.textContent)).toEqual(['docx file'])
  })

  it('stops at the limit so a common term cannot build a range per occurrence', () => {
    const root = render(`<p>${'a '.repeat(50)}</p>`)
    expect(findTextRanges(root, 'a', SHAPE, 3)).toHaveLength(3)
  })
})
