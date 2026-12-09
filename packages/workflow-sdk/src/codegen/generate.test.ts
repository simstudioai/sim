import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { compileWorkflow, printWorkflow } from '@sim/workflow-code'
import { describe, expect, it } from 'vitest'
import { FIXTURE_WORKSPACE } from '../../test/fixtures/workspace'
import {
  loadFixtureCatalog as loadCatalog,
  typecheck,
  writeTypecheckProject,
} from '../../test/typecheck-project'
import { generateSdkTypes } from './generate'
import {
  defaultBlockFiles,
  fullBlockFiles,
  referencedBlockTypes,
  referencedBuilders,
} from './layout'
import { generateWorkspaceTypes } from './workspace'

function reversedKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).reverse())
}

describe('generateSdkTypes over the fixture catalog', () => {
  it('is byte-identical across runs and independent of catalog key order', () => {
    const catalog = loadCatalog()
    const first = generateSdkTypes(catalog)
    const second = generateSdkTypes(loadCatalog())
    const shuffled = generateSdkTypes({
      ...catalog,
      blocks: reversedKeys(catalog.blocks),
      triggers: reversedKeys(catalog.triggers),
      builders: reversedKeys(catalog.builders),
    })
    expect(second).toEqual(first)
    expect(shuffled).toEqual(first)
  })

  it('touches only the changed block files when one block changes', () => {
    const catalog = loadCatalog()
    const before = new Map(generateSdkTypes(catalog).map((file) => [file.path, file.text]))
    const changed = structuredClone(catalog)
    const url = changed.blocks.api.subBlocks.find((subBlock) => subBlock.id === 'url')
    if (!url) throw new Error('fixture api block has no url subBlock')
    url.title = 'Endpoint URL'
    const after = generateSdkTypes(changed)
    const touched = after.filter((file) => before.get(file.path) !== file.text).map((f) => f.path)
    expect(touched).toEqual(['blocks/api.d.ts'])
  })

  it('type-checks the example workflows and rejects every negative fixture', () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'sim-sdk-types-'))
    try {
      const { tsconfig } = writeTypecheckProject(outDir)
      expect(typecheck(tsconfig)).toBe('')
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  }, 120_000)

  it('rejects a builder name the emitter cannot declare', () => {
    const catalog = loadCatalog()
    expect(() =>
      generateSdkTypes({
        ...catalog,
        builders: { ...catalog.builders, 'slack.delete': { type: 'slack_v2' } },
      })
    ).toThrow(/cannot name a declaration/)
    expect(() =>
      generateSdkTypes({ ...catalog, builders: { ...catalog.builders, env: { type: 'api' } } })
    ).toThrow(/redeclares a core export/)
    expect(() =>
      generateSdkTypes({
        ...catalog,
        builders: { ...catalog.builders, 'slack.tool': { type: 'slack_v2' } },
      })
    ).toThrow(/collides with the `tool` namespace/)
  })
})

/** The fixture catalog plus a hidden older Slack version whose only builders are legacy ones. */
function catalogWithLegacySlack() {
  const catalog = loadCatalog()
  return {
    ...catalog,
    blocks: { ...catalog.blocks, slack: { ...catalog.blocks.slack_v2, type: 'slack' } },
    builders: {
      ...catalog.builders,
      'legacy.slack.sendMessage': { ...catalog.builders['slack.sendMessage'], type: 'slack' },
    },
  }
}

describe('the SDK layout', () => {
  it('indexes every builder by block, operation, file and params type, legacy ones apart', () => {
    const files = generateSdkTypes(catalogWithLegacySlack())
    const index = files.find((file) => file.path === 'INDEX.md')?.text ?? ''
    const [current, legacy] = index.split('## Legacy builders')

    expect(current).toContain(
      '- `slack.sendMessage` — Slack: Send Message → `blocks/slack_v2.d.ts` (`SlackSendMessageParams`)'
    )
    expect(current).toContain(
      '- `runWorkflow` — Workflow → `blocks/workflow_input.d.ts` (`RunWorkflowParams`)'
    )
    expect(current).not.toContain('legacy.slack')
    expect(legacy).toContain(
      '- `legacy.slack.sendMessage` — Slack: Send Message → `blocks/slack.d.ts` (`LegacySlackSendMessageParams`)'
    )
  })

  it('prints no legacy section for a catalog without legacy builders', () => {
    const catalog = loadCatalog()
    const builders = Object.fromEntries(
      Object.entries(catalog.builders).filter(([key]) => !key.startsWith('legacy.'))
    )
    const files = generateSdkTypes({ ...catalog, builders })
    const index = files.find((file) => file.path === 'INDEX.md')?.text ?? ''
    expect(index).toContain('## Builders')
    expect(index).not.toContain('## Legacy builders')
  })

  it('writes one file per block, and leaves legacy-only blocks out of index.d.ts', () => {
    const files = generateSdkTypes(catalogWithLegacySlack())
    const index = files.find((file) => file.path === 'index.d.ts')?.text ?? ''

    expect(
      files.filter(
        (file) => !/^(blocks\/[\w-]+\.d\.ts|models\.d\.ts|index\.d\.ts|INDEX\.md)$/.test(file.path)
      )
    ).toEqual([])
    expect(files.some((file) => file.path === 'blocks/slack.d.ts')).toBe(true)
    expect(index).toContain("import './blocks/slack_v2'")
    expect(index).not.toContain("import './blocks/slack'\n")
  })

  it("names the params a special builder's core.d.ts declaration adds on its params type", () => {
    const human = generateSdkTypes(loadCatalog()).find(
      (file) => file.path === 'blocks/human_in_the_loop_v2.d.ts'
    )

    expect(human?.text).toMatch(
      /\/\*\*[^/]*`inputFormat`[^/]*core\.d\.ts[^/]*\*\/\nexport type HumanParams = \{/
    )
  })

  it('lists the operations of a block in its namespace doc comment', () => {
    const slack = generateSdkTypes(loadCatalog()).find(
      (file) => file.path === 'blocks/slack_v2.d.ts'
    )

    expect(slack?.text).toMatch(
      /\* Slack \(`slack_v2`\) builders:\n[^/]* \* `sendMessage`: Slack: Send Message\n[\s\S]*export namespace slack \{/
    )
  })

  it('finds the blocks a source calls, through tool forms and spacing, and keeps the core builders', () => {
    const catalog = catalogWithLegacySlack()
    const used = referencedBlockTypes(catalog, [
      "const a = gmail\n  .sendEmail('A', {})",
      "agent('B', { tools: [slack.tool.sendMessage({}), runWorkflow.tool({})] })",
      "legacy.slack.sendMessage('C', {})",
      '// table.queryRows, without a call, and loop.forEach(), no builder',
    ])

    expect(used).toEqual(['agent', 'gmail_v2', 'slack', 'slack_v2', 'workflow_input'])
    const defaults = defaultBlockFiles(catalog, used)
    expect(defaults).toContain('blocks/router_v2.d.ts')
    expect(defaults).toContain('blocks/gmail_v2.d.ts')
    expect(defaults).not.toContain('blocks/google_sheets_v2.d.ts')
    expect(fullBlockFiles(catalog, used)).toEqual(['index.d.ts', 'blocks/slack.d.ts'])
  })

  it.each([
    ['a long identifier', (n: number) => 'a'.repeat(n)],
    ['a long dotted chain', (n: number) => '$.'.repeat(n)],
  ])('scans a source holding %s with no call in linear time', (_, source) => {
    const catalog = loadCatalog()
    expectLinearGrowth((n) => {
      const text = source(n)
      return () => referencedBuilders(catalog, [text])
    }, 4_000)
  })
})

describe('generateWorkspaceTypes', () => {
  it('is independent of manifest key order', () => {
    const reversed = {
      ...FIXTURE_WORKSPACE,
      tables: reversedKeys(FIXTURE_WORKSPACE.tables ?? {}),
      credentials: reversedKeys(FIXTURE_WORKSPACE.credentials ?? {}),
      env: [...(FIXTURE_WORKSPACE.env ?? [])].reverse(),
    }
    expect(generateWorkspaceTypes(reversed)).toEqual(generateWorkspaceTypes(FIXTURE_WORKSPACE))
  })
})

/** Table row, rows and filter params each written as one whole reference. */
const WHOLE_REFS = [
  '// @sim-sdk 1',
  "import { fn, js, table, trigger, workflow } from '@sim/workflow-sdk'",
  '',
  "export default workflow('Whole refs', {}, () => {",
  "  const start = trigger.start('Start', {})",
  "  const build = fn('Build', {",
  "    code: js`return { row: { email: 'a@b.co' }, rows: [{ email: 'a@b.co' }], filter: [] }`,",
  '  })',
  "  const insert = table.insertRow('Insert', { tableId: table('leads'), data: build.result.row })",
  "  const upsert = table.upsertRow('Upsert', { tableId: table('leads'), data: build.result.row })",
  "  const batch = table.batchInsertRows('Batch', { tableId: table('leads'), rows: build.result.rows })",
  "  const query = table.queryRows('Query', { tableId: table('leads'), filterInput: build.result.filter })",
  '  start.to(build).to(insert).to(upsert).to(batch).to(query)',
  '})',
  '',
].join('\n')

function compileWholeRefs(text: string) {
  return compileWorkflow({
    entry: { path: 'workflow.ts', text },
    files: new Map(),
    catalog: loadCatalog(),
    sdkMajor: 1,
  })
}

/** Type-checks one workflow file against the fixture types; `''` when clean. */
function typecheckSource(text: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'sim-sdk-whole-refs-'))
  try {
    mkdirSync(path.join(dir, 'source'))
    writeFileSync(path.join(dir, 'source', 'workflow.ts'), text)
    return typecheck(writeTypecheckProject(dir, [path.join(dir, 'source')]).tsconfig)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('a table row, rows or filter param written as one whole reference', () => {
  it('type-checks and stores what the json template of the same reference stores', () => {
    expect(typecheckSource(WHOLE_REFS)).toBe('')
    const bare = compileWholeRefs(WHOLE_REFS)
    const templatedText = WHOLE_REFS.replace(
      /: (build\.result[.\w]*)/g,
      (_match, ref: string) => `: json\`\${${ref}}\``
    ).replace('{ fn, js,', '{ fn, js, json,')
    expect(templatedText.match(/json`/g)).toHaveLength(4)
    const templated = compileWholeRefs(templatedText)
    expect(bare.diagnostics).toEqual([])
    expect(templated.diagnostics).toEqual([])
    expect(bare.workflow?.blocks).toEqual(templated.workflow?.blocks)
  }, 120_000)

  it('type-checks as printed back from the stored workflow', () => {
    const { workflow } = compileWholeRefs(WHOLE_REFS)
    if (!workflow) throw new Error('the whole-refs source did not compile')
    const printed = printWorkflow({
      workflow,
      catalog: loadCatalog(),
      options: { functionCode: 'inline' },
    })
    expect(typecheckSource(printed.files[0].text)).toBe('')
  }, 120_000)
})
