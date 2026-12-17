/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDocx,
  IMAGE,
  PageStyleSheet,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx.test-helpers'
import { renderDocx } from '@/app/workspace/[workspaceId]/files/components/file-viewer/render-docx'

const RENDERED = '<w:lastRenderedPageBreak/>'
const EXPLICIT = '<w:br w:type="page"/>'

const run = (text: string, before = '') => `<w:r>${before}<w:t>${text}</w:t></w:r>`
const paragraph = (runs: string, properties = '') =>
  `<w:p><w:pPr>${properties}</w:pPr>${runs}</w:p>`
const cell = (...paragraphs: string[]) => `<w:tc>${paragraphs.join('')}</w:tc>`
const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`
const table = (...rows: string[]) => `<w:tbl>${rows.join('')}</w:tbl>`
const section = ({ type = '', landscape = false } = {}) =>
  `<w:sectPr>${type && `<w:type w:val="${type}"/>`}${
    landscape
      ? '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>'
      : '<w:pgSz w:w="12240" w:h="15840"/>'
  }</w:sectPr>`

let createdBlobUrls: number

beforeEach(() => {
  createdBlobUrls = 0
  vi.stubGlobal('CSSStyleSheet', PageStyleSheet)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => `blob:test/${++createdBlobUrls}`
      static revokeObjectURL() {}
    }
  )
})

async function render(parts: Parameters<typeof createDocx>[0]) {
  return renderDocx(await createDocx(parts))
}

/** What a reader sees on each page, with the blocks and cells apart. */
async function pageTexts(parts: Parameters<typeof createDocx>[0]) {
  const { pages } = await render(parts)
  return pages.map((page) =>
    Array.from(page.querySelectorAll('p'))
      .filter((block) => block.style.display !== 'none')
      .map((block) => block.textContent)
      .join('|')
  )
}

describe('pages of a document Word has laid out', () => {
  it('start at every break inside one paragraph', async () => {
    expect(
      await pageTexts({
        body: paragraph(
          run('one') +
            run('two', RENDERED) +
            `<w:hyperlink r:id="link">${run('three')}${run('four', RENDERED)}</w:hyperlink>` +
            `<w:ins>${run('five', RENDERED)}</w:ins>`
        ),
      })
    ).toEqual(['one', 'twothree', 'four', 'five'])
  })

  it('leave no blank line or page where a break, a paragraph and Word all start one', async () => {
    expect(
      await pageTexts({
        styles: `<w:style w:type="paragraph" w:styleId="Chapter"><w:pPr><w:pageBreakBefore/></w:pPr></w:style>
          <w:style w:type="paragraph" w:styleId="Appendix"><w:basedOn w:val="Chapter"/></w:style>
          <w:style w:type="paragraph" w:styleId="Note"><w:basedOn w:val="Chapter"/><w:pPr><w:pageBreakBefore w:val="0"/></w:pPr></w:style>`,
        body: [
          paragraph(run('one')),
          paragraph(`<w:r>${EXPLICIT}</w:r>`),
          paragraph(run('two', RENDERED)),
          paragraph(run('three', EXPLICIT + RENDERED)),
          paragraph(run('four', RENDERED), '<w:pageBreakBefore/>'),
          paragraph(run('five', RENDERED), '<w:pStyle w:val="Chapter"/>'),
          paragraph(run('six'), '<w:pStyle w:val="Appendix"/>'),
          paragraph(run('note'), '<w:pStyle w:val="Note"/>'),
          paragraph(run('seven'), '<w:pStyle w:val="Chapter"/><w:pageBreakBefore w:val="0"/>'),
          paragraph(run('eight', RENDERED)),
          paragraph(`<w:r>${EXPLICIT}</w:r>`),
          paragraph(run('nine'), '<w:pageBreakBefore/>'),
        ].join(''),
      })
    ).toEqual(['one|', 'two|', 'three', 'four', 'five', 'six|note|seven', 'eight|', 'nine'])
  })

  it('keep a page the author left blank', async () => {
    expect(
      await pageTexts({
        body: [
          paragraph(`${run('one')}<w:r>${EXPLICIT}</w:r>`),
          paragraph(`<w:r>${EXPLICIT}</w:r>`),
          paragraph(run('three', RENDERED)),
        ].join(''),
      })
    ).toEqual(['one', '', 'three'])
  })

  it('follow how each section starts, with its own page size', async () => {
    const parts = {
      body: [
        paragraph(run('cover'), section()),
        paragraph(run('columns'), section()),
        paragraph(run('more columns'), section({ type: 'continuous' })),
        paragraph(`${run('wide', RENDERED)}<w:r>${EXPLICIT}</w:r>`, section({ landscape: true })),
        paragraph(run('end'), section()),
        paragraph(run('end columns'), section({ type: 'continuous' })),
        paragraph(run('last', RENDERED)),
      ].join(''),
      sectPr: section({ type: 'continuous' }),
    }

    expect(await pageTexts(parts)).toEqual([
      'cover',
      'columns|more columns',
      'wide',
      'end|end columns',
      'last',
    ])
    const { pages } = await render(parts)
    expect(pages.map((page) => page.style.width)).toEqual([
      '612pt',
      '612pt',
      '792pt',
      '612pt',
      '612pt',
    ])
  })

  it('split a table between and inside its rows', async () => {
    expect(
      await pageTexts({
        body: [
          paragraph(run('intro')),
          table(
            row(cell(paragraph(run('a1'))), cell(paragraph(run('b1')))),
            row(cell(paragraph(run('a2', RENDERED))), cell(paragraph(run('b2')))),
            row(
              cell(paragraph(run('a3') + run('a3 rest', RENDERED))),
              cell(paragraph(run('b3')), paragraph(run('b3 rest', RENDERED))),
              cell(paragraph(run('c3')))
            ),
            row(
              cell(paragraph(run('a4')), paragraph(run('a4 rest', RENDERED))),
              cell(paragraph(run('b4', RENDERED)))
            )
          ),
          paragraph(run('after')),
          table(row(cell(paragraph(run('next', RENDERED))))),
        ].join(''),
      })
    ).toEqual(['intro|a1|b1', 'a2|b2|a3|b3|c3', 'a3 rest|b3 rest|a4', 'a4 rest|b4|after', 'next'])
  })

  it('take the text of a merged cell along to the rows it runs beside, and keep all of it', async () => {
    const merged = (value: string, ...content: string[]) =>
      `<w:tc><w:tcPr><w:vMerge w:val="${value}"/></w:tcPr>${content.join('')}</w:tc>`
    const wide = (text: string) =>
      `<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${paragraph(run(text))}</w:tc>`
    const parts = {
      body: table(
        row(
          wide('a1'),
          merged('restart', paragraph(run('m1') + run('m2', RENDERED) + run('m3', RENDERED)))
        ),
        row(cell(paragraph(run('a2', RENDERED))), cell(paragraph(run('b2'))), merged('continue')),
        row(cell(paragraph(run('a3'))), cell(paragraph(run('b3'))), merged('continue')),
        row(wide('a4'), merged('restart', paragraph(run('n1') + run('n2', RENDERED)))),
        row(wide('a5'), merged('continue'))
      ),
    }

    expect(await pageTexts(parts)).toEqual(['a1|m1', 'a2|b2|m2|m3|a3|b3|a4|n1|n2|a5'])
    const { pages } = await render(parts)
    expect(pages[1].querySelectorAll('td')[2].rowSpan).toBe(2)
  })

  it('stay whole in a table too wide for Word, whose columns every page would repeat', async () => {
    const cells = Array.from({ length: 64 }, (_, index) =>
      cell(paragraph(run(`c${index}`) + run('rest', RENDERED)))
    )
    const grid = `<w:tblGrid>${'<w:gridCol/>'.repeat(64)}</w:tblGrid>`
    const { pages } = await render({
      body: table(row(...cells)) + table(grid, row(cells[0])) + paragraph(run('end', RENDERED)),
    })

    expect(pages.map((page) => page.querySelectorAll('td').length)).toEqual([65, 0])
  })

  it('fall back to the breaks in the text past a count no real document reaches', async () => {
    const { pages } = await render({
      body: paragraph(run('x', RENDERED).repeat(5001)) + paragraph(run('end', EXPLICIT)),
    })

    expect(pages).toHaveLength(2)
  })

  it('read a header image once for all pages', async () => {
    const { pages } = await render({
      header: IMAGE,
      body: paragraph(run('one') + run('two', RENDERED) + run('three', RENDERED)),
      sectPr:
        '<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>',
    })

    expect(pages.map((page) => page.querySelector('img')?.getAttribute('src'))).toEqual(
      Array(3).fill('blob:test/1')
    )
    expect(createdBlobUrls).toBe(1)
  })
})

it('starts a page at each section and typed break when Word has recorded none', async () => {
  expect(
    await pageTexts({
      body: [
        paragraph(`${run('one')}<w:r>${EXPLICIT}</w:r>`),
        paragraph(run('two'), section()),
        paragraph(run('three'), section({ type: 'continuous' })),
      ].join(''),
      sectPr: section({ type: 'continuous' }),
    })
  ).toEqual(['one', 'two', 'three', ''])
})

describe('fonts of a document', () => {
  it('are followed by substitutes everywhere but in symbols and embedded fonts', async () => {
    const fonts = (name: string, eastAsia = '') =>
      `<w:rPr><w:rFonts w:ascii="${name}" w:eastAsia="${eastAsia}"/></w:rPr>`
    const { content } = await render({
      theme:
        '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Aptos Display"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/></a:minorFont></a:fontScheme>',
      styles: `<w:docDefaults><w:rPrDefault>${fonts('Cambria')}</w:rPrDefault></w:docDefaults>`,
      fontTable:
        '<w:font w:name="Calibri"><w:embedRegular r:id="font" w:fontKey="{00112233-4455-6677-8899-AABBCCDDEEFF}"/></w:font>',
      header: `<w:p><w:r>${fonts('Calibri', 'MS Mincho')}<w:t>header</w:t></w:r></w:p>`,
      sectPr: '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>',
      body: `<w:p><w:r>${fonts('Times New Roman,Bold')}<w:t>one name</w:t></w:r><w:r>${fonts('Wingdings')}<w:t>symbol run</w:t></w:r><w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r></w:p>`,
    })

    const css = Array.from(content.querySelectorAll('style'), (style) => style.textContent).join()
    expect(css).toContain('--docx-minorHAnsi-font: "Aptos", "Helvetica Neue", "Arial", sans-serif;')
    expect(css).toContain('font-family: "Cambria", "Caladea", "Georgia", serif;')
    expect(css).toMatch(/@font-face \{\s*font-family: Calibri;/)
    const inline = Array.from(
      content.querySelectorAll<HTMLElement>('span'),
      (span) => span.style.fontFamily
    )
    expect(inline.filter(Boolean)).toEqual([
      '"Calibri", "Carlito", "Helvetica Neue", "Arial", "MS Mincho", sans-serif',
      '"Times New Roman,Bold"',
      'Wingdings',
      'Wingdings',
    ])
  })
})

describe('symbols of a document', () => {
  const bullet = (level: number, font: string, text: string) =>
    `<w:lvl w:ilvl="${level}"><w:numFmt w:val="bullet"/><w:lvlText w:val="${text}"/><w:rPr><w:rFonts w:ascii="${font}" w:eastAsia="Times New Roman" w:hAnsi="${font}"/></w:rPr></w:lvl>`

  it('are Unicode bullets in every list of a definition, and keep their font where there is no counterpart', async () => {
    const { content } = await render({
      numbering: `<w:abstractNum w:abstractNumId="1">${bullet(0, 'Symbol', '\uf0b7')}${bullet(1, 'Wingdings', '\uf0a7')}${bullet(2, 'Wingdings', '\uf04a')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>`,
      body: paragraph(run('item'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
    })

    const css = Array.from(content.querySelectorAll('style'), (style) => style.textContent).join()
    const markers = Array.from(css.matchAll(/content: "([^\\"]*)[^}]*\}/g), ([rule, text]) => [
      text,
      /font-family: (\w+)/.exec(rule)?.[1],
    ])
    const ofOneList = [
      ['•', undefined],
      ['▪', undefined],
      ['\uf04a', 'Wingdings'],
    ]
    expect(markers).toEqual([...ofOneList, ...ofOneList])
  })

  it('are Unicode characters in the text, whichever way their code is written', async () => {
    const { pages } = await render({
      body: paragraph(
        '<w:r><w:sym w:font="Wingdings" w:char="F0FE"/><w:sym w:font="Symbol" w:char="00AE"/></w:r>'
      ),
    })

    expect(pages[0].textContent).toBe('☑→')
  })
})

describe('line spacing of a document', () => {
  it.each([
    { rule: 'no rule', attribute: '', lineHeight: '1.32' },
    { rule: 'auto', attribute: 'w:lineRule="auto"', lineHeight: '1.32' },
    { rule: 'exact', attribute: 'w:lineRule="exact"', lineHeight: '13.8pt' },
  ])('follows the text with $rule as Word does', async ({ attribute, lineHeight }) => {
    const { pages } = await render({
      body: paragraph(run('text'), `<w:spacing w:line="276" ${attribute}/>`),
    })

    expect(pages[0].querySelector('p')?.style.lineHeight).toBe(lineHeight)
  })
})

describe('styles of a document', () => {
  const cssOf = (content: DocumentFragment) =>
    Array.from(content.querySelectorAll('style'), (style) => style.textContent).join('\n')
  const theme = (color: string) =>
    `<a:clrScheme name="Office"><a:dk1><a:srgbClr val="${color}"/></a:dk1></a:clrScheme>`
  const style = (id: string, color: string) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:rPr><w:color w:val="${color}"/></w:rPr></w:style>`

  it.each([
    {
      from: 'a font',
      parts: { theme: theme('0;} @font-face{font-family:body;src:local(x)} .docx{') },
    },
    { from: 'a theme color', parts: { theme: theme('000;} body{display:none} .docx{') } },
    { from: 'a text color', parts: { styles: style('A', '000;} body{display:none} .docx{') } },
    { from: 'a style name', parts: { styles: style('a{} body{display:none} .docx_b', '000') } },
    { from: 'a selector list', parts: { styles: style('a, body', '000') } },
    {
      from: 'a grouped rule',
      parts: { theme: theme('0;} @media all{body{display:none}} .docx{') },
    },
  ])('cannot reach the rest of the page through $from', async ({ parts }) => {
    const { content } = await render({ body: paragraph(run('text')), ...parts })

    expect(cssOf(content)).not.toMatch(/\bbody\b/)
    expect(cssOf(content)).toContain('section.docx')
  })

  it('start with a rule, after which an import is not valid', async () => {
    const { content } = await render({ body: paragraph(run('text')) })

    const sheets = Array.from(content.querySelectorAll('style'), (style) => style.textContent)
    expect(sheets.length).toBeGreaterThan(0)
    for (const sheet of sheets) expect(sheet).toMatch(/^\.docx\s*\{\s*\}/)
  })

  it('are kept as written when they only style the document', async () => {
    const { content } = await render({
      theme: theme('112233'),
      styles: style('Heading 1', '445566'),
      body: paragraph(run('text')),
    })

    expect(cssOf(content)).toContain('.docx {\r\n  --docx-dk1-color: #112233;\r\n}')
    expect(cssOf(content)).toContain('p.docx_heading-1 span {\r\n  color: #445566;\r\n}')
  })
})
