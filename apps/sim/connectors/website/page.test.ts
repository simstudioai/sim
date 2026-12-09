import { describe, expect, it } from 'vitest'
import { decodePage, extractPageText, robotsDirectives } from '@/connectors/website/page'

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
    expect(robotsDirectives('otherbot: noindex, noindex').noindex).toBe(true)
    expect(robotsDirectives('otherbot: noindex').noindex).toBe(false)
  })

  it('reads nofollow and none as forbidding links, for this crawler only', () => {
    expect(robotsDirectives('simbot: nofollow')).toEqual({ noindex: false, nofollow: true })
    expect(robotsDirectives('none')).toEqual({ noindex: true, nofollow: true })
    expect(robotsDirectives('otherbot: none').nofollow).toBe(false)
    expect(robotsDirectives('simbot: noindex nofollow')).toEqual({ noindex: true, nofollow: true })
    expect(robotsDirectives('simbot: max-image-preview: none')).toEqual({
      noindex: false,
      nofollow: false,
    })
  })
})

describe('robots meta tag', () => {
  const links = (content: string) =>
    extractPageText(html(`<meta name="robots" content="${content}">`, '<a href="/next">Next</a>'))
  it('never reads a valued directive’s value as a directive', () => {
    expect(links('max-image-preview:none')).toMatchObject({ noindex: false, links: ['/next'] })
  })

  it('skips only links whose rel holds the nofollow token', () => {
    const page = extractPageText(
      html(
        '',
        '<a rel="external-nofollow" href="/kept">Kept</a><a rel="external nofollow" href="/dropped">Dropped</a>'
      )
    )
    expect(page.links).toEqual(['/kept'])
  })

  it('reads directives separated by spaces as well as commas', () => {
    expect(links('noindex nofollow')).toMatchObject({ noindex: true, links: [] })
  })
})
