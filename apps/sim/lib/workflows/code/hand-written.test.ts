/**
 * Source written by hand against the real block catalog, the way an author or agent writes it
 * rather than the way the printer writes it: apply it, read it back, apply it again.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createBlock } from '@sim/testing/factories/block.factory'
import {
  type CanonicalWorkflow,
  canonicalize,
  compileWorkflow,
  diffCanonical,
  materialize,
  printWorkflow,
  type ResourceKeyResolver,
} from '@sim/workflow-code'
import type { WorkflowState } from '@sim/workflow-types/workflow'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata-outputs')
vi.unmock('@/tools/registry')

import { registryCatalog as catalog } from '@/lib/workflows/code/catalog/registry-catalog.test-helpers'
import { generateRegistryCorpus } from '@/lib/workflows/code/corpus'
import { CORPUS_RESOURCES } from '@/lib/workflows/code/corpus/fixtures.test-helpers'
import { createMaterializeHooks } from '@/lib/workflows/code/materialize-hooks'
import { typeCheckAgainstSdk, writeSdkTypes } from '@/lib/workflows/code/sdk-typecheck.test-helpers'
import { validateToolBindingAuthoring } from '@/lib/workflows/tool-input/authoring'

const hooks = createMaterializeHooks()

const workDir = mkdtempSync(path.join(tmpdir(), 'workflow-code-hand-written-'))

afterAll(() => rmSync(workDir, { recursive: true, force: true }))

let typesWritten = false

/** Type-checks one source file against the SDK generated from the real catalog. */
function typeCheck(name: string, text: string): string {
  if (!typesWritten) {
    writeSdkTypes(workDir, catalog)
    typesWritten = true
  }
  const file = path.join(workDir, `${name}.ts`)
  writeFileSync(file, text)
  return typeCheckAgainstSdk(workDir, name, [file])
}

const RESOURCES: ResourceKeyResolver = {
  toKey: (_kind, id) => (id.startsWith('id-') ? id.slice(3) : null),
  toId: (_kind, key) => `id-${key}`,
  nameOf: () => null,
}

const HEADER = '// @sim-sdk 1\n'

function compile(text: string, stored?: CanonicalWorkflow) {
  return compileWorkflow({
    entry: { path: 'workflow.ts', text },
    files: new Map(),
    catalog,
    sdkMajor: catalog.sdkMajor,
    ...(stored && { knownKeys: new Set(Object.keys(stored.blocks)), stored }),
  })
}

/** Applies `text` to an empty workflow, then again over what the first apply stored. */
function applyTwice(text: string) {
  const first = compile(text)
  if (!first.workflow) throw new Error(first.diagnostics.map((d) => d.message).join('; '))
  const stored = materialize(first.workflow, null, {
    catalog,
    hooks,
    resources: RESOURCES,
    lockFreshness: 'none',
  }).state
  const canonical = canonicalize(stored, {
    catalog,
    meta: first.workflow.meta,
    resources: RESOURCES,
  }).workflow
  const again = compile(text, canonical)
  if (!again.workflow) throw new Error(again.diagnostics.map((d) => d.message).join('; '))
  const written = materialize(again.workflow, null, {
    catalog,
    hooks,
    prev: stored,
    resources: RESOURCES,
    lockFreshness: 'none',
  })
  const readBack = printWorkflow({
    workflow: canonical,
    catalog,
    options: { functionCode: 'inline' },
  }).files[0].text
  return {
    first,
    stored,
    canonical,
    diff: diffCanonical(canonical, { ...written.workflow, meta: canonical.meta }, new Map()),
    rewritten: written.state,
    readBack,
  }
}

/** One stored block canonicalized, printed and compiled back against what it continues. */
function printAndCompile(
  type: string,
  values: Record<string, unknown>,
  options: { advancedMode?: boolean } = {}
) {
  const subBlocks = Object.fromEntries(
    Object.entries(values).map(([id, value]) => [id, { id, type: 'short-input', value }])
  )
  const state: WorkflowState = {
    blocks: { b1: createBlock({ id: 'b1', type, name: 'Block', subBlocks, ...options } as never) },
    edges: [],
    loops: {},
    parallels: {},
  }
  const canonical = canonicalize(state, {
    catalog,
    meta: { name: 'W', description: null },
    resources: RESOURCES,
  }).workflow
  const text = printWorkflow({ workflow: canonical, catalog, options: { functionCode: 'inline' } })
    .files[0].text
  return { text, canonical, diagnostics: compile(text, canonical).diagnostics }
}

/** The params a compile's diagnostics of `code` name. */
function paramsOf(diagnostics: ReadonlyArray<{ code: string; param?: string }>, code: string) {
  return diagnostics.filter((d) => d.code === code).map((d) => d.param)
}

describe('hand-written source over the real catalog', () => {
  it.each([
    [
      'elevenlabs',
      { operation: 'sound_effects', text: 'rain', modelId: 'eleven_text_to_sound_v2' },
    ],
    ['elevenlabs', { operation: 'speech_to_speech', modelId: 'eleven_multilingual_sts_v2' }],
    ['stt', { provider: 'deepgram', model: 'nova-3' }],
  ])(
    'reads a %s field declared more than once by the declaration its values select',
    (type, values) => {
      const { text, diagnostics } = printAndCompile(type, values)
      expect(text).not.toContain('raw(')
      expect(
        diagnostics.filter((d) => d.code === 'W_FIELD_NOT_APPLICABLE' || d.code === 'W_VALUE_KIND')
      ).toEqual([])
    },
    120_000
  )

  it('re-applies an agent with builder tools as a no-op and reads back without modes', () => {
    const text = `${HEADER}import { agent, credential, slack, t, trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Notify', {}, () => {
  const start = trigger.start('Start', {})
  const a = agent('A', {
    model: 'gpt-4o',
    apiKey: 'x',
    messages: [{ role: 'user', content: t\`\${start.input}\` }],
    tools: [slack.tool.sendMessage({ credential: credential('ops'), channel: 'C1', text: 'hi' })],
  })
  start.to(a)
})
`
    const run = applyTwice(text)
    expect(run.diff.noop).toBe(true)
    expect(run.rewritten.blocks).toEqual(run.stored.blocks)
    expect(run.readBack).toContain('slack.tool.sendMessage(')
    expect(run.readBack).not.toContain('modes:')
  }, 120_000)

  it('keeps a credential in a response body form out of the file, warning where source writes it', () => {
    const bearer = ['Bearer ', 'abcdefghij', 'klmnopqrstuvwxyz0123456789'].join('')
    const text = `${HEADER}import { response, trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Reply', {}, () => {
  const start = trigger.start('Start', {})
  const reply = response('Reply', { body: { ok: true }, headers: { Authorization: '${bearer}' } })
  start.to(reply)
})
`
    const run = applyTwice(text)
    expect(
      run.first.diagnostics.filter((d) => d.code === 'W_LITERAL_SECRET').map((d) => d.param)
    ).toEqual(['headers'])
    expect(run.readBack).not.toContain(bearer)
    expect(run.readBack).toContain('headers: stored()')
    const again = compile(run.readBack, run.canonical)
    expect(again.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(again.workflow?.blocks.reply).toEqual(run.canonical.blocks.reply)
  }, 120_000)

  it("types and compiles a Slack trigger's streamed outputs, which the runtime reads", () => {
    const text = `${HEADER}import { agent, credential, env, trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Stream', {}, () => {
  const s = trigger.slack.oauth('Slack', {
    botCredential: credential('ops'),
    eventType: 'app_mention',
    streamResponse: true,
    streamOutputs: ['answer.content'],
  })
  const answer = agent('Answer', {
    model: 'gpt-4o',
    apiKey: env.OPENAI_API_KEY,
    messages: [{ role: 'user', content: 'Answer the mention.' }],
  })
  s.to(answer)
})
`
    expect(typeCheck('stream', text)).toBe('')
    const compiled = compile(text)
    expect(compiled.diagnostics.filter((d) => d.severity !== 'info')).toEqual([])
    const stored = compiled.workflow
      ? materialize(compiled.workflow, null, {
          catalog,
          hooks,
          resources: RESOURCES,
          lockFreshness: 'none',
        }).state
      : null
    const slack = Object.values(stored?.blocks ?? {}).find((block) => block.triggerMode)
    expect(slack?.subBlocks.streamOutputs?.value).toEqual(['answer.content'])
  }, 120_000)

  it("types the Start block's built-in outputs, which hand-written source reads", () => {
    const text = `${HEADER}import { agent, env, t, trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Chat', {}, () => {
  const start = trigger.start('Start', {})
  const a = agent('A', {
    model: 'gpt-4o',
    apiKey: env.OPENAI_API_KEY,
    messages: [{ role: 'user', content: t\`\${start.input} \${start.conversationId}\` }],
    files: start.files,
  })
  start.to(a)
})
`
    expect(typeCheck('start', text)).toBe('')
    expect(compile(text).diagnostics).toEqual([])
  }, 120_000)

  it('treats a basic-only field as never running on a block in advanced mode', () => {
    const { text, canonical, diagnostics } = printAndCompile(
      'sailpoint_v2',
      { operation: 'sailpoint_search_aggregate', aggregationType: 'SAILPOINT' },
      { advancedMode: true }
    )
    expect(text).not.toContain('aggregations:')
    expect(paramsOf(diagnostics, 'W_REQUIRED_MISSING')).not.toContain('aggregations')
    const written = text.replace(
      "aggregationType: 'SAILPOINT',",
      "aggregationType: 'SAILPOINT',\n        aggregations: { name: 'department' },"
    )
    expect(written).not.toBe(text)
    expect(paramsOf(compile(written, canonical).diagnostics, 'W_FIELD_NOT_APPLICABLE')).toEqual([
      'aggregations',
    ])
  }, 120_000)

  it('still asks self-hosted Sim for the API key of a tool hosted Sim supplies the key for', () => {
    const text = `${HEADER}import { exa, t, trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Search', {}, () => {
  const start = trigger.start('Start', { inputFormat: { q: 'string' } })
  exa.search('Find', { query: t\`\${start.q}\` })
})
`
    expect(paramsOf(compile(text).diagnostics, 'W_REQUIRED_MISSING')).toEqual(['apiKey'])
  })

  it('compiles an api block that leaves method out, which the SDK types as optional', () => {
    const text = `${HEADER}import { api, trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Lookup', {}, () => {
  trigger.start('Start', {})
  api('Lookup', { url: 'https://example.com' })
})
`
    const { diagnostics } = compile(text)
    expect(paramsOf(diagnostics, 'W_REQUIRED_MISSING')).toEqual([])
  })

  it('types and compiles OneDrive calls that leave out the link type and file type the tools default', () => {
    const text = `${HEADER}import { credential, onedrive, trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Share', {}, () => {
  trigger.start('Start', {})
  onedrive.createFile('Create', {
    credential: credential('drive'),
    fileName: 'notes.txt',
    content: 'hello',
  })
  onedrive.createSharingLink('Share', {
    credential: credential('drive'),
    shareLinkFileId: 'file-1',
  })
})
`
    expect(typeCheck('onedrive-defaults', text)).toBe('')
    const compiled = compile(text)
    expect(compiled.diagnostics.filter((d) => d.severity !== 'info')).toEqual([])
    if (!compiled.workflow) throw new Error('OneDrive source did not compile')
    const stored = materialize(compiled.workflow, null, {
      catalog,
      hooks,
      resources: RESOURCES,
      lockFreshness: 'none',
    }).state
    const byName = new Map(Object.values(stored.blocks).map((block) => [block.name, block]))
    const created = byName.get('Create')?.subBlocks
    expect([created?.mimeType?.value, created?.content?.value]).toEqual(['text/plain', 'hello'])
    expect(byName.get('Share')?.subBlocks.linkType?.value).toBe('view')
  }, 120_000)

  it('keeps a credential in a workflow variable out of the file and compiles it back', () => {
    const key = ['sk-proj-', 'abcdefghijklmnopqrstuvwxyz', '123456'].join('')
    const text = `${HEADER}import { trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Keys', { variables: { apiKey: { type: 'string', value: '${key}' } } }, () => {
  trigger.start('Start', {})
})
`
    const run = applyTwice(text)
    expect(run.first.diagnostics.map((d) => d.code)).toEqual(['W_LITERAL_SECRET'])
    expect(run.readBack).not.toContain(key)
    expect(run.readBack).toContain('value: stored()')
    const again = compile(run.readBack, run.canonical)
    expect(again.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(again.workflow?.variables).toEqual(run.canonical.variables)
    expect(compile(run.readBack).diagnostics.map((d) => d.code)).toContain('E_STORED_VALUE_MISSING')
    const offline = (variables: Record<string, string>) =>
      compileWorkflow({
        entry: { path: 'workflow.ts', text: run.readBack },
        files: new Map(),
        catalog,
        sdkMajor: catalog.sdkMajor,
        storedUnread: { version: 1, blocks: {}, variables },
      }).diagnostics.filter((d) => d.code === 'E_STORED_VALUE_MISSING')
    expect(offline({ apikey: 'var-1' })).toEqual([])
    expect(offline({ other: 'var-1' })).toHaveLength(1)
  }, 120_000)

  it('never warns about the webhook token Sim mints, on apply or read-back', () => {
    const text = `${HEADER}import { trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Hook', {}, () => {
  trigger.webhook('Hook', {})
})
`
    const run = applyTwice(text)
    expect(run.readBack).toContain('token: stored()')
    const printed = printWorkflow({
      workflow: run.canonical,
      catalog,
      options: { functionCode: 'inline' },
    })
    expect(paramsOf(printed.diagnostics, 'W_LITERAL_SECRET')).toEqual([])
    expect(paramsOf(compile(run.readBack, run.canonical).diagnostics, 'W_LITERAL_SECRET')).toEqual(
      []
    )
  }, 120_000)

  it('reads a stored uploaded file back as source that type-checks and compiles clean', () => {
    const file = { name: 'a.txt', path: '/api/files/serve/a.txt', size: 3, type: 'text/plain' }
    const { text, diagnostics } = printAndCompile('agent', {
      model: 'gpt-4o',
      attachmentFiles: [file],
    })
    expect(text).toContain("path: '/api/files/serve/a.txt'")
    expect(diagnostics.filter((d) => d.code === 'W_VALUE_KIND')).toEqual([])
    expect(typeCheck('upload', text)).toBe('')
  }, 120_000)

  it('says a schedule created with no timezone runs in UTC, and only then', () => {
    const schedule = (
      params: string
    ) => `${HEADER}import { trigger, workflow } from '@sim/workflow-sdk'
export default workflow('Nightly', {}, () => {
  trigger.schedule('Nightly', { scheduleType: 'daily', dailyTime: '02:00'${params} })
})
`
    const codes = (text: string) => compile(text).diagnostics.map((d) => `${d.severity}:${d.code}`)
    expect(codes(schedule(''))).toEqual(['info:I_SCHEDULE_UTC'])
    expect(codes(schedule(", timezone: 'America/New_York'"))).toEqual([])
  }, 120_000)

  it('reads the corpus agent with every kind of tool back through each tool form', () => {
    const subject = generateRegistryCorpus().find(
      (corpusCase) => corpusCase.id === 'agent-tools:agent:every-kind'
    )
    if (!subject) throw new Error('missing corpus case')
    const workflow = canonicalize(subject.state, {
      catalog,
      meta: { name: 'Tools', description: null },
      resources: CORPUS_RESOURCES,
    }).workflow
    const [entry] = printWorkflow({ workflow, catalog, options: { functionCode: 'inline' } }).files
    for (const form of [
      'slack.tool.sendMessage(',
      "customTool('corpus-custom-tool'",
      '.tool(',
      'childWorkflow(',
    ]) {
      expect(entry.text).toContain(form)
    }
    expect(entry.text).not.toContain('modes:')
    expect(typeCheck('every-tool', entry.text)).toBe('')
  }, 120_000)
})

describe('an agent tool added in source', () => {
  it.each([
    ['a child workflow', "childWorkflow('enrich').asTool()"],
    ['an MCP tool', "mcp('docs').tool('search_docs')"],
    ['a saved custom tool', "customTool('lookup')"],
  ])('stores %s in a shape the copilot authoring check accepts', (_, form) => {
    const text = `${HEADER}import { agent, childWorkflow, customTool, mcp, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Tools', () => {
  const start = trigger.start('Start', { inputFormat: {} })
  const helper = agent('Helper', { model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }], tools: [${form}] })
  start.to(helper)
})
`
    const compiled = compile(text)
    if (!compiled.workflow) throw new Error(compiled.diagnostics.map((d) => d.message).join('; '))
    const stored = materialize(compiled.workflow, null, {
      catalog,
      hooks,
      resources: RESOURCES,
      lockFreshness: 'none',
    }).state
    const helper = Object.values(stored.blocks).find((block) => block.type === 'agent')
    expect(validateToolBindingAuthoring('agent', helper?.subBlocks.tools?.value)).toBeUndefined()
  })
})
