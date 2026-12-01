/**
 * Code in a `js`/`py`/`sh`/`json`/`md` template is stored exactly as written between the
 * backticks, and printed so that compiling it gives back the same code.
 */
import { describe, expect, it } from 'vitest'
import { compileWorkflow } from '../compile'
import { TEST_CATALOG } from '../compile/catalog.test-helpers'
import type { CanonicalWorkflow } from '../model'
import { mulberry32 } from '../random.test-helpers'
import { SDK_MAJOR } from '../sdk'
import { printWorkflow } from './printer'

const HEADER = "// @sim-sdk 2\nimport { fn, js, workflow } from '@sim/workflow-sdk'\n\n"

function compile(text: string) {
  return compileWorkflow({
    entry: { path: 'workflow.ts', text },
    files: new Map(),
    catalog: TEST_CATALOG,
    sdkMajor: 2,
  })
}

function compiled(body: string): CanonicalWorkflow {
  const result = compile(`${HEADER}export default workflow('Test', {}, () => {\n${body}\n})\n`)
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  if (!result.workflow) throw new Error('expected a workflow')
  return result.workflow
}

function codeOf(workflow: CanonicalWorkflow | undefined): unknown {
  return workflow?.blocks.f?.params.code
}

/** Prints `workflow` with function code inline (a `js` template) and compiles the print. */
function reprinted(workflow: CanonicalWorkflow): { text: string; again: CanonicalWorkflow } {
  const output = printWorkflow({
    workflow,
    catalog: TEST_CATALOG,
    options: { functionCode: 'inline' },
  })
  const text = output.files[0]?.text ?? ''
  expect(text).not.toContain('\r')
  const result = compile(text)
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  if (!result.workflow) throw new Error(`the print did not compile:\n${text}`)
  return { text, again: result.workflow }
}

/** A Function block holding `code` exactly, written as a quoted string. */
function storing(code: string): CanonicalWorkflow {
  return compiled(`  const f = fn('F', { code: ${JSON.stringify(code)} })`)
}

describe('a js template', () => {
  it('stores the backslashes written between its backticks', () => {
    const workflow = compiled(
      "  const f = fn('F', { code: js`return /^\\d+\\s\\w+$/.test('12 ab') && '\\\\'.length === 1` })"
    )
    const code = codeOf(workflow)
    expect(code).toEqual({
      kind: 'value',
      value: "return /^\\d+\\s\\w+$/.test('12 ab') && '\\\\'.length === 1",
    })
    const value = (code as { value: string }).value
    expect(new Function(value)()).toBe(true)
  })

  it('reads an escaped backtick and ${ as the characters, and keeps an invalid escape', () => {
    const workflow = compiled(
      "  const f = fn('F', { code: js`const s = \\`a \\${b}\\`; const u = '\\u{zz}' \\x` })"
    )
    expect(codeOf(workflow)).toEqual({
      kind: 'value',
      value: "const s = `a ${b}`; const u = '\\u{zz}' \\x",
    })
  })

  it('still refuses a NUL escape in a cooked tag imported under a verbatim name', () => {
    const result = compile(
      "// @sim-sdk 2\nimport { fn, t as js, workflow } from '@sim/workflow-sdk'\n\nexport default workflow('Test', {}, () => {\n  const f = fn('F', { code: js`return '\\u0000'` })\n})\n"
    )
    expect(result.diagnostics.map((d) => d.code)).toContain('E_INVALID_CHARACTER')
  })

  it('keeps a NUL escape as text rather than refusing an unstorable character', () => {
    const workflow = compiled("  const f = fn('F', { code: js`return '\\u0000'` })")
    expect(codeOf(workflow)).toEqual({ kind: 'value', value: "return '\\u0000'" })
  })
})

describe('a file printed before js templates kept their backslashes', () => {
  it('is refused, not read with every backslash doubled', () => {
    const printedBefore =
      "// @sim-sdk 1\nimport { fn, js, workflow } from '@sim/workflow-sdk'\n\nexport default workflow('Test', {}, () => {\n  const f = fn('F', { code: js`return s.split('\\\\n')` })\n})\n"
    const result = compileWorkflow({
      entry: { path: 'workflow.ts', text: printedBefore },
      files: new Map(),
      catalog: TEST_CATALOG,
      sdkMajor: SDK_MAJOR,
    })
    const errors = result.diagnostics.filter((d) => d.severity === 'error')
    expect(errors.map((d) => d.code)).toEqual(['E_SDK_MAJOR'])
    expect(errors[0]?.hint).toContain('sim workflows source get')
    expect(errors[0]?.hint).not.toContain('Write // @sim-sdk')
  })
})

const EDGE_CODES: ReadonlyArray<[string, string]> = [
  ['regex classes', String.raw`return /^\d+\s\w*$/.test("1 a")`],
  ['escaped backslash in a string', String.raw`return 'a\\b'.split('\\')`],
  ['escapes inside strings', String.raw`return "line\nnext\t\u0041"`],
  ['a nested template', 'const s = `x ${y} \\` z`'],
  ['an escaped ${', 'const s = `\\${not}`'],
  ['a literal $ and {', 'cost: $5 { x } $'],
]

/** Characters that mix the template's own syntax with backslashes. */
const ALPHABET = ['\\', '`', '$', '{', '}', 'a', 's', 'n', '\n', '\r', '\t', "'", '\u200b', '😀']

describe('printing verbatim code', () => {
  it.each(EDGE_CODES)('compiles back %s byte for byte', (_name, code) => {
    const workflow = storing(code)
    const { text, again } = reprinted(workflow)
    expect(text).toContain('js`')
    expect(codeOf(again)).toEqual(codeOf(workflow))
  })

  it('prints a regex as written, not doubled', () => {
    const { text } = reprinted(storing(String.raw`return /\s+/.test(x)`))
    expect(text).toContain(String.raw`js${'`'}return /\s+/.test(x)${'`'}`)
  })

  it('compiles back every generated string over the template syntax alphabet', () => {
    const random = mulberry32(7)
    for (let round = 0; round < 300; round += 1) {
      const length = 1 + Math.floor(random() * 12)
      let code = ''
      for (let index = 0; index < length; index += 1) {
        code += ALPHABET[Math.floor(random() * ALPHABET.length)]
      }
      const workflow = storing(code)
      expect({ code, again: codeOf(reprinted(workflow).again) }).toEqual({
        code,
        again: codeOf(workflow),
      })
    }
  })
})
