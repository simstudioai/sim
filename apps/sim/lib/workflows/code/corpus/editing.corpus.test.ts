/**
 * Editing-fidelity regressions, and the slicing that splits the fuzz
 * (`editing-fuzz-<n>.corpus.test.ts`) and the registry block-type sweep
 * (`editing-registry-<n>.corpus.test.ts`) across files. The harness is `editing.test-helpers.ts`.
 */
import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata-outputs')
vi.unmock('@/tools/registry')

import { compareStrings } from '@sim/utils/string'
import type { CanonicalWorkflow } from '@sim/workflow-code'
import { SOURCE_ENTRY_FILE } from '@sim/workflow-code/limits'
import { registryCatalog as catalog } from '@/lib/workflows/code/catalog/registry-catalog.test-helpers'
import { generateReapplyCorpus, generateRegistryCorpus } from '@/lib/workflows/code/corpus'
import type { CanvasOp } from '@/lib/workflows/code/corpus/canvas-ops.test-helpers'
import {
  type CodeEdit,
  codeEditFailure,
  COVERAGE_MIN_TRIALS,
  EMPTY,
  engineOp,
  FUZZ_SLICES,
  fuzzSlice,
  noopFailure,
  REGISTRY_SLICES,
  renameEdit,
  replay,
  sliceRange,
  subjects,
} from '@/lib/workflows/code/corpus/editing.test-helpers'
import { applySource, getSource } from '@/lib/workflows/code/corpus/source-harness.test-helpers'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

describe('fuzz and registry slices', () => {
  it.each([0, 1, 2, 5, 499, 1_500, 1_501, 1_502, 10_000])(
    'run each of %i items in exactly one slice, in order',
    (total) => {
      for (const slices of [FUZZ_SLICES, REGISTRY_SLICES]) {
        const items = Array.from({ length: slices }, (_, index) => {
          const { start, count } = sliceRange(index, total, slices)
          return Array.from({ length: count }, (_, n) => start + n)
        }).flat()
        expect(items).toEqual(Array.from({ length: total }, (_, n) => n))
      }
    }
  )

  it('give each default fuzz slice enough trials to require every canvas op kind', () => {
    for (let index = 0; index < FUZZ_SLICES; index++) {
      expect(fuzzSlice(index, 1_500).count).toBeGreaterThanOrEqual(COVERAGE_MIN_TRIALS)
    }
  })
})

const START = '00000000-0000-4000-8000-000000000001'
const LOOP = '00000000-0000-4000-8000-000000000002'
const CHILD = '00000000-0000-4000-8000-000000000003'
const AFTER = '00000000-0000-4000-8000-000000000004'

/** Start → a `for` loop holding one function, whose end port wires a function after it. */
const LOOP_WITH_CHILD: CanvasOp[] = [
  engineOp(
    { operation_type: 'add', block_id: START, params: { type: 'start_trigger', name: 'Start' } },
    {
      operation_type: 'add',
      block_id: LOOP,
      params: { type: 'loop', name: 'Repeat', inputs: { loopType: 'for', iterations: 3 } },
    },
    {
      operation_type: 'insert_into_subflow',
      block_id: CHILD,
      params: { subflowId: LOOP, type: 'function', name: 'Child', inputs: { code: 'return 1' } },
    },
    {
      operation_type: 'add',
      block_id: AFTER,
      params: { type: 'function', name: 'After', inputs: { code: 'return 2' } },
    }
  ),
  engineOp(
    { operation_type: 'edit', block_id: START, params: { connections: { source: LOOP } } },
    {
      operation_type: 'edit',
      block_id: LOOP,
      params: { connections: { 'loop-start-source': CHILD, 'loop-end-source': AFTER } },
    }
  ),
]

describe('editing fidelity regressions', () => {
  it('the loop fixture holds the edges each regression starts from', () => {
    const state = replay(EMPTY, LOOP_WITH_CHILD)
    expect(state.blocks[CHILD]?.data?.parentId).toBe(LOOP)
    const edges = state.edges.map((e) => `${e.source}:${e.sourceHandle}:${e.target}`)
    expect(edges.sort(compareStrings)).toEqual(
      [
        `${LOOP}:loop-end-source:${AFTER}`,
        `${LOOP}:loop-start-source:${CHILD}`,
        `${START}:source:${LOOP}`,
      ].sort(compareStrings)
    )
    expect(noopFailure(state)).toBeNull()
  })

  it.each<[string, CanvasOp[], string?]>([
    [
      'an error edge from a trigger',
      [
        ...LOOP_WITH_CHILD,
        engineOp({
          operation_type: 'edit',
          block_id: START,
          params: { connections: { source: LOOP, error: AFTER } },
        }),
      ],
    ],
    [
      'an error edge from a container',
      [
        ...LOOP_WITH_CHILD,
        engineOp({
          operation_type: 'edit',
          block_id: LOOP,
          params: {
            connections: { 'loop-start-source': CHILD, 'loop-end-source': AFTER, error: AFTER },
          },
        }),
      ],
    ],
    [
      'a block extracted from the loop its start edge wires',
      [
        ...LOOP_WITH_CHILD,
        engineOp({
          operation_type: 'extract_from_subflow',
          block_id: CHILD,
          params: { subflowId: LOOP },
        }),
      ],
      // The engine keeps the start edge, as it always has: the executor runs it as the loop's exit.
      `${LOOP}:loop-start-source:${CHILD}`,
    ],
    [
      'a block moved into the loop its end edge wires',
      [
        ...LOOP_WITH_CHILD,
        engineOp({
          operation_type: 'insert_into_subflow',
          block_id: AFTER,
          params: { subflowId: LOOP, type: 'function', name: 'After' },
        }),
      ],
      `${LOOP}:loop-end-source:${AFTER}`,
    ],
  ])('%s applies back unchanged', (_name, ops, keptEdge) => {
    const state = replay(EMPTY, ops)
    if (keptEdge) {
      const edges = state.edges.map((e) => `${e.source}:${e.sourceHandle}:${e.target}`)
      expect(edges).toContain(keptEdge)
    }
    expect(noopFailure(state)).toBeNull()
  })

  it('a sheet whose basic pair member is empty keeps its advanced member in trigger mode', () => {
    const template = subjects.find((s) => s.id.startsWith('landing-template:resume-parser-'))
    const sheet = Object.values(template?.state.blocks ?? {}).find(
      (b) => b.type === 'google_sheets_v2'
    )
    expect(sheet?.subBlocks.manualSpreadsheetId?.value).toBe('Candidates')
    if (!template || !sheet) return
    const edited = replay(template.state, [
      engineOp({ operation_type: 'edit', block_id: sheet.id, params: { triggerMode: true } }),
    ])
    expect(edited.blocks[sheet.id].triggerMode).toBe(true)
    expect(noopFailure(edited)).toBeNull()
  })
})

const PARSER = '00000000-0000-4000-8000-000000000005'
const FIRST = '00000000-0000-4000-8000-000000000006'
const SECOND = '00000000-0000-4000-8000-000000000007'

describe('an error edge a container already stores', () => {
  it('survives an engine edit that re-sends the container connections, and applies back unchanged', () => {
    const base = replay(EMPTY, LOOP_WITH_CHILD)
    // Stored before the engine refused new error edges from containers.
    const stored: WorkflowState = {
      ...base,
      edges: [
        ...base.edges,
        {
          id: '00000000-0000-4000-8000-0000000000e1',
          source: LOOP,
          target: AFTER,
          sourceHandle: 'error',
          targetHandle: 'target',
          type: 'default',
        },
      ],
    }
    const edited = replay(stored, [
      engineOp({
        operation_type: 'edit',
        block_id: LOOP,
        params: {
          connections: { 'loop-start-source': CHILD, 'loop-end-source': AFTER, error: AFTER },
        },
      }),
    ])
    const edges = edited.edges.map((e) => `${e.source}:${e.sourceHandle}:${e.target}`)
    expect(edges).toContain(`${LOOP}:error:${AFTER}`)
    expect(noopFailure(edited)).toBeNull()
  })
})

describe('the editing engine keeps values of fields that only share a table field id', () => {
  it('a JSON code field named params keeps its text and applies back unchanged', () => {
    const text = '{\n  "limit": 5\n}'
    const state = replay(EMPTY, [
      engineOp({
        operation_type: 'add',
        block_id: PARSER,
        params: { type: 'supabase_v2', name: 'Rpc', inputs: { operation: 'rpc', params: text } },
      }),
    ])
    expect(state.blocks[PARSER]?.subBlocks.params?.value).toBe(text)
    expect(noopFailure(state)).toBeNull()
  })
})

describe('a pair edited in source keeps the member its mode does not select', () => {
  it('a sheet poller in trigger mode keeps its picked sheet when the typed id changes', () => {
    const state = replay(EMPTY, [
      engineOp({
        operation_type: 'add',
        block_id: PARSER,
        params: {
          type: 'google_sheets_v2',
          name: 'Sheet',
          triggerMode: true,
          inputs: { spreadsheetId: 'picked-sheet', manualSpreadsheetId: 'typed-sheet' },
        },
      }),
    ])
    const got = getSource(state, catalog)
    const sheet = got.lockless.workflow.blocks.sheet
    expect(sheet?.modes.spreadsheetId).toBe('advanced')
    expect(sheet?.params.spreadsheetId).toEqual({ kind: 'value', value: 'picked-sheet' })
    const target: CanonicalWorkflow = structuredClone(got.lockless.workflow)
    target.blocks.sheet.params.manualSpreadsheetId = { kind: 'value', value: 'retyped-sheet' }
    const at = `/blocks/${PARSER}/subBlocks/manualSpreadsheetId/value`
    const edit: CodeEdit = {
      kind: 'set-param',
      target,
      allowed: (p) => p === at || p.startsWith(`/blocks/${PARSER}/outputs`),
      required: [at],
    }
    expect(codeEditFailure(state, got, edit)).toBeNull()
  })
})

describe('an advanced field whose empty value is an option', () => {
  it('keeps the empty choice through an unchanged apply instead of taking the default', () => {
    const state = replay(EMPTY, [
      engineOp({
        operation_type: 'add',
        block_id: PARSER,
        params: {
          type: 'cloudflare_v2',
          name: 'Certificates',
          inputs: { operation: 'list_certificates', zoneId: 'zone', certificateStatus: '' },
        },
      }),
    ])
    expect(state.blocks[PARSER]?.subBlocks.certificateStatus?.value).toBe('')
    expect(noopFailure(state)).toBeNull()
  })
})

describe('an advanced JSON field that runs under an operation that hides it', () => {
  it('keeps its stored text through an unchanged apply', () => {
    const text = JSON.stringify(
      { input: '<start.input>', quoted: "'<start.name>'", key: '{{API_KEY}}', text: 'a\nb' },
      null,
      2
    )
    const state = replay(EMPTY, [
      engineOp({
        operation_type: 'add',
        block_id: START,
        params: { type: 'start_trigger', name: 'Start' },
      }),
      engineOp({
        operation_type: 'add',
        block_id: PARSER,
        params: {
          type: 'crunchbase_v2',
          name: 'Cards',
          inputs: { operation: 'get_entity_card', cardFieldIds: text },
        },
      }),
      engineOp({
        operation_type: 'edit',
        block_id: PARSER,
        params: { inputs: { operation: 'search_people' } },
      }),
    ])
    expect(state.blocks[PARSER]?.subBlocks.cardFieldIds?.value).toBe(text)
    expect(noopFailure(state)).toBeNull()
  })
})

describe('renaming a block in source keeps the stored block it continues', () => {
  it.each<[string, () => WorkflowState, string]>([
    [
      'a block whose secret prints as stored()',
      () =>
        replay(EMPTY, [
          engineOp(
            {
              operation_type: 'add',
              block_id: START,
              params: { type: 'start_trigger', name: 'Start' },
            },
            {
              operation_type: 'add',
              block_id: PARSER,
              params: {
                type: 'serper',
                name: 'Search',
                inputs: { query: 'news', apiKey: ['literal', 'secret', 'value'].join('-') },
              },
            }
          ),
        ]),
      'search',
    ],
    [
      'a block on a cycle the canvas stored',
      () =>
        replay(EMPTY, [
          engineOp(
            {
              operation_type: 'add',
              block_id: FIRST,
              params: { type: 'function', name: 'First', inputs: { code: 'return 1' } },
            },
            {
              operation_type: 'add',
              block_id: SECOND,
              params: { type: 'function', name: 'Second', inputs: { code: 'return 2' } },
            }
          ),
          engineOp(
            {
              operation_type: 'edit',
              block_id: FIRST,
              params: { connections: { source: SECOND } },
            },
            { operation_type: 'edit', block_id: SECOND, params: { connections: { source: FIRST } } }
          ),
        ]),
      'first',
    ],
    [
      'the block a loop condition reads, writing only that condition',
      () =>
        replay(EMPTY, [
          engineOp(
            {
              operation_type: 'add',
              block_id: START,
              params: { type: 'start_trigger', name: 'Start' },
            },
            {
              operation_type: 'add',
              block_id: LOOP,
              params: {
                type: 'loop',
                name: 'Repeat',
                inputs: { loopType: 'while', condition: '<start.input> < 3' },
              },
            }
          ),
        ]),
      'start',
    ],
    [
      'a note named __proto__',
      () => {
        const subject = subjects.find((s) => s.id === 'fuzz:12')
        if (!subject) throw new Error('the fuzz:12 corpus subject is gone')
        return subject.state
      },
      '__proto__',
    ],
    [
      'a note stored before notes had a color',
      () => {
        const subject = subjects.find((s) => s.id === 'fuzz:18')
        if (!subject) throw new Error('the fuzz:18 corpus subject is gone')
        return subject.state
      },
      'x3',
    ],
  ])('%s', (_name, build, key) => {
    const state = build()
    const got = getSource(state, catalog)
    expect(Object.keys(got.lockless.workflow.blocks)).toContain(key)
    expect(codeEditFailure(state, got, renameEdit(got, key, 'Renamed In Source'))).toBeNull()
  })
})

describe('a webhook token creation minted', () => {
  it('is cleared by an explicit null in source instead of coming back from the stored block', () => {
    const [webhookCase] = generateReapplyCorpus()
    if (!webhookCase) throw new Error('the registry has no generic_webhook block')
    const state = structuredClone(webhookCase.state)
    const [webhook] = Object.values(state.blocks)
    const token = webhook?.subBlocks.token
    if (!webhook || !token) throw new Error('the webhook fixture has no token subBlock')
    token.value = 'minted-token-value'
    const got = getSource(state, catalog)
    const entry = got.files[SOURCE_ENTRY_FILE] ?? ''
    expect(entry).toContain('token: stored()')
    const applied = applySource(
      state,
      got,
      { ...got.files, [SOURCE_ENTRY_FILE]: entry.replace('token: stored()', 'token: null') },
      catalog
    )
    expect(applied.materialized?.state.blocks[webhook.id]?.subBlocks.token?.value).toBeNull()
  })

  it('re-applies an explicit null over a cleared token as a no-op', () => {
    const [webhookCase] = generateReapplyCorpus()
    if (!webhookCase) throw new Error('the registry has no generic_webhook block')
    const state = structuredClone(webhookCase.state)
    const [webhook] = Object.values(state.blocks)
    const token = webhook?.subBlocks.token
    if (!webhook || !token) throw new Error('the webhook fixture has no token subBlock')
    token.value = null
    const got = getSource(state, catalog)
    const entry = got.files[SOURCE_ENTRY_FILE] ?? ''
    expect(entry).toContain('{ requireAuth: true }')
    const withNull = entry.replace('{ requireAuth: true }', '{ requireAuth: true, token: null }')
    const applied = applySource(
      state,
      got,
      { ...got.files, [SOURCE_ENTRY_FILE]: withNull },
      catalog
    )
    expect(applied.noop).toBe(true)
  })

  it('keeps an explicit null on a new webhook, and re-applying it is a no-op', () => {
    const [webhookCase] = generateReapplyCorpus()
    if (!webhookCase) throw new Error('the registry has no generic_webhook block')
    const state = structuredClone(webhookCase.state)
    const got = getSource(state, catalog)
    const entry = got.files[SOURCE_ENTRY_FILE] ?? ''
    const added =
      "  const hookTwo = trigger.webhook('Hook Two', { token: null }, { triggerMode: true })\n})"
    expect(entry.trimEnd().endsWith('})')).toBe(true)
    const withNew = `${entry.trimEnd().slice(0, -2)}${added}\n`
    const created = applySource(state, got, { ...got.files, [SOURCE_ENTRY_FILE]: withNew }, catalog)
    const next = created.materialized?.state
    if (!next) throw new Error('adding the webhook did not apply')
    const hookTwo = Object.values(next.blocks).find((block) => block.name === 'Hook Two')
    expect(hookTwo?.subBlocks.token?.value ?? null).toBeNull()

    const again = getSource(next, catalog)
    const againEntry = again.files[SOURCE_ENTRY_FILE] ?? ''
    const reapplied = againEntry.replace(
      "trigger.webhook('Hook Two', {",
      "trigger.webhook('Hook Two', { token: null,"
    )
    expect(reapplied).toContain("trigger.webhook('Hook Two', { token: null,")
    const second = applySource(
      next,
      again,
      { ...again.files, [SOURCE_ENTRY_FILE]: reapplied },
      catalog
    )
    expect(second.noop).toBe(true)
  })
})

describe('a condition branch value written as raw(...)', () => {
  // The whole registry corpus is built to find two cases, so build it once for both.
  let corpus: ReturnType<typeof generateRegistryCorpus> | undefined
  const storedShape = (detail: string) => {
    corpus ??= generateRegistryCorpus()
    const found = corpus.find((c) => c.id === `stored-shapes:condition:${detail}`)
    if (!found) throw new Error(`the registry corpus has no ${detail} condition case`)
    const state = structuredClone(found.state)
    const decide = Object.values(state.blocks).find((block) => block.type === 'condition')
    if (!decide) throw new Error(`the ${detail} case has no condition block`)
    return { state, decide }
  }

  it('is stored as the JSON text the condition editor parses when it lifts into rows', () => {
    const { state, decide } = storedShape('empty-string-branches')
    const got = getSource(state, catalog)
    const entry = got.files[SOURCE_ENTRY_FILE] ?? ''
    expect(entry).toContain("conditions: raw('')")
    const rows = [
      { id: `${decide.id}-if`, title: 'if', value: '<start.input> > 5' },
      { id: `${decide.id}-else`, title: 'else', value: '' },
    ]
    const applied = applySource(
      state,
      got,
      {
        ...got.files,
        [SOURCE_ENTRY_FILE]: entry.replace(
          "conditions: raw('')",
          `conditions: raw(${JSON.stringify(rows)})`
        ),
      },
      catalog
    )
    const stored = applied.materialized?.state.blocks[decide.id]?.subBlocks.conditions?.value
    expect(typeof stored).toBe('string')
    expect(JSON.parse(String(stored))).toEqual(rows)
  })

  it('stays native when it does not lift into rows, so it reads back as the same raw value', () => {
    const { state, decide } = storedShape('native-legacy-rows')
    const got = getSource(state, catalog)
    const entry = got.files[SOURCE_ENTRY_FILE] ?? ''
    expect(entry).toContain("label: 'is big'")
    const applied = applySource(
      state,
      got,
      { ...got.files, [SOURCE_ENTRY_FILE]: entry.replace("label: 'is big'", "label: 'is huge'") },
      catalog
    )
    const stored = applied.materialized?.state.blocks[decide.id]?.subBlocks.conditions?.value
    expect(stored).toEqual([
      expect.objectContaining({ label: 'is huge', expression: '<start.input> > 5' }),
      expect.objectContaining({ label: 'else', expression: 'true' }),
    ])
  })
})
