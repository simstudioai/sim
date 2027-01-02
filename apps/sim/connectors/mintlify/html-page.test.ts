import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { describe, expect, it } from 'vitest'
import { htmlPageToPlainText } from '@/connectors/mintlify/html-page'

describe('htmlPageToPlainText', () => {
  it.each([
    ['unclosed comments', '<!--', ''],
    ['unclosed scripts', '<script>', ''],
    ['script tags cut short before one closing tag', '<script ', '</script>'],
    ['unclosed main regions', '<main>', ''],
  ])('reads %s in linear time', (_name, unit, end) => {
    expectLinearGrowth((n) => {
      const html = unit.repeat(n) + end
      return () => htmlPageToPlainText(html)
    }, 1000)
  })

  it('indexes the main region without scripts, comments or page chrome', () => {
    const html =
      '<head><title>T</title></head><nav>Nav</nav><!-- <main>no</main> -->' +
      '<MAIN class="x">One<script>var a = "</main>"</script> <article>two</article></MAIN><footer>F</footer>'
    expect(htmlPageToPlainText(html)).toBe('One two')
  })

  it('keeps the text between a stylesheet that mentions a script and a real one', () => {
    const html =
      '<style>a::after { content: "<script>" }</style>Intro <script>x("<style>")</script>Details<style>b {}</style>'
    expect(htmlPageToPlainText(html)).toBe('Intro Details')
  })

  it('reads elements whose attributes hold angle brackets', () => {
    const html =
      '<main title="a<b"><script data-x="{<p}">code</script>Body</main><footer>F</footer>'
    expect(htmlPageToPlainText(html)).toBe('Body')
  })
})
