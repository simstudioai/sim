import { utf8ByteLength } from '@sim/utils/paste'
import { describe, expect, it } from 'vitest'
import { TEST_CATALOG } from './catalog.test-helpers'
import { type CompileResult, compileWorkflow } from './index'

const IMPORTS =
  "import { agent, api, credential, loop, ref, t, trigger, workflow } from '@sim/workflow-sdk'"

function source(top: string, body: string, imports = IMPORTS): string {
  return `// @sim-sdk 1\n${imports}\n${top}\nexport default workflow('Test', {}, () => {\n${body}\n})\n`
}

function compile(
  top: string,
  body: string,
  { imports = IMPORTS, limits }: { imports?: string; limits?: { maxTotalBytes: number } } = {}
): CompileResult {
  return compileWorkflow({
    entry: { path: 'workflow.ts', text: source(top, body, imports) },
    files: new Map(),
    catalog: TEST_CATALOG,
    sdkMajor: 1,
    ...(limits && { limits }),
  })
}

const START = "const start = trigger.start('Start')"

describe('literal consts', () => {
  it.each([
    [
      'a string read as a param at the top level',
      "const URL = 'https://x'",
      "const a = api('A', { url: URL })",
      "const a = api('A', { url: 'https://x' })",
    ],
    [
      'a backtick string spliced into a t template',
      'const HOST = `x.io`',
      "const a = api('A', { url: t`https://${HOST}/${start.input}` })",
      "const a = api('A', { url: t`https://x.io/${start.input}` })",
    ],
    [
      'an object and a number in a JSON param, by shorthand',
      "const headers = { Accept: 'json', 2: -2 }",
      "const a = api('A', { url: 'u', headers })",
      "const a = api('A', { url: 'u', headers: { Accept: 'json', 2: -2 } })",
    ],
    [
      'a number spliced into a t template',
      'const N = 5',
      "const a = api('A', { url: t`n=${N}` })",
      "const a = api('A', { url: t`n=5` })",
    ],
    [
      'a const named like an output, read beside that output',
      "const status = 'ok'",
      "const a = api('A', { url: 'u' })\nconst b = api('B', { url: t`${a.status} ${status}` })",
      "const a = api('A', { url: 'u' })\nconst b = api('B', { url: t`${a.status} ok` })",
    ],
  ])('stores %s as the literal written there would', (_, top, body, inlined) => {
    const withConst = compile(top, `${START}\n${body}`)
    const written = compile('', `${START}\n${inlined}`)
    expect(withConst.diagnostics.filter((d) => d.code.startsWith('E_'))).toEqual([])
    expect(withConst.workflow).toEqual(written.workflow)
  })

  it.each([
    ['a reference to no block', '<nope.x>'],
    ['a reference not written with the block key', '<A.status>'],
  ])('warns on %s spliced into a t template as on the text written there', (_, text) => {
    const top = `const REF = '${text}'`
    const body = (url: string) =>
      `${START}\nconst a = api('A', { url: 'u' })\nconst b = api('B', { url: ${url} })`
    const spliced = compile(top, body('t`pre ${REF}`')).diagnostics
    const written = compile('', body(`t\`pre ${text}\``)).diagnostics
    const direct = compile(top, body('REF')).diagnostics
    expect(written).toHaveLength(1)
    expect(spliced.map(({ code, message }) => ({ code, message }))).toEqual(
      written.map(({ code, message }) => ({ code, message }))
    )
    expect(spliced.map((d) => d.span)).toEqual(direct.map((d) => d.span))
  })

  it('stores a const declared in the workflow body', () => {
    const withConst = compile(
      '',
      `${START}\nconst URL = 'https://x'\nconst a = api('A', { url: URL })`
    )
    const written = compile('', `${START}\nconst a = api('A', { url: 'https://x' })`)
    expect(withConst.workflow).toEqual(written.workflow)
  })

  it.each([
    [
      'a t template reading an output, spliced into another const',
      "const SYS = 'Be brief.'\nconst prompt = t`${SYS} ${start.input}`\nconst a = api('A', { url: prompt })",
      "const a = api('A', { url: t`Be brief. ${start.input}` })",
    ],
    [
      'an object written as const',
      "const headers = { Accept: 'json' } as const\nconst a = api('A', { url: 'u', headers })",
      "const a = api('A', { url: 'u', headers: { Accept: 'json' } })",
    ],
  ])('stores %s in a body as written in place', (_, body, inlined) => {
    const withConst = compile('', `${START}\n${body}`)
    const written = compile('', `${START}\n${inlined}`)
    expect(withConst.diagnostics.filter((d) => d.code.startsWith('E_'))).toEqual([])
    expect(withConst.workflow).toEqual(written.workflow)
  })

  it.each([
    [
      'a loop param that shadows the block it reads',
      [
        'const MSG = t`${start.input}`',
        "const l = loop.forEach('L', { collection: [1, 2] }, (start) => {",
        "  const b = api('B', { url: MSG })",
        '  start.to(b)',
        '})',
      ],
    ],
    [
      'a block const in a loop that shadows the block it reads',
      [
        "const a = api('A', { url: 'u' })",
        'const P = t`${a.status}`',
        "const l = loop.for('L', { count: 2 }, (p) => {",
        "  const a = api('A2', { url: 'u' })",
        "  const c = api('C', { url: P })",
        '  p.to(a)',
        '  a.to(c)',
        '})',
      ],
    ],
    [
      'a loop param that shadows its tag',
      [
        'const MSG = t`hello`',
        "const l = loop.forEach('L', { collection: [1, 2] }, (t) => {",
        "  const b = api('B', { url: MSG })",
        '  t.to(b)',
        '})',
      ],
    ],
  ])('keeps refusing a template whose reads resolve elsewhere at a use: %s', (_, body) => {
    const result = compile('', [START, ...body].join('\n'))
    const name = body[body.findIndex((line) => line.includes('= t`'))].split(' ')[1]
    expect(result.workflow).toBeNull()
    expect(result.diagnostics.map((d) => d.message)).toContain(
      `${name} holds a value, not a block.`
    )
    expect(result.diagnostics.map((d) => d.code)).not.toContain('E_UNKNOWN_SUBFLOW_PROPERTY')
  })

  it('refuses a top-level template reading an output, which the top level cannot see', () => {
    const result = compile(
      'const prompt = t`${start.input}`',
      `${START}\nconst a = api('A', { url: prompt })`
    )
    expect(result.workflow).toBeNull()
  })

  it('ends on a const that reads itself', () => {
    const result = compile(
      '',
      [START, 'const p = t`${p}`', "const a = api('A', { url: p })"].join('\n')
    )
    expect(result.workflow).toBeNull()
  })

  it('stops with E_LIMIT_EXCEEDED when a const spliced into a template read many times grows the file past the limit', () => {
    const reads = Array.from(
      { length: 20 },
      (_, index) => `const a${index} = api('A${index}', { url: P })`
    )
    const result = compile(
      '',
      [
        START,
        `const c = '${'x'.repeat(1_000)}'`,
        `const P = t\`${'${c}'.repeat(10)}\``,
        ...reads,
      ].join('\n'),
      { limits: { maxTotalBytes: 100_000 } }
    )
    expect(result.workflow).toBeNull()
    expect(result.diagnostics.map((d) => d.code)).toContain('E_LIMIT_EXCEEDED')
  })

  it.each([
    ['ASCII', 'x', 10],
    ['multi-byte', 'é', 40],
  ])('refuses %s values whose copies grow the file past the limit', (_, char, room) => {
    const top = `const LONG = '${char.repeat(40)}'`
    const body = `${START}\nconst a = api('A', { url: LONG, body: LONG })`
    const result = compile(top, body, {
      limits: { maxTotalBytes: utf8ByteLength(source(top, body)) + room },
    })
    expect(result.diagnostics.map((d) => d.code)).toContain('E_LIMIT_EXCEEDED')
  })

  it('gives no room for a removed const whose comment stays in the file', () => {
    const top = `const UNREAD = {\n// ${'c'.repeat(500)}\nv: 1 }\nconst LONG = '${'x'.repeat(40)}'`
    const body = `${START}\nconst a = api('A', { url: LONG, body: LONG })`
    const result = compile(top, body, {
      limits: { maxTotalBytes: utf8ByteLength(source(top, body)) + 10 },
    })
    expect(result.diagnostics.map((d) => d.code)).toContain('E_LIMIT_EXCEEDED')
  })

  it('accepts a const read once in a file at the limit, since writing it in place adds nothing', () => {
    const top = `const LONG = '${'x'.repeat(1_000)}'`
    const body = `${START}\nconst a = api('A', { url: LONG })`
    const result = compile(top, body, {
      limits: { maxTotalBytes: utf8ByteLength(source(top, body)) },
    })
    expect(result.workflow).not.toBeNull()
  })

  it('stores a const with a type annotation as the literal written there', () => {
    const typed = compile(
      "const URL: string = 'https://x'",
      `${START}\nconst a = api('A', { url: URL })`
    )
    const written = compile('', `${START}\nconst a = api('A', { url: 'https://x' })`)
    expect(typed.workflow).not.toBeNull()
    expect(typed.workflow).toEqual(written.workflow)
  })

  it('stores a template const written with an aliased SDK tag', () => {
    const aliased = compile(
      'const HOST = text`x.io`',
      `${START}\nconst a = api('A', { url: HOST })`,
      {
        imports: "import { api, t as text, trigger, workflow } from '@sim/workflow-sdk'",
      }
    )
    const written = compile('', `${START}\nconst a = api('A', { url: t\`x.io\` })`)
    expect(aliased.workflow).toEqual(written.workflow)
  })

  it('warns that the comments a written-in const carried move on the next print', () => {
    const result = compile(
      '',
      [
        START,
        '// the auth header',
        "const H = { Authorization: 'x' } // sent on every call",
        'const P = {\n  // the version\n  v: 1 }',
        "const a = api('A', { url: 'u', headers: H, body: P })",
      ].join('\n')
    )
    expect(result.workflow).not.toBeNull()
    // The comment above H (line 6), the one after it (7) and the one inside P's value (9).
    expect(
      result.diagnostics.filter((d) => d.code === 'W_COMMENT_MOVED').map((d) => d.span?.line)
    ).toEqual([6, 7, 9])
  })

  it.each([
    [
      'a trailing comment on the statement above it',
      ["const a = api('A', { url: 'u' }) // note on a", "const X = 'x'"],
    ],
    ['a comment on its own line below it', ["const X = 'x'", '// about b']],
  ])('does not warn on %s, which stays put without the const', (_, lines) => {
    const result = compile('', [START, ...lines, "const b = api('B', { url: X })"].join('\n'))
    expect(result.workflow).not.toBeNull()
    expect(result.diagnostics.filter((d) => d.code === 'W_COMMENT_MOVED')).toEqual([])
  })

  it.each([
    ['a boolean', 'true'],
    ['null', 'null'],
    ['a negative number', '-5'],
    ['an array', '[1]'],
    ['an object', '{ v: 1 }'],
    ['an SDK template', 't`hi`'],
  ])("refuses a const holding %s at its read in a template's ${}", (_, value) => {
    const body = `${START}\nconst X = ${value}\nconst a = api('A', { url: t\`\${X}\` })`
    const result = compile('', body)
    expect(result.workflow).toBeNull()
    expect(result.diagnostics.map((d) => [d.code, d.span?.start])).toEqual([
      ['E_UNSUPPORTED_SYNTAX', source('', body).indexOf('${X}') + 2],
    ])
  })

  it("leaves a read in an untagged template's ${} to the untagged-template refusal", () => {
    const result = compile('', `${START}\nconst X = true\nconst a = api('A', { url: \`n=\${X}\` })`)
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      'An untagged template is not supported in a workflow file.',
    ])
  })

  it("refuses once a read in a template's ${} copied with the const that holds it", () => {
    const body = [
      START,
      'const X = true',
      'const P = t`${X}`',
      "const a = api('A', { url: P })",
      "const b = api('B', { url: P })",
    ].join('\n')
    const errors = compile('', body).diagnostics.filter((d) => d.code.startsWith('E_'))
    expect(errors.map((d) => [d.code, d.span?.start])).toEqual([
      ['E_UNSUPPORTED_SYNTAX', source('', body).indexOf('${X}') + 2],
    ])
  })

  it.each([
    ['a field', "const a = api('A', { url: H.url })", "const a = api('A', { url: 'https://x' })"],
    [
      'a field by a string key',
      "const a = api('A', { url: H['url'] })",
      "const a = api('A', { url: 'https://x' })",
    ],
    [
      'an element by a string index',
      "const a = api('A', { url: L['0'] })",
      "const a = api('A', { url: 'p' })",
    ],
    [
      'a nested field and an array element',
      "const a = api('A', { url: H.auth.header, body: L[1].v })",
      "const a = api('A', { url: 'Bearer', body: 2 })",
    ],
    [
      'an object field in a JSON param',
      "const a = api('A', { url: L[0], headers: H.auth })",
      "const a = api('A', { url: 'p', headers: { header: 'Bearer' } })",
    ],
    [
      "a field spliced into a t template's ${}",
      "const a = api('A', { url: t`${H.url}/${start.input}` })",
      "const a = api('A', { url: t`https://x/${start.input}` })",
    ],
    [
      'a field read by a template const in the body',
      "const P = t`${H.auth.header} ${start.input}`\nconst a = api('A', { url: P })",
      "const a = api('A', { url: t`Bearer ${start.input}` })",
    ],
  ])('stores a member read of %s as the value written there', (_, body, inlined) => {
    const top =
      "const H = { url: 'https://x', auth: { header: 'Bearer' } }\nconst L = ['p', { v: 2 }]"
    const withConst = compile(top, `${START}\n${body}`)
    const written = compile('', `${START}\n${inlined}`)
    expect(withConst.diagnostics.filter((d) => d.code.startsWith('E_'))).toEqual([])
    expect(withConst.workflow).toEqual(written.workflow)
  })

  it.each([
    [
      'a missing field',
      'H.zz',
      'H has no field zz.',
      'Read one of its fields (url, auth), or write the value here.',
    ],
    [
      'an array property',
      'L.length',
      'L has no element length.',
      'Read an element by its index, L[0] to L[1].',
    ],
    [
      'a prototype member',
      'H.constructor',
      'H has no field constructor.',
      'Read one of its fields (url, auth), or write the value here.',
    ],
    [
      'a negative index',
      'L[-1]',
      'L has no element -1.',
      'Read an element by its index, L[0] to L[1].',
    ],
    [
      'an index past the end',
      'L[2]',
      'L has no element 2.',
      'Read an element by its index, L[0] to L[1].',
    ],
    [
      'a field of a string',
      'H.url.length',
      'H.url holds a single value, which has no fields.',
      'Read H.url itself.',
    ],
    [
      'a key that is not a literal',
      'H[start.k]',
      'H[start.k] reads a key that is not a literal.',
      "Use a literal key: H.key, H['key'] or H[0].",
    ],
    [
      'a method call',
      'H.url.trim()',
      'H.url.trim() is a call, and nothing in a workflow file runs.',
      'Read a field of H, or write the value here.',
    ],
    [
      'an optional chain',
      'H?.url',
      'An optional chain is not supported.',
      "Use . or [] in place of ?.: a const's fields are known.",
    ],
  ])('refuses a member read of %s once, at the read', (_, read, message, hint) => {
    const top =
      "const H = { url: 'https://x', auth: { header: 'Bearer' } }\nconst L = ['p', { v: 2 }]"
    const body = `${START}\nconst a = api('A', { url: ${read} })`
    const result = compile(top, body)
    expect(result.workflow).toBeNull()
    expect(result.diagnostics.map((d) => [d.code, d.span?.start, d.message, d.hint])).toEqual([
      ['E_UNSUPPORTED_SYNTAX', source(top, body).indexOf(read), message, hint],
    ])
  })

  it.each([
    [
      'a checked option',
      "const a = api('A', { url: 'u', method: H.zz })",
      'H.zz',
      'H has no field zz.',
    ],
    [
      'a statement',
      "const a = api('A', { url: 'u' })\nL.forEach(1)",
      'L.forEach(1)',
      'L.forEach(1) is a call, and nothing in a workflow file runs.',
    ],
  ])('reports nothing past the refusal of a member read in %s', (_, body, read, message) => {
    const top = "const H = { m: 'GET' }\nconst L = ['p']"
    const text = source(top, `${START}\n${body}`)
    const result = compile(top, `${START}\n${body}`)
    expect(result.diagnostics.map((d) => [d.code, d.span?.start, d.message])).toEqual([
      ['E_UNSUPPORTED_SYNTAX', text.indexOf(read), message],
    ])
  })

  it.each([
    [
      'a body template const',
      "const H = { 'a.b': 'x' }",
      "const P = t`${H['a.b']} ${start.input}`\nconst a = api('A', { url: P })",
      "const a = api('A', { url: t`x ${start.input}` })",
    ],
    [
      'a top-level template const',
      "const H = { 'a.b': 'x' }\nconst P = t`${H['a.b']}!`",
      "const a = api('A', { url: P })",
      "const a = api('A', { url: t`x!` })",
    ],
  ])("writes a const's field read in %s's ${} there", (_, top, body, inlined) => {
    const withConst = compile(top, `${START}\n${body}`)
    const written = compile('', `${START}\n${inlined}`)
    expect(withConst.diagnostics.filter((d) => d.code.startsWith('E_'))).toEqual([])
    expect(withConst.workflow).toEqual(written.workflow)
  })

  it("never reads an object literal's __proto__ as a field", () => {
    const top = "const H = { __proto__: 1, a: 'x' }"
    const body = `${START}\nconst a = api('A', { url: H.__proto__ })`
    const result = compile(top, body)
    expect(result.diagnostics.map((d) => [d.code, d.message])).toEqual([
      ['E_UNSUPPORTED_SYNTAX', 'H has no field __proto__.'],
    ])
  })

  it('reads the last of duplicate keys, as JS does', () => {
    const withConst = compile(
      "const H = { url: 'a', url: 'b' }",
      `${START}\nconst a = api('A', { url: H.url })`
    )
    const written = compile('', `${START}\nconst a = api('A', { url: 'b' })`)
    expect(withConst.workflow).toEqual(written.workflow)
  })

  it("refuses a field a template's ${} cannot splice, naming the member read", () => {
    const top = "const H = { auth: { header: 'Bearer' } }"
    const body = `${START}\nconst a = api('A', { url: t\`\${H.auth}\` })`
    const result = compile(top, body)
    expect(result.diagnostics.map((d) => [d.code, d.span?.start, d.message])).toEqual([
      [
        'E_UNSUPPORTED_SYNTAX',
        source(top, body).indexOf('H.auth'),
        "H.auth holds a value a template's ${} cannot take: only a string or an unsigned number is spliced as text.",
      ],
    ])
  })

  it('counts a member read by the bytes of the field it writes', () => {
    const top = `const H = { short: 's', long: '${'x'.repeat(200)}' }`
    const reads = (field: string) =>
      [
        START,
        ...Array.from({ length: 5 }, (_, i) => `const a${i} = api('A${i}', { url: H.${field} })`),
      ].join('\n')
    const limits = (body: string) => ({ maxTotalBytes: utf8ByteLength(source(top, body)) + 100 })
    const short = compile(top, reads('short'), { limits: limits(reads('short')) })
    const long = compile(top, reads('long'), { limits: limits(reads('long')) })
    expect(short.workflow).not.toBeNull()
    expect(long.diagnostics.map((d) => d.code)).toContain('E_LIMIT_EXCEEDED')
  })

  it.each([
    [
      'a name a loop param binds too',
      "const URL = 'https://x'",
      [
        "const a = api('A', { url: URL })",
        "const l = loop.for('L', { count: 2 }, (URL) => {",
        "  const b = api('B', { url: 'u' })",
        '  URL.to(b)',
        '})',
      ],
      3,
      'URL is bound 2 times (lines 3, 7); rename one so its value is written at each read.',
    ],
    [
      'a name its template reads that a loop param binds too',
      '',
      [
        'const MSG = t`${start.input}`',
        "const a = api('A', { url: MSG })",
        "const l = loop.forEach('L', { collection: [1, 2] }, (start) => {",
        "  const b = api('B', { url: 'u' })",
        '  start.to(b)',
        '})',
      ],
      6,
      "start, which MSG's template reads, is bound 2 times (lines 5, 8); rename one so MSG is written at each read.",
    ],
    [
      'a name its template reads that nothing binds',
      '',
      ['const MSG = t`${strat.input}`', "const a = api('A', { url: MSG })"],
      6,
      "strat, which MSG's template reads, is bound nowhere in the file; read a block or variable that exists.",
    ],
    [
      'a top-level template reading an output',
      'const MSG = t`${start.input}`',
      ["const a = api('A', { url: MSG })"],
      3,
      "MSG's template reads names in its ${}, which only a const in the workflow body may; declare MSG inside the body.",
    ],
  ])('says why a const of literals is not written in place: %s', (_, top, body, line, hint) => {
    const result = compile(top, [START, ...body].join('\n'))
    const declaration = result.diagnostics.find((d) => d.code === 'E_UNSUPPORTED_SYNTAX')
    expect([declaration?.span?.line, declaration?.hint]).toEqual([line, hint])
    expect(result.diagnostics.find((d) => d.code === 'E_UNKNOWN_IDENTIFIER')?.hint).toBe(hint)
  })

  it('still refuses a const whose name is bound twice', () => {
    const result = compile("const a = 'https://x'", `${START}\nconst a = api('A', { url: a })`)
    expect(result.workflow).toBeNull()
  })

  it.each([
    ['a computed value', "const URL = 'https://' + 'x'"],
    ['an SDK value call', "const URL = ref('start.url')"],
    ['a resource', "const URL = credential('k')"],
  ])('still refuses a const holding %s', (_, top) => {
    const result = compile(top, `${START}\nconst a = api('A', { url: URL })`)
    expect(result.workflow).toBeNull()
  })
})
