/** `applyWorkflowSource` against real PostgreSQL: renames in source. */
import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { omit } from '@sim/utils/object'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState } from '@sim/workflow-types/workflow'
import { describe, expect, vi } from 'vitest'
import {
  apply,
  check,
  edit,
  expectRejected,
  getSource,
  ownerId,
  registerSourceApplyFixture,
  snapshot,
  workspaceId,
} from '@/lib/workflows/application/apply-workflow-source.test-helpers'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

registerSourceApplyFixture(
  'WORKFLOW_SOURCE_APPLY_RENAMES_REPORT_PATH',
  'workflow-source-apply-renames.json'
)

describe('renames in source', () => {
  /** Start → Boom → Tally → Report, each a function; Report's code reads Boom and Tally by $ref. */
  async function seedChain(
    reportCode = 'return <boom.result> + <tally.result>',
    tallyCode = 'return 2'
  ) {
    const workflowId = generateId()
    const now = new Date()
    await db.insert(workflow).values({
      id: workflowId,
      userId: ownerId,
      workspaceId,
      name: `Source renames ${workflowId}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    const fn = (name: string, code: string): BlockState => ({
      id: generateId(),
      type: 'function',
      name,
      position: { x: 0, y: 0 },
      subBlocks: { code: { id: 'code', type: 'code', value: code } },
      outputs: {},
      enabled: true,
    })
    const start: BlockState = { ...fn('Start', ''), type: 'start_trigger', subBlocks: {} }
    const boom = fn('Boom', 'return 1')
    const tally = fn('Tally', tallyCode)
    const report = fn('Report', reportCode)
    const chain = [start, boom, tally, report]
    const saved = await saveWorkflowToNormalizedTables(workflowId, {
      blocks: Object.fromEntries(chain.map((block) => [block.id, block])),
      edges: chain.slice(1).map((block, index) => ({
        id: generateId(),
        source: chain[index].id,
        target: block.id,
      })),
      loops: {},
      parallels: {},
    })
    if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
    return { workflowId, ids: { boom: boom.id, tally: tally.id, report: report.id } }
  }

  const codes = (diagnostics: ReadonlyArray<{ code: string }>) => diagnostics.map((d) => d.code)

  /** Replaces every whole-word `from` in `workflow.ts`. */
  function renameIdent(files: Record<string, string>, from: string, to: string) {
    return {
      ...files,
      'workflow.ts': files['workflow.ts'].replace(new RegExp(`\\b${from}\\b(?!\\.js)`, 'g'), to),
    }
  }

  /** Start → Calc (a function whose result nothing types) → Reply, whose JSON data reads Calc. */
  async function seedUntypedReply() {
    const seeded = await seedChain()
    const source = await getSource(seeded.workflowId)
    const written = await apply(
      source,
      {
        'workflow.ts': [
          '// @sim-sdk 1',
          "import { codeFile, fn, response, trigger, workflow } from '@sim/workflow-sdk'",
          '',
          `export default workflow('Untyped reply ${seeded.workflowId}', {}, () => {`,
          "  const start = trigger.start('Start', {})",
          "  const calc = fn('Calc', { code: codeFile('./functions/calc.js') })",
          "  const reply = response('Reply', { dataMode: 'json', data: { total: calc.result.total } })",
          '  start.to(calc)',
          '  calc.to(reply)',
          '})',
          '',
        ].join('\n'),
        'functions/calc.js': 'return JSON.parse($ref.start.input)\n',
      },
      { allowDelete: true }
    )
    expect(written.applied).toBe(true)
    const calcId = written.lock.blocks.calc?.id
    return { workflowId: seeded.workflowId, calcId }
  }

  check(
    'an output typo in an existing block is one refusal at the reference, as an offline check reports it',
    async () => {
      const seeded = await seedChain()
      const source = await getSource(seeded.workflowId)
      const written = await apply(
        source,
        {
          'workflow.ts': [
            '// @sim-sdk 1',
            "import { api, response, trigger, workflow } from '@sim/workflow-sdk'",
            '',
            `export default workflow('Output typo ${seeded.workflowId}', {}, () => {`,
            "  const start = trigger.start('Start', {})",
            "  const fetch = api('Fetch', { url: 'https://example.com' })",
            "  const reply = response('Reply', { dataMode: 'json', data: { items: fetch.data } })",
            '  start.to(fetch)',
            '  fetch.to(reply)',
            '})',
            '',
          ].join('\n'),
        },
        { allowDelete: true }
      )
      expect(written.applied).toBe(true)
      const stored = await getSource(seeded.workflowId)
      const typo = edit(stored.files, 'fetch.data', 'fetch.dataa')

      const replyLine =
        typo['workflow.ts'].split('\n').findIndex((line) => line.includes('fetch.dataa')) + 1
      const replyId = written.lock.blocks.reply?.id

      const dryRun = await apply(stored, typo, { dryRun: true })

      expect(
        dryRun.diagnostics
          .filter((d) => d.blockId === replyId || d.line === replyLine)
          .map((d) => ({ code: d.code, severity: d.severity, file: d.file, line: d.line }))
      ).toEqual([
        { code: 'E_APPLY_UNRESOLVED_REF', severity: 'error', file: 'workflow.ts', line: replyLine },
      ])
      await expectRejected(apply(stored, typo), 'E_APPLY_UNRESOLVED_REF')
    }
  )

  check(
    'a rename does not report W_JSON_REF_UNTYPED on a JSON field only its reference rewrite changed',
    async () => {
      const displayOnly = await seedUntypedReply()
      const source = await getSource(displayOnly.workflowId)
      expect(codes((await apply(source, source.files, { dryRun: true })).diagnostics)).toEqual([])

      const renamed = await apply(source, edit(source.files, "fn('Calc'", "fn('Order Calc'"), {
        dryRun: true,
      })
      expect(renamed.diff.blocks.renamed).toEqual([
        { id: displayOnly.calcId, from: 'calc', to: 'ordercalc' },
      ])
      expect(codes(renamed.diagnostics)).toEqual([])

      const both = await seedUntypedReply()
      const bothSource = await getSource(both.workflowId)
      const files = edit(renameIdent(bothSource.files, 'calc', 'total'), "fn('Calc'", "fn('Total'")
      const inferred = await apply(bothSource, files, { dryRun: true })
      expect(inferred.diff.blocks.renamed).toEqual([{ id: both.calcId, from: 'calc', to: 'total' }])
      expect(codes(inferred.diagnostics)).not.toContain('W_JSON_REF_UNTYPED')
    }
  )

  check('two display-name renames in one save keep both ids and resolve their $refs', async () => {
    const seeded = await seedChain()
    const source = await getSource(seeded.workflowId)
    const files = edit(edit(source.files, "fn('Boom'", "fn('Bang'"), "fn('Tally'", "fn('Total'")

    const dryRun = await apply(source, files, { dryRun: true })
    expect(codes(dryRun.diagnostics)).toEqual([])
    const result = await apply(source, files)

    expect(result.applied).toBe(true)
    expect(result.diff.blocks.removed).toEqual([])
    expect(result.diff.blocks.renamed).toEqual([
      { id: seeded.ids.boom, from: 'boom', to: 'bang' },
      { id: seeded.ids.tally, from: 'tally', to: 'total' },
    ])
    const after = await snapshot(seeded.workflowId)
    expect(after.state?.blocks[seeded.ids.report]?.subBlocks.code?.value).toBe(
      'return <bang.result> + <total.result>'
    )
    expect(result.files['functions/report.js']).toBe('return $ref.bang.result + $ref.total.result')
  })

  check('two blocks that swap display names are two renames that move no edge', async () => {
    const seeded = await seedChain()
    const source = await getSource(seeded.workflowId)
    const files = edit(
      edit(edit(source.files, "fn('Boom'", "fn('Swap'"), "fn('Tally'", "fn('Boom'"),
      "fn('Swap'",
      "fn('Tally'"
    )

    const result = await apply(source, files)

    expect(result.applied).toBe(true)
    expect(result.diff.blocks.added).toEqual([])
    expect(result.diff.blocks.removed).toEqual([])
    expect(result.diff.blocks.renamed).toEqual([
      { id: seeded.ids.boom, from: 'boom', to: 'tally' },
      { id: seeded.ids.tally, from: 'tally', to: 'boom' },
    ])
    expect(result.diff.edges).toEqual({ added: 0, removed: 0 })
  })

  check('a retype is reported as a removed and an added block with all their edges', async () => {
    const seeded = await seedChain()
    const source = await getSource(seeded.workflowId)
    const entry = source.files['workflow.ts']
      .replace(/import \{ /, 'import { api, ')
      .replace(
        / {2}const tally = fn\('Tally'.*\n/,
        "  const tally = api('Tally', { url: 'https://x.test' })\n"
      )
    expect(entry).toContain("api('Tally'")
    const files = { ...omit(source.files, ['functions/tally.js']), 'workflow.ts': entry }

    const result = await apply(source, files)

    expect(result.applied).toBe(true)
    expect(codes(result.diagnostics)).toContain('W_MAT_RETYPE_RECREATED')
    expect(result.diff.blocks.removed).toEqual([
      { id: seeded.ids.tally, key: 'tally', type: 'function' },
    ])
    expect(result.diff.blocks.added).toEqual([
      expect.objectContaining({ key: 'tally', type: 'api' }),
    ])
    expect(result.diff.edges).toEqual({ added: 2, removed: 2 })
  })

  check(
    'after a name collision, renaming one block and dropping the other key override keeps both ids',
    async () => {
      const workflowId = generateId()
      const now = new Date()
      await db.insert(workflow).values({
        id: workflowId,
        userId: ownerId,
        workspaceId,
        name: `Source collision ${workflowId}`,
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      })
      const block = (name: string, type: string, code?: string): BlockState => ({
        id: generateId(),
        type,
        name,
        position: { x: 0, y: 0 },
        subBlocks: code === undefined ? {} : { code: { id: 'code', type: 'code', value: code } },
        outputs: {},
        enabled: true,
      })
      const start = block('Start', 'start_trigger')
      const first = block('Fetch Data', 'function', 'return 1')
      const second = block('Fetch.Data', 'function', 'return 2')
      const saved = await saveWorkflowToNormalizedTables(workflowId, {
        blocks: { [start.id]: start, [first.id]: first, [second.id]: second },
        edges: [
          { id: generateId(), source: start.id, target: first.id },
          { id: generateId(), source: first.id, target: second.id },
        ],
        loops: {},
        parallels: {},
      })
      if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
      const source = await getSource(workflowId)
      const entry = source.files['workflow.ts']
      expect(entry).toContain("key: 'fetchdata~2'")
      const edited = entry
        .replace("fn('Fetch Data'", "fn('Get Data'")
        .replace(/,?\s*key: 'fetchdata~2',?/, '')
        .replace(/, \{\s*\}\)/, ')')

      const result = await apply(source, { ...source.files, 'workflow.ts': edited })

      expect(codes(result.diagnostics)).not.toContain('E_APPLY_BLOCK_DELETE')
      expect(result.applied).toBe(true)
      expect(result.diff.blocks.removed).toEqual([])
      expect(result.diff.blocks.added).toEqual([])
      expect(result.diff.blocks.renamed).toEqual([
        { id: first.id, from: 'fetchdata', to: 'getdata' },
        { id: second.id, from: 'fetchdata~2', to: 'fetchdata' },
      ])
    }
  )

  check(
    'a block whose name and const both change while its wiring changes keeps its id',
    async () => {
      const seeded = await seedChain()
      const source = await getSource(seeded.workflowId)
      const files = edit(
        edit(renameIdent(source.files, 'boom', 'bang'), "fn('Boom'", "fn('Bang'"),
        '  tally.to(report)',
        '  tally.to(report)\n  bang.to(report)'
      )

      const result = await apply(source, files)

      expect(result.applied).toBe(true)
      expect(result.diff.blocks.removed).toEqual([])
      expect(result.diff.blocks.renamed).toEqual([
        { id: seeded.ids.boom, from: 'boom', to: 'bang' },
      ])
      expect(codes(result.diagnostics)).toContain('W_MAT_INFERRED_RENAME')
    }
  )

  check('three blocks of one type renamed name and const in one save keep their ids', async () => {
    const seeded = await seedChain()
    const source = await getSource(seeded.workflowId)
    let files = source.files
    for (const [ident, name, newIdent, newName] of [
      ['boom', 'Boom', 'bang', 'Bang'],
      ['tally', 'Tally', 'total', 'Total'],
      ['report', 'Report', 'summary', 'Summary'],
    ]) {
      files = edit(renameIdent(files, ident, newIdent), `fn('${name}'`, `fn('${newName}'`)
    }

    const result = await apply(source, files)

    expect(result.applied).toBe(true)
    expect(result.diff.blocks.removed).toEqual([])
    expect(result.diff.blocks.renamed.map((r) => r.id).sort()).toEqual(
      [seeded.ids.boom, seeded.ids.tally, seeded.ids.report].sort()
    )
    expect(codes(result.diagnostics)).not.toContain('W_UNRESOLVED_REF')
    const after = await snapshot(seeded.workflowId)
    expect(after.state?.blocks[seeded.ids.report]?.subBlocks.code?.value).toBe(
      'return <bang.result> + <total.result>'
    )
  })

  check(
    'renames nothing ties to the stored blocks are refused with how to keep the ids',
    async () => {
      const seeded = await seedChain()
      const source = await getSource(seeded.workflowId)
      let files = source.files
      for (const [ident, name, newIdent, newName] of [
        ['boom', 'Boom', 'bang', 'Bang'],
        ['tally', 'Tally', 'total', 'Total'],
      ]) {
        files = edit(renameIdent(files, ident, newIdent), `fn('${name}'`, `fn('${newName}'`)
      }
      files = edit(edit(files, 'return 1', 'return 10'), 'return 2', 'return 20')
      files = edit(edit(files, '  start.to(bang)\n', ''), '  bang.to(total)\n', '')
      files = edit(
        files,
        '  total.to(report)',
        '  start.to(report)\n  report.to(bang)\n  report.to(total)'
      )

      const dryRun = await apply(source, files, { dryRun: true })

      const refusal = dryRun.diagnostics.find((d) => d.code === 'E_APPLY_BLOCK_DELETE')
      expect(refusal?.message).toBe(
        'This apply deletes 2 blocks the source no longer declares: Boom, Tally. It adds Bang, Total of the same type: if those are the same blocks renamed, both their name and const changed, so nothing ties them to the stored blocks and they would get new ids.'
      )
      expect(refusal?.hint).toBe(
        'To rename a block and keep its id, keep its const name in this apply (change it in the next), or rename the references to it with it; to replace it with a new block, pass --allow-delete.'
      )

      const allowed = await apply(source, files, { dryRun: true, allowDelete: true })
      expect(allowed.diff.blocks.removed.map(({ key, type }) => `${key} ${type}`)).toEqual([
        'boom function',
        'tally function',
      ])
      expect(allowed.diff.blocks.added.map(({ key, type }) => `${key} ${type}`)).toEqual([
        'bang function',
        'total function',
      ])
      expect(
        allowed.diagnostics
          .filter((d) => d.code === 'W_APPLY_PROBABLE_RENAME')
          .map((d) => d.message)
      ).toEqual([
        'Boom (function) is deleted and Bang (function) added: probably a rename, but its name and const both changed, so it gets a new id and loses its run history and webhook URL.',
        'Tally (function) is deleted and Total (function) added: probably a rename, but its name and const both changed, so it gets a new id and loses its run history and webhook URL.',
      ])
    }
  )

  check(
    'an unrelated delete and add of one type is refused without --allow-delete, keeping no id',
    async () => {
      const seeded = await seedChain()
      const source = await getSource(seeded.workflowId)
      const files = omit<Record<string, string>, string>(
        {
          ...edit(
            edit(
              edit(
                edit(
                  source.files,
                  "  const tally = fn('Tally', { language: null, code: codeFile('./functions/tally.js') })\n",
                  "  const fresh = fn('Fresh', { code: js`return 'unrelated'` })\n"
                ),
                '  boom.to(tally)\n',
                '  start.to(fresh)\n'
              ),
              '  tally.to(report)',
              '  boom.to(report)'
            ),
            'import { codeFile, fn,',
            'import { codeFile, fn, js,'
          ),
          'functions/report.js': 'return $ref.boom.result',
        },
        ['functions/tally.js']
      )

      const dryRun = await apply(source, files, { dryRun: true })

      expect(codes(dryRun.diagnostics)).toContain('E_APPLY_BLOCK_DELETE')
      expect(codes(dryRun.diagnostics)).not.toContain('W_MAT_INFERRED_RENAME')
      const allowed = await apply(source, files, { allowDelete: true })
      expect(allowed.diff.blocks.removed.map((block) => block.id)).toEqual([seeded.ids.tally])
    }
  )

  check(
    'a rename of name and const that rewires, changes its code and renames its references keeps its id',
    async () => {
      const seeded = await seedChain()
      const source = await getSource(seeded.workflowId)
      const renamed = edit(renameIdent(source.files, 'tally', 'total'), "fn('Tally'", "fn('Total'")
      const files = {
        ...edit(renamed, '  boom.to(total)\n', '  start.to(total)\n'),
        'functions/tally.js': 'return 3',
        'functions/report.js': 'return $ref.boom.result + $ref.total.result',
      }

      const result = await apply(source, files)

      expect(result.applied).toBe(true)
      expect(result.diff.blocks.removed).toEqual([])
      expect(result.diff.blocks.renamed).toEqual([
        { id: seeded.ids.tally, from: 'tally', to: 'total' },
      ])
      expect(result.diagnostics.find((d) => d.code === 'W_MAT_INFERRED_RENAME')?.message).toContain(
        'the references to it renamed with it'
      )
    }
  )

  check('a trigger renamed in name and const with changed settings is refused', async () => {
    const seeded = await seedChain()
    const source = await getSource(seeded.workflowId)
    const files = edit(
      edit(
        source.files,
        "const start = trigger.start('Start', {})",
        "const begin = trigger.start('Begin', { inputFormat: { question: 'string' } })"
      ),
      '  start.to(boom)',
      '  begin.to(boom)'
    )

    const dryRun = await apply(source, files, { dryRun: true })

    expect(codes(dryRun.diagnostics)).toContain('E_APPLY_BLOCK_DELETE')
    expect(codes(dryRun.diagnostics)).not.toContain('W_MAT_INFERRED_RENAME')
  })

  check(
    'a $ref to a missing block the edit wrote into a function file is refused, at the file',
    async () => {
      const seeded = await seedChain()
      const source = await getSource(seeded.workflowId)
      const files = { ...source.files, 'functions/boom.js': 'return $ref.nosuchblock.value\n' }

      const dryRun = await apply(source, files, { dryRun: true })

      expect(
        dryRun.diagnostics.map((d) => ({ code: d.code, severity: d.severity, file: d.file }))
      ).toEqual([{ code: 'E_APPLY_UNRESOLVED_REF', severity: 'error', file: 'functions/boom.js' }])
      await expectRejected(apply(source, files), 'E_APPLY_UNRESOLVED_REF')
    }
  )

  check('a $ref the edit wrote into a Python function file is refused', async () => {
    const seeded = await seedChain()
    const source = await getSource(seeded.workflowId)
    const entry = source.files['workflow.ts'].replace(
      /fn\('Boom', \{.*\}\)/,
      "fn('Boom', { language: 'python', code: codeFile('./functions/boom.py') })"
    )
    expect(entry).toContain('boom.py')
    const files = {
      ...omit(source.files, ['functions/boom.js']),
      'workflow.ts': entry,
      'functions/boom.py': 'return $ref.start.value\n',
    }

    const dryRun = await apply(source, files, { dryRun: true })

    expect(
      dryRun.diagnostics
        .filter((d) => d.severity === 'error')
        .map((d) => ({ code: d.code, file: d.file }))
    ).toEqual([{ code: 'E_APPLY_CODE_FILE_REF_SYNTAX', file: 'functions/boom.py' }])
  })

  check(
    'refuses every edited Python file holding a $ref, however many the compile lists of that code',
    async () => {
      const seeded = await seedChain()
      const source = await getSource(seeded.workflowId)
      // More of one code than a compile lists, so the second file's are all left out of the listing.
      const refs = Array.from({ length: 120 }, (_, i) => `v${i} = $ref.start.v${i}`)
      const entry = source.files['workflow.ts']
        .replace(
          /fn\('Boom', \{.*\}\)/,
          "fn('Boom', { language: 'python', code: codeFile('./functions/boom.py') })"
        )
        .replace(
          /fn\('Tally', \{.*\}\)/,
          "fn('Tally', { language: 'python', code: codeFile('./functions/tally.py') })"
        )
      const files = {
        ...omit(source.files, ['functions/boom.js', 'functions/tally.js']),
        'workflow.ts': entry,
        'functions/boom.py': refs.join('\n'),
        'functions/tally.py': refs.join('\n'),
      }

      const dryRun = await apply(source, files, { dryRun: true })

      expect(
        [
          ...new Set(
            dryRun.diagnostics
              .filter((d) => d.code === 'E_APPLY_CODE_FILE_REF_SYNTAX')
              .map((d) => d.file)
          ),
        ].sort()
      ).toEqual(['functions/boom.py', 'functions/tally.py'])
    }
  )

  check(
    'refuses a missing block an edited file reads after a reference an inferred rename settles',
    async () => {
      // The stored Tally already reads more missing blocks than a compile lists of that code, so
      // each of Report's findings is left out of the listing.
      const ghosts = Array.from({ length: 20 }, (_, i) => `<ghost${i}.result>`)
      const seeded = await seedChain(undefined, `return [${ghosts.join(', ')}]`)
      const source = await getSource(seeded.workflowId)
      const files = {
        ...edit(renameIdent(source.files, 'boom', 'bang'), "fn('Boom'", "fn('Bang'"),
        'functions/report.js': 'return $ref.boom.result + $ref.nosuchblock.result\n',
      }

      const dryRun = await apply(source, files, { dryRun: true })

      expect(codes(dryRun.diagnostics)).toContain('W_MAT_INFERRED_RENAME')
      expect(
        dryRun.diagnostics
          .filter((d) => d.severity === 'error')
          .map((d) => ({ code: d.code, file: d.file }))
      ).toEqual([{ code: 'E_APPLY_UNRESOLVED_REF', file: 'functions/report.js' }])
    }
  )

  check(
    'a dangling reference the stored code already holds stays a warning, whatever else the apply changes',
    async () => {
      const seeded = await seedChain('return <ghost.result>')
      const source = await getSource(seeded.workflowId)
      expect(source.files['functions/report.js']).toBe('return $ref.ghost.result')

      const result = await apply(source, edit(source.files, "fn('Boom'", "fn('Bang'"))

      expect(result.applied).toBe(true)
      expect(
        result.diagnostics
          .filter((d) => d.code === 'W_UNRESOLVED_REF')
          .map((d) => ({ severity: d.severity, file: d.file }))
      ).toEqual([{ severity: 'warning', file: 'functions/report.js' }])
    }
  )
})
