import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { describe, expect, it } from 'vitest'
import { extractOpticsHtmlMacroText } from '@/connectors/confluence/app-macros'

const opticsMacro = (script: string) =>
  '<ac:structured-macro ac:name="caelor-optics-entry"><ac:parameter ac:name="macro">html</ac:parameter>' +
  `<ac:parameter ac:name="contentByMode"><![CDATA[<script>${script}</script>]]></ac:parameter></ac:structured-macro>`

describe('extractOpticsHtmlMacroText', () => {
  it.each([
    ['strings', '"\\'],
    ['template literals', '`\\'],
    ['regex literals', '=/['],
    ['block comments', '/* '],
  ])('reads a script of unclosed %s in linear time', (_name, unit) => {
    expectLinearGrowth((n) => {
      const storage = opticsMacro(unit.repeat(n))
      return () => extractOpticsHtmlMacroText(storage)
    }, 1000)
  })

  it('reads script data around comments, URLs and regex literals', () => {
    const script =
      'const re = /https?:\\/\\/[/"]/; // {name: "Old"}\n' +
      'const apps = [{name: "Zoom", url: "https://zoom.us"}, /* {name: "Gone"} */ {name: \'Box\'}]'
    expect(extractOpticsHtmlMacroText(opticsMacro(script))).toBe(
      'name: Zoom, url: https://zoom.us. name: Box.'
    )
  })

  it.each([
    ['a continued string holding /*', "const a = 'pick \\\nimage/*'; const d = {name: 'Zoom'}"],
    ['a nested template holding /*', "const a = `${x ? `image/*` : ''}`; const d = {name: 'Zoom'}"],
    ['a continued template', "const a = `one \\\ntwo`; // {name: 'Old'}\nconst d = {name: 'Zoom'}"],
  ])('reads the data after %s', (_name, script) => {
    expect(extractOpticsHtmlMacroText(opticsMacro(script))).toBe('name: Zoom.')
  })
})
