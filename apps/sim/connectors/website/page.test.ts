import { describe, expect, it } from 'vitest'
import { decodePage, robotsHeaderNoindex } from '@/connectors/website/page'

const html = (head: string, text: string) => `<html><head>${head}</head><body>${text}</body></html>`

describe('website page decoding', () => {
  it('lets a byte order mark override a declared charset', () => {
    const body = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(html('', 'Crème'), 'utf16le'),
    ])
    expect(decodePage(body, 'text/html; charset=iso-8859-1')).toContain('Crème')
  })

  it('reads a meta-declared UTF-16 page as UTF-8, as the HTML spec does', () => {
    const body = Buffer.from(html('<meta charset="utf-16">', 'Crème'), 'utf8')
    expect(decodePage(body, 'text/html')).toContain('Crème')
  })

  it('reads only a charset attribute or Content-Type declaration, not charset text elsewhere', () => {
    const body = Buffer.from(
      html('<meta name="description" content="Set charset=windows-1252 in your editor">', 'Crème'),
      'utf8'
    )
    expect(decodePage(body, 'text/html')).toContain('Crème')
    const declared = Buffer.from(
      html(
        '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">',
        'Cr\u00e8me'
      ),
      'latin1'
    )
    expect(decodePage(declared, 'text/html')).toContain('Crème')
  })

  it('ignores a charset declared inside a comment', () => {
    const body = Buffer.from(
      html('<!-- <meta charset="windows-1252"> --><meta charset="utf-8">', 'Crème'),
      'utf8'
    )
    expect(decodePage(body, 'text/html')).toContain('Crème')
  })
})

describe('X-Robots-Tag', () => {
  it('honors an unqualified noindex after another crawler’s directive in a repeated header', () => {
    expect(robotsHeaderNoindex('otherbot: noindex, noindex')).toBe(true)
    expect(robotsHeaderNoindex('otherbot: noindex')).toBe(false)
  })
})
