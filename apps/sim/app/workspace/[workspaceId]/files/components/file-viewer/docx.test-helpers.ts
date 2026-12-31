import JSZip from 'jszip'

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006'
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006'
const NAMESPACES = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="${OFFICE}/relationships" xmlns:m="${OFFICE}/math"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`

const LETTER = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>'

/** One inline image. */
export const IMAGE = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><a:graphic><a:graphicData><pic:pic>
  <pic:blipFill><a:blip r:embed="image"/></pic:blipFill>
  <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm></pic:spPr>
</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`

interface DocxParts {
  body: string
  /** The last section's properties. */
  sectPr?: string
  styles?: string
  numbering?: string
  fontTable?: string
  theme?: string
  header?: string
  linkTarget?: string
}

/** A Word file holding the given WordprocessingML, plus one image (`image`) and one link (`link`). */
export async function createDocx({
  body,
  sectPr = LETTER,
  styles = '',
  numbering = '',
  fontTable = '',
  theme = '',
  header = '',
  linkTarget = 'https://example.com/',
}: DocxParts): Promise<ArrayBuffer> {
  const relationship = (id: string, target: string, type = id) =>
    `<Relationship Id="${id}" Type="${OFFICE}/relationships/${type}" Target="${target}"/>`
  const image = relationship('image', 'media/image.png')
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="${PACKAGE}/content-types"><Default Extension="png" ContentType="image/png"/></Types>`
  )
  zip.file(
    '_rels/.rels',
    `<Relationships xmlns="${PACKAGE}/relationships">${relationship('officeDocument', 'word/document.xml')}</Relationships>`
  )
  zip.file(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PACKAGE}/relationships">
      <Relationship Id="link" Type="${OFFICE}/relationships/hyperlink" Target="${linkTarget}" TargetMode="External"/>
      ${image}${relationship('styles', 'styles.xml')}${relationship('numbering', 'numbering.xml')}
      ${relationship('fontTable', 'fontTable.xml')}${relationship('theme', 'theme.xml')}
      ${relationship('header', 'header.xml')}
    </Relationships>`
  )
  zip.file('word/media/image.png', new Uint8Array([137, 80, 78, 71]))
  zip.file('word/styles.xml', `<w:styles ${NAMESPACES}>${styles}</w:styles>`)
  zip.file('word/numbering.xml', `<w:numbering ${NAMESPACES}>${numbering}</w:numbering>`)
  zip.file('word/fontTable.xml', `<w:fonts ${NAMESPACES}>${fontTable}</w:fonts>`)
  zip.file(
    'word/_rels/fontTable.xml.rels',
    `<Relationships xmlns="${PACKAGE}/relationships">${relationship('font', 'fonts/font.odttf')}</Relationships>`
  )
  zip.file('word/fonts/font.odttf', new Uint8Array(64))
  zip.file(
    'word/theme.xml',
    `<a:theme ${NAMESPACES}><a:themeElements>${theme}</a:themeElements></a:theme>`
  )
  zip.file('word/header.xml', `<w:hdr ${NAMESPACES}>${header}</w:hdr>`)
  zip.file(
    'word/_rels/header.xml.rels',
    `<Relationships xmlns="${PACKAGE}/relationships">${image}</Relationships>`
  )
  zip.file(
    'word/document.xml',
    `<w:document ${NAMESPACES}><w:body>${body}${sectPr}</w:body></w:document>`
  )
  return zip.generateAsync({ type: 'arraybuffer' })
}

/** jsdom parses only the stylesheets of a page, so this stands in for parsing a detached one. */
export class PageStyleSheet {
  cssRules: CSSRule[] = []

  replaceSync(text: string) {
    const style = document.createElement('style')
    style.textContent = text
    document.head.append(style)
    this.cssRules = Array.from(style.sheet?.cssRules ?? [])
    style.remove()
  }
}
