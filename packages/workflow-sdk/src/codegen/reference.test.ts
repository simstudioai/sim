import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type BlockCatalog,
  type CatalogSubBlock,
  catalogBlock,
  catalogBuilder,
  compileWorkflow,
} from '@sim/workflow-code'
import { catalogBuilderPaths } from '@sim/workflow-code/catalog/view'
import { describe, expect, it } from 'vitest'
import { CORE_DTS } from './core-text.generated'
import { builderSnippet, describeBuilder, lookupBuilder } from './reference'

/** A real catalog projected from registry blocks, shared with the SDK's own type checks. */
const CATALOG = JSON.parse(
  readFileSync(join(__dirname, '../../test/fixtures/catalog.json'), 'utf8')
) as BlockCatalog

describe('builder reference', () => {
  it("names only update builders that exist in table.upsertRow's doc", () => {
    const upsert = describeBuilder(CATALOG, 'table.upsertRow')
    expect(upsert?.doc).toMatch(/`table\.\w+`/)
    for (const [, name] of upsert?.doc?.matchAll(/`(table\.\w+)`/g) ?? []) {
      expect(describeBuilder(CATALOG, name), name).not.toBeNull()
    }
  })

  it('gives each special builder the call core.d.ts declares, with its own params and return type', () => {
    expect(describeBuilder(CATALOG, 'condition')?.signature).toBe(
      "condition<const B extends Record<string, BranchExpression>>(name: string, branches: B & ConditionBranches<B>, meta?: BlockMeta): Block<SpecialOutput<'condition'>> & Branches<ConditionKeys<B>>"
    )
    expect(describeBuilder(CATALOG, 'note')?.signature).toBe(
      "note(name: string, params: SpecialParams<'note'>, meta?: BlockMeta): Annotation"
    )
    expect(describeBuilder(CATALOG, 'response')?.signature.split('\n')).toEqual([
      "response(name: string, params: ResponseBody, meta?: BlockMeta): Block<SpecialOutput<'response'>>",
      "response(name: string, params: SpecialParams<'response'>, meta?: BlockMeta): Block<SpecialOutput<'response'>>",
    ])
  })

  it('carries what core.d.ts says of a builder it declares, and nothing for a generated one', () => {
    expect(describeBuilder(CATALOG, 'runWorkflow')?.doc).toContain('`result.data.field`')
    expect(describeBuilder(CATALOG, 'response')?.doc).toContain("`dataMode: 'json'` with `data`")
    expect(describeBuilder(CATALOG, 'agent')).not.toHaveProperty('doc')
  })

  it("takes a special builder's example call from the @example line of its core.d.ts doc", () => {
    const condition = describeBuilder(CATALOG, 'condition')
    const example = /^ \* @example (condition\(.+)$/m.exec(CORE_DTS)?.[1]
    expect(example).toBeDefined()
    expect(condition?.example).toBe(example)
    expect(condition?.doc).not.toContain('@example')
    if (!condition || !example) throw new Error('no condition example')
    expect(builderSnippet(condition)).toContain(`\`\` const x = ${example} \`\``)
    expect(describeBuilder(CATALOG, 'agent')).not.toHaveProperty('example')
    const loop = lookupBuilder(CATALOG, 'loop')
    expect(loop.kind === 'core' && loop.declaration).toMatch(
      /@example const each = loop\.forEach\(/
    )
  })

  it('fills a text, number or boolean param of a snippet with an example value, not its type', () => {
    const snippets = catalogBuilderPaths(CATALOG).flatMap((key) => {
      const reference = describeBuilder(CATALOG, key)
      return reference ? [builderSnippet(reference)] : []
    })
    expect(snippets.join('\n')).toContain("'…'")
    for (const snippet of snippets) {
      expect(snippet).not.toContain('<Value<')
    }
  })
})

describe('lookupBuilder for a name the SDK spells differently', () => {
  const hint = (query: string) => {
    const found = lookupBuilder(CATALOG, query)
    return found.kind === 'missing' ? found.hint : found.kind
  }

  it('names the builder written for a block type in another spelling', () => {
    for (const query of ['humanInTheLoop', 'human_in_the_loop', 'Human-In-The-Loop']) {
      expect(hint(query), query).toBe('Did you mean human?')
    }
    expect(lookupBuilder(CATALOG, 'human_in_the_loop_v2').kind).toBe('builder')
  })

  it('names a builder path written in another case or with other separators', () => {
    expect(hint('table_upsert_row')).toBe('Did you mean table.upsertRow?')
    expect(hint('Table.UpsertRow')).toBe('Did you mean table.upsertRow?')
  })

  it('still reports nothing for a name that is neither', () => {
    expect(hint('humanOutOfTheLoop')).not.toBe('Did you mean human?')
  })

  it('looks a wrong path under a builder namespace up as a builder, not the core export of that name', () => {
    for (const query of ['trigger.gmail_poller', 'trigger.gmailPoler', 'trigger.nope']) {
      expect(lookupBuilder(CATALOG, query).kind, query).toBe('missing')
    }
    expect(hint('trigger.gmail_poller')).toBe('Did you mean trigger.gmail.poller?')
    expect(lookupBuilder(CATALOG, 'loop.forEach').kind).toBe('core')
    expect(lookupBuilder(CATALOG, 'env.CRM_KEY').kind).toBe('core')
  })
})

/** The sibling fields a declaration's visibility and requirement read. */
function fieldsRead(sub: CatalogSubBlock): string[] {
  return [sub.condition, sub.required].flatMap((clause) =>
    clause && typeof clause === 'object' && 'field' in clause
      ? [clause.field, ...(clause.and ? [clause.and.field] : [])]
      : []
  )
}

/**
 * Compiles `<builder>('X', {})` for every builder and compares its `W_REQUIRED_MISSING` params with
 * the builder's params facts: `optional` lists each refused param the facts show optional, and
 * `accepted` each param the facts show required that the compiler let the call omit. A field whose
 * requirement reads another field the call may set (`provider`, `authType`) is not counted as
 * refused: the type cannot know that value.
 */
function requiredMismatches(catalog: BlockCatalog): {
  refused: number
  typedRequired: number
  optional: string[]
  accepted: string[]
} {
  const optional: string[] = []
  const accepted: string[] = []
  let refused = 0
  let typedRequired = 0
  for (const key of catalogBuilderPaths(catalog)) {
    const reference = describeBuilder(catalog, key)
    const builder = catalogBuilder(catalog, key)
    const block = reference && catalogBlock(catalog, reference.blockType)
    if (!reference || !builder || !block || reference.coreParams.length > 0) continue
    const pinned = new Set(['operation', ...Object.keys(builder.fixed ?? {})])
    const root = key.split('.')[0]
    const result = compileWorkflow({
      entry: {
        path: 'workflows/w.ts',
        text: `// @sim-sdk 1\nimport { ${root}, workflow } from '@sim/workflow-sdk'\n\nexport default workflow('W', {}, () => {\n  const x = ${key}('X', {})\n})\n`,
      },
      files: new Map(),
      catalog,
      sdkMajor: catalog.sdkMajor,
    })
    const missing = new Set<string>()
    for (const { code, param } of result.diagnostics) {
      if (code !== 'W_REQUIRED_MISSING' || !param) continue
      missing.add(param)
      const declarations = block.subBlocks.filter(
        (sub) => sub.id === param || sub.canonicalParamId === param
      )
      if (declarations.some((sub) => fieldsRead(sub).some((field) => !pinned.has(field)))) {
        continue
      }
      refused += 1
      const { common, gate } = reference.params
      const omittedVariant = gate?.variants.find(
        (variant) => gate.default !== undefined && variant.values.includes(gate.default)
      )
      const fact = [...common, ...(omittedVariant?.params ?? [])].find((f) => f.key === param)
      if (gate?.key === param ? gate.default !== undefined : fact?.required !== true) {
        optional.push(`${key}.${param}`)
      }
    }
    const { common, gate } = reference.params
    const required = [
      ...common.filter((fact) => fact.required).map((fact) => fact.key),
      ...(gate && gate.default === undefined ? [gate.key] : []),
    ]
    typedRequired += required.length
    for (const param of required) if (!missing.has(param)) accepted.push(`${key}.${param}`)
  }
  return { refused, typedRequired, optional, accepted }
}

/** The fixture catalog with Slack's required `listShareTarget` gate stripped of its default. */
function withBareRequiredGate(): BlockCatalog {
  const catalog = structuredClone(CATALOG)
  const subBlocks = catalog.blocks.slack_v2?.subBlocks ?? []
  const index = subBlocks.findIndex((sub) => 'id' in sub && sub.id === 'listShareTarget')
  const gate = subBlocks[index]
  if (!gate || !('id' in gate) || gate.required !== true || !gate.valueDefault) {
    throw new Error('fixture slack_v2 has no required, defaulted listShareTarget')
  }
  const { valueDefault: _dropped, ...bare } = gate
  subBlocks[index] = bare
  return catalog
}

describe('required params', () => {
  /**
   * `check` refuses a call that omits a field the builder alone decides is required, so its params
   * type and `sim workflows source params` must not show it optional: a dropdown or gate with no
   * default holds nothing until source writes it.
   */
  it.each([
    ['the fixture catalog', () => CATALOG],
    ['a required gate with no default', withBareRequiredGate],
  ])('marks required every param the compiler refuses to omit, over %s', (_label, catalog) => {
    const { refused, optional } = requiredMismatches(catalog())
    expect(refused).toBeGreaterThan(0)
    expect(optional).toEqual([])
  })

  /** The reverse: a param the type shows required is one `check` refuses a call to omit. */
  it.each([
    ['the fixture catalog', () => CATALOG],
    ['a required gate with no default', withBareRequiredGate],
  ])('refuses to compile a call that omits a param typed required, over %s', (_label, catalog) => {
    const { typedRequired, accepted } = requiredMismatches(catalog())
    expect(typedRequired).toBeGreaterThan(0)
    expect(accepted).toEqual([])
  })
})
