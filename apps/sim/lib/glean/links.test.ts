import { describe, expect, it } from 'vitest'
import { linksToGlean } from '@/lib/glean/links'

describe('linksToGlean', () => {
  it.each([
    ['a page', 'See https://app.glean.com/library/1.'],
    ['a host alone', 'https://app.glean.com'],
    ['a query and no path', 'https://app.glean.com?q=1'],
    ['a port', 'https://acme-be.glean.com:443/x'],
    ['the end of a sentence', 'It is at https://glean.com. Ask Kim.'],
    ['a Markdown link', '[Plan](HTTPS://APP.GLEAN.COM)'],
  ])('finds %s', (_name, text) => {
    expect(linksToGlean(text)).toBe(true)
  })

  it.each([
    ['another company’s host that ends alike', 'https://not-glean.com/x'],
    ['a host that only begins alike', 'https://glean.com.evil.example/x'],
    ['a longer name', 'https://app.glean.community/x'],
    ['a path that names it', 'https://wiki.acme.example/app.glean.com/'],
    ['the name without a link', 'We moved off app.glean.com'],
  ])('passes over %s', (_name, text) => {
    expect(linksToGlean(text)).toBe(false)
  })
})
