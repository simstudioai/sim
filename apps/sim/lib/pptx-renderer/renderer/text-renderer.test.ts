/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest'
import { parseShapeNode } from '@/lib/pptx-renderer/model/nodes/shape-node'
import { parseXml } from '@/lib/pptx-renderer/parser/xml-parser'
import { createRenderContext } from '@/lib/pptx-renderer/renderer/render-context.test-helpers'
import { renderTextBody } from '@/lib/pptx-renderer/renderer/text-renderer'

const NAMESPACES =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'

const color = (hex: string) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`

const shape = (placeholder: string, text: string) =>
  parseXml(
    `<p:sp ${NAMESPACES}><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr/><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${text}</p:txBody></p:sp>`
  )

/** The master of PowerPoint's own template: 32pt bulleted text, and a 12pt date numbered 2. */
const MASTER = {
  textStyles: {
    bodyStyle: parseXml(
      `<p:bodyStyle ${NAMESPACES}>
        <a:lvl1pPr marL="342900" indent="-342900"><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="3200">${color('111111')}</a:defRPr></a:lvl1pPr>
        <a:lvl2pPr marL="742950" indent="-285750"><a:buFont typeface="Wingdings"/><a:buChar char="§"/><a:defRPr sz="2800">${color('111111')}</a:defRPr></a:lvl2pPr>
      </p:bodyStyle>`
    ),
  },
  placeholders: [
    shape('<p:ph type="body" idx="1"/>', '<a:lstStyle/>'),
    shape(
      '<p:ph type="dt" sz="half" idx="2"/>',
      '<a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="1200"/></a:lvl1pPr></a:lstStyle>'
    ),
  ],
}

function renderParagraphs(placeholder: string, paragraphs: string, layout = '<a:lstStyle/>') {
  const node = parseShapeNode(shape(placeholder, `<a:lstStyle/>${paragraphs}`))
  if (!node.textBody) throw new Error('The shape has no text')
  const context = createRenderContext()
  context.master = { ...context.master, ...MASTER }
  context.layout.placeholders = [{ node: shape(placeholder, layout) }]
  const container = document.createElement('div')
  renderTextBody(node.textBody, node.placeholder, context, container)
  return Array.from(container.querySelectorAll<HTMLElement>(':scope > div'))
}

const renderText = (...args: Parameters<typeof renderParagraphs>) =>
  renderParagraphs(...args).map((element) =>
    Array.from(element.querySelectorAll<HTMLElement>('span'), ({ textContent, style }) => ({
      text: textContent,
      size: style.fontSize,
      color: style.color,
      font: style.fontFamily,
    }))
  )

const paragraph = (text: string, properties = '', run = '', runAttributes = '') =>
  `<a:p>${properties}<a:r><a:rPr ${runAttributes}>${run}</a:rPr><a:t>${text}</a:t></a:r></a:p>`

describe('text of a content placeholder, which names no type', () => {
  it('takes the size and bullet of the master body text', () => {
    const [[bullet, text]] = renderText('<p:ph idx="1"/>', paragraph('First'))

    expect(bullet).toMatchObject({ text: '• ', size: '32pt' })
    expect(text).toMatchObject({ text: 'First', size: '32pt' })
  })

  it('does not take the style of a master date that has the same number', () => {
    const [[bullet, text]] = renderText('<p:ph sz="half" idx="2"/>', paragraph('Second box'))

    expect(bullet.text).toBe('• ')
    expect(text).toMatchObject({ size: '32pt' })
  })

  it('keeps what a closer level leaves unset', () => {
    const [[, text]] = renderText(
      '<p:ph idx="1"/>',
      paragraph('Text'),
      `<a:lstStyle><a:lvl1pPr><a:defRPr>${color('22AA22')}</a:defRPr></a:lvl1pPr></a:lstStyle>`
    )

    expect(text).toMatchObject({ size: '32pt', color: 'rgb(34, 170, 34)' })
  })
})

describe('bullets', () => {
  it('take the color and size of the text they open, scaled when asked', () => {
    const [[bullet]] = renderText(
      '<p:ph idx="1"/>',
      paragraph('Text', '<a:pPr><a:buSzPct val="50000"/></a:pPr>', color('FF0000'), 'sz="2000"')
    )

    expect(bullet).toMatchObject({ color: 'rgb(255, 0, 0)', size: '10pt' })
  })

  it('from a symbol font become Unicode characters', () => {
    const [[bullet]] = renderText('<p:ph idx="1"/>', paragraph('Text', '<a:pPr lvl="1"/>'))

    expect(bullet).toMatchObject({ text: '▪ ', font: '' })
  })

  it('give way to the numbers a paragraph asks for, or to none', () => {
    const [[number], plain, empty] = renderText(
      '<p:ph idx="1"/>',
      `${paragraph('One', '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>') +
        paragraph('Plain', '<a:pPr><a:buNone/></a:pPr>') 
        }<a:p/>`
    )

    expect(number.text).toBe('1. ')
    expect(plain.map(({ text }) => text)).toEqual(['Plain'])
    expect(empty).toEqual([])
  })
})

describe('a list of numbers', () => {
  const step = (level: number, startAt = '') =>
    paragraph('Step', `<a:pPr lvl="${level}"><a:buAutoNum type="arabicPeriod" ${startAt}/></a:pPr>`)

  it('counts each level on its own, from where the file says', () => {
    const paragraphs = renderText(
      '<p:ph idx="1"/>',
      `${step(0, 'startAt="3"') +
        step(1) +
        step(1) 
        }<a:p/>${ 
        step(0, 'startAt="3"') 
        }${step(1) 
        }${paragraph('Text') 
        }${step(0)}`
    )

    expect(paragraphs.map(([marker]) => marker?.text)).toEqual([
      '3. ',
      '1. ',
      '2. ',
      undefined,
      '4. ',
      '1. ',
      '• ',
      '1. ',
    ])
  })

  it('starts again when the numbering changes', () => {
    const letter = paragraph('Step', '<a:pPr><a:buAutoNum type="alphaLcPeriod"/></a:pPr>')
    const paragraphs = renderText(
      '<p:ph idx="1"/>',
      step(0) + step(0) + step(0, 'startAt="10"') + step(0, 'startAt="10"') + letter
    )

    expect(paragraphs.map(([marker]) => marker.text)).toEqual(['1. ', '2. ', '10. ', '11. ', 'a. '])
  })

  it('goes on counting where later steps leave out the start', () => {
    const paragraphs = renderText('<p:ph idx="1"/>', step(0, 'startAt="3"') + step(0) + step(0))

    expect(paragraphs.map(([marker]) => marker.text)).toEqual(['3. ', '4. ', '5. '])
  })

  it('goes on to two letters after the last one', () => {
    const letter = paragraph(
      'Step',
      '<a:pPr><a:buAutoNum type="alphaLcPeriod" startAt="26"/></a:pPr>'
    )

    const paragraphs = renderText('<p:ph idx="1"/>', letter + letter)

    expect(paragraphs.map(([marker]) => marker.text)).toEqual(['z. ', 'aa. '])
  })

  it.each(['Infinity', '1e15', '0', '-4', '2.5'])('ignores a start of %s', (startAt) => {
    const [[marker]] = renderText(
      '<p:ph idx="1"/>',
      paragraph('Step', `<a:pPr><a:buAutoNum type="romanUcPeriod" startAt="${startAt}"/></a:pPr>`)
    )

    expect(marker.text).toBe('I. ')
  })
})

describe('a paragraph that overrides its inherited style', () => {
  it('replaces spacing in points with a percentage', () => {
    const [inherited, overridden] = renderParagraphs(
      '<p:ph idx="1"/>',
      paragraph('Text') +
        paragraph('Text', '<a:pPr><a:spcBef><a:spcPct val="0"/></a:spcBef></a:pPr>')
    )

    expect(inherited.style.marginTop).toBe('10pt')
    expect(overridden.style.marginTop).toBe('0pt')
  })

  it('makes its bullet follow the text again', () => {
    const [[bullet]] = renderText(
      '<p:ph idx="1"/>',
      paragraph('Text', '<a:pPr><a:buClrTx/><a:buSzTx/><a:buFontTx/><a:buChar char="-"/></a:pPr>'),
      `<a:lstStyle><a:lvl1pPr><a:buClr><a:srgbClr val="FF0000"/></a:buClr><a:buSzPct val="60000"/><a:buFont typeface="Wingdings"/></a:lvl1pPr></a:lstStyle>`
    )

    expect(bullet).toEqual({ text: '- ', size: '32pt', color: 'rgb(17, 17, 17)', font: '' })
  })

  it('removes an inherited outline', () => {
    const [element] = renderParagraphs(
      '<p:ph idx="1"/>',
      paragraph('Text', '', '<a:ln><a:noFill/></a:ln>'),
      `<a:lstStyle><a:lvl1pPr><a:defRPr><a:ln w="9525">${color('FF0000')}</a:ln></a:defRPr></a:lvl1pPr></a:lstStyle>`
    )

    expect(element.innerHTML).not.toContain('stroke')
  })
})

describe('text', () => {
  it('keeps its bullet and lines together when line spacing is exact', () => {
    const [element] = renderParagraphs(
      '<p:ph idx="1"/>',
      '<a:p><a:pPr><a:lnSpc><a:spcPts val="3000"/></a:lnSpc></a:pPr><a:r><a:t>one</a:t></a:r><a:br/><a:r><a:t>two</a:t></a:r></a:p>'
    )

    expect(Array.from(element.children, (line) => line.textContent)).toEqual(['• one', 'two'])
  })

  it('adds the East Asian font a run names to the inherited Latin one', () => {
    const [[, text]] = renderText(
      '<p:ph idx="1"/>',
      paragraph('Text', '', '<a:ea typeface="KaiTi"/>'),
      '<a:lstStyle><a:lvl1pPr><a:defRPr><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr></a:lstStyle>'
    )

    expect(text.font).toBe('"Calibri", "Carlito", "Helvetica Neue", "Arial", "KaiTi", sans-serif')
  })

  it('of a footer does not take the style of the body', () => {
    const [[footer]] = renderText('<p:ph type="ftr" idx="11"/>', paragraph('Footer'))

    expect(footer).toMatchObject({ text: 'Footer', size: '12pt', color: 'rgb(0, 0, 0)' })
  })

  it('in a symbol font becomes Unicode, and ordinary text beside a symbol font stays', () => {
    const texts = (text: string, run: string) =>
      renderText('<p:ph idx="1"/>', paragraph(text, '', run))[0][1]

    expect(texts('ü', '<a:latin typeface="Wingdings"/>').text).toBe('✓')
    expect(texts('à', '<a:sym typeface="Wingdings"/>').text).toBe('→')
    expect(texts('no', '<a:sym typeface="Wingdings"/>').text).toBe('no')
  })
})
