/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest'
import { findLayoutPlaceholder, findMasterPlaceholder } from '@/lib/pptx-renderer/model/placeholder'
import { parseXml } from '@/lib/pptx-renderer/parser/xml-parser'

const shape = (ph: string) =>
  parseXml(
    `<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:nvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr></p:sp>`
  )

describe('findMasterPlaceholder', () => {
  const title = shape('type="title"')
  const body = shape('type="body" idx="1"')
  const date = shape('type="dt" idx="2"')

  it.each([
    { name: 'a content box with the number of the date', placeholder: { idx: 2 }, expected: body },
    { name: 'a date with another number', placeholder: { type: 'dt', idx: 10 }, expected: date },
    { name: 'a title slide title', placeholder: { type: 'ctrTitle' }, expected: title },
    { name: 'a subtitle', placeholder: { type: 'subTitle', idx: 1 }, expected: body },
    { name: 'a picture', placeholder: { type: 'pic', idx: 1 }, expected: undefined },
  ])('finds what $name inherits from', ({ placeholder, expected }) => {
    expect(findMasterPlaceholder([title, body, date], placeholder)).toBe(expected)
  })

  it('knows a master body that names no type', () => {
    const untyped = shape('idx="1"')
    expect(findMasterPlaceholder([title, untyped], { type: 'body', idx: 1 })).toBe(untyped)
  })
})

describe('findLayoutPlaceholder', () => {
  const caption = { node: shape('type="body" idx="1"') }
  const content = { node: shape('idx="13"') }
  const date = { node: shape('type="dt" idx="20"') }

  it.each([
    {
      name: 'its number, not the first of its type',
      placeholder: { type: 'body', idx: 13 },
      expected: content,
    },
    {
      name: 'its type when the number is another kind',
      placeholder: { type: 'dt', idx: 13 },
      expected: date,
    },
    {
      name: 'its type when no number matches',
      placeholder: { type: 'body', idx: 99 },
      expected: caption,
    },
    { name: 'nothing without a match', placeholder: { idx: 99 }, expected: undefined },
  ])('goes by $name', ({ placeholder, expected }) => {
    expect(findLayoutPlaceholder([caption, content, date], placeholder)).toBe(expected)
  })
})
