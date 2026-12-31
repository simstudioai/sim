/**
 * Printer contract: its output compiles with zero errors and keeps every reference a reference,
 * so a rename follows it.
 */
import { describe, expect, it } from 'vitest'
import { compileWorkflow } from '../compile'
import { TEST_CATALOG } from '../compile/catalog.test-helpers'
import type { CanonicalWorkflow } from '../model'
import { printWorkflow } from './printer'

const IMPORTS = "import { agent, api, customTool, fn, js, workflow } from '@sim/workflow-sdk'"

function compile(text: string) {
  return compileWorkflow({
    entry: { path: 'workflow.ts', text },
    files: new Map(),
    catalog: TEST_CATALOG,
    sdkMajor: 1,
  })
}

function compiled(body: string): CanonicalWorkflow {
  const text = `// @sim-sdk 1\n${IMPORTS}\n\nexport default workflow('Test', {}, () => {\n${body}\n})\n`
  const result = compile(text)
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  if (!result.workflow) throw new Error('expected a workflow')
  return result.workflow
}

/** Prints inline; no emitted file holds a raw carriage return, which checkouts rewrite. */
function printed(workflow: CanonicalWorkflow) {
  const output = printWorkflow({
    workflow,
    catalog: TEST_CATALOG,
    options: { functionCode: 'inline' },
  })
  for (const file of output.files) expect(file.text).not.toContain('\r')
  return output
}

describe('printWorkflow round trip', () => {
  it('keeps a variable token named like an Object.prototype member as text', () => {
    const output = printed(compiled("  const a = api('A', { url: 'x<variable.constructor>' })"))
    const [entry] = output.files
    expect(entry?.text).not.toContain('vars.constructor')
    const again = compile(entry?.text ?? '')
    expect(again.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  })

  it('prints a quoted reference to a text field a Function returns as a template, not the bare reference', () => {
    const body = [
      `  const score = fn('Score', { code: ${JSON.stringify("return { tier: 'gold' }")} })`,
      "  const next = api('Next', { url: 'https://x', body: { tier: score.result.tier } })",
    ].join('\n')
    const workflow = compiled(body)
    expect(workflow.blocks.next?.params.body).toEqual({
      kind: 'value',
      value: '{\n  "tier": "<score.result.tier>"\n}',
    })
    const entry = printed(workflow).files[0]?.text ?? ''
    expect(entry).toContain('body: { tier: t`${score.result.tier}` }')
    expect(compile(entry).workflow?.blocks.next?.params.body).toEqual(
      workflow.blocks.next?.params.body
    )
  })

  it('prints a literal credential id as raw() and compiles it back into the advanced member', () => {
    const text =
      "// @sim-sdk 1\nimport { mail, raw, workflow } from '@sim/workflow-sdk'\n\n" +
      "export default workflow('Test', {}, () => {\n  const m = mail.send('M', { credential: raw('cred-123'), to: 'a@b.co' })\n})\n"
    const first = compile(text)
    expect(first.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    const workflow = first.workflow
    if (!workflow) throw new Error('expected a workflow')
    expect(workflow.blocks.m?.params.manualCredential).toEqual({ kind: 'value', value: 'cred-123' })
    const entry = printed(workflow).files[0]?.text ?? ''
    expect(entry).toContain("credential: raw('cred-123')")
    expect(compile(entry).workflow?.blocks.m?.params).toEqual(workflow.blocks.m?.params)
  })

  it('escapes carriage returns in text values and compiles them back unchanged', () => {
    const workflow = compiled("  const a = api('A', { url: 'x\\r\\ny\\rz' })")
    expect(JSON.stringify(workflow.blocks.a?.params.url)).toContain('\\r')
    const output = printed(workflow)
    const again = compile(output.files[0]?.text ?? '')
    expect(again.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(again.workflow?.blocks.a?.params.url).toEqual(workflow.blocks.a?.params.url)
  })

  it('declares a block referenced only from a custom tool policy before its referrer', () => {
    const output = printed(
      compiled(
        [
          "  const a = agent('A', { model: 'm', tools: [customTool('lookup', { usageControlExpression: js`${zed.content} === 1` })] })",
          "  const zed = agent('Zed', { model: 'm' })",
        ].join('\n')
      )
    )
    expect(output.diagnostics.map((d) => d.code)).not.toContain('W_FORWARD_REF_LITERALIZED')
    expect(output.files[0]?.text).toContain('${zed.content}')
  })
})

describe('a Function whose code holds a detected credential', () => {
  it('prints the code as stored() with a finding naming the secret reference that makes it editable', () => {
    const key = ['sk', 'proj', 'a1b2c3d4e5f6a7b8c9d0e1f2'].join('-')
    const code = `const res = await fetch('https://api.x.co', { headers: { Authorization: 'Bearer ${key}' } })\nreturn res.json()`
    const output = printed(
      compiled(`  const scrape = fn('Scrape', { code: ${JSON.stringify(code)} })`)
    )
    expect(output.files[0]?.text).toContain('code: stored()')
    expect(JSON.stringify(output)).not.toContain(key)
    const finding = output.diagnostics.find((d) => d.code === 'W_LITERAL_SECRET')
    expect(finding).toMatchObject({ blockKey: 'scrape', param: 'code' })
    expect(finding?.message).toContain('whole code')
    expect(finding?.hint).toContain('{{NAME}}')
    expect(finding?.hint).toContain('$env.NAME')
  })
})

describe('a credential pair holding a literal token', () => {
  const token = ['xoxb', '1234567890', 'abcdefghijklmnop'].join('-')

  function finding(
    diagnostics: ReadonlyArray<{ code: string; param?: string; message: string; hint?: string }>
  ) {
    const found = diagnostics.find((d) => d.code === 'W_LITERAL_SECRET')
    return found && { param: found.param, message: found.message, hint: found.hint }
  }

  /** Compiles `line`, prints the result, and checks both name credential() and hide the token. */
  function roundTrip(line: string) {
    const written = compile(
      "// @sim-sdk 1\nimport { agent, mail, workflow } from '@sim/workflow-sdk'\n\n" +
        `export default workflow('Test', {}, () => {\n  ${line}\n})\n`
    )
    const workflow = written.workflow
    if (!workflow) throw new Error('expected a workflow')
    const compiledFinding = finding(written.diagnostics)
    expect(compiledFinding?.param).toBe('credential')
    expect(compiledFinding?.hint).toContain("credential: credential('<key>')")
    const output = printed(workflow)
    expect(JSON.stringify(output)).not.toContain(token)
    expect(output.files[0]?.text).toContain('credential: stored()')
    expect(finding(output.diagnostics)).toEqual(compiledFinding)
    return { workflow, entry: output.files[0]?.text ?? '', compiledFinding }
  }

  it('gives a block param the same finding in print, compile and a compile of stored()', () => {
    const { workflow, entry, compiledFinding } = roundTrip(
      `const m = mail.send('M', { credential: '${token}', to: 'a@b.co' })`
    )
    const again = compileWorkflow({
      entry: { path: 'workflow.ts', text: entry },
      files: new Map(),
      catalog: TEST_CATALOG,
      sdkMajor: 1,
      stored: workflow,
    })
    expect(finding(again.diagnostics)).toEqual(compiledFinding)
  })

  it('gives an agent tool param, keyed by its canonical id, the same finding in print and compile', () => {
    roundTrip(
      `agent('A', { model: 'm', tools: [mail.tool.send({ credential: '${token}', to: 'a@b.co' })] })`
    )
  })
})

describe('a container param holding a detected credential', () => {
  /** The auth scheme's name is case-insensitive, so either spelling is a credential. */
  it.each([
    ['Bearer', 'abcdef0123456789abcdef'],
    ['bearer', 'abcdef0123456789abcdef'],
    /** An armored PGP key's header is enough to mark it. */
    ['-----BEGIN PGP PRIVATE KEY BLOCK-----', 'lQOYBF0x'],
  ])(
    'prints as stored() under meta.extra and compiles back to the stored value (%s)',
    (scheme, rest) => {
      const token = [scheme, rest].join(' ')
      const text =
        "// @sim-sdk 1\nimport { api, loop, workflow } from '@sim/workflow-sdk'\n\n" +
        `export default workflow('Test', {}, () => {\n  const l = loop.for('L', { count: 2 }, (p) => {\n    const a = api('A', { url: 'x' })\n    p.to(a)\n  }, { extra: { legacyAuth: '${token}' } })\n})\n`
      const first = compile(text)
      const workflow = first.workflow
      if (!workflow) throw new Error('expected a workflow')
      expect(workflow.blocks.l?.params.legacyAuth).toEqual({ kind: 'value', value: token })
      const entry = printed(workflow).files[0]?.text ?? ''
      expect(entry).toContain('legacyAuth: stored()')
      expect(entry).not.toContain(token)
      const again = compileWorkflow({
        entry: { path: 'workflow.ts', text: entry },
        files: new Map(),
        catalog: TEST_CATALOG,
        sdkMajor: 1,
        stored: workflow,
      })
      expect(again.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
      expect(again.workflow?.blocks.l?.params).toEqual(workflow.blocks.l?.params)
    }
  )
  it('names a block like a builder namespace only when the file builds with that namespace', () => {
    const alone = printed(compiled("  const mail = api('Mail', { url: 'x' })")).files[0]?.text ?? ''
    expect(alone).toContain("const mail = api('Mail'")
    expect(compile(alone).diagnostics.filter((d) => d.severity === 'error')).toEqual([])

    const text =
      "// @sim-sdk 1\nimport { api, mail, workflow } from '@sim/workflow-sdk'\n\n" +
      "export default workflow('Test', {}, () => {\n  const mail2 = api('Mail', { url: 'x' })\n  const m = mail.send('M', { to: 'a@b.co' })\n})\n"
    const both = compile(text).workflow
    if (!both) throw new Error('expected a workflow')
    const entry = printed(both).files[0]?.text ?? ''
    expect(entry).toContain("const mail2 = api('Mail'")
    expect(compile(entry).diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  })
})
