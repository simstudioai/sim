import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { toRecord } from '@sim/utils/object'
import { escapeRegExp } from '@sim/utils/string'
import { compileWorkflow } from '@sim/workflow-code'
import { fingerprintOf } from '@sim/workspace-code'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimApiError } from '../../http/client'
import { buildGeneratedCommands } from '../../runtime/build'
import { cacheCatalogText } from '../../test/catalog-cache'
import { contextMockFns, contextMockState } from '../../test/context-mock'
import { digest } from './source-dir'
import { TSCONFIG_MARKER, WORKSPACE_TYPES_FILE } from './source-tree'
import { attachWorkflowSourceApply, attachWorkflowSourceCreate } from './workflow-source-apply'

const prompt = vi.hoisted(() => ({
  question: vi.fn(),
  /** The open readline interface, to end its input as Ctrl-D does. */
  open: null as import('node:events').EventEmitter | null,
}))

vi.mock('../../context', async () => (await import('../../test/context-mock')).contextMock)
vi.mock('node:readline/promises', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    createInterface: () => {
      const readline = Object.assign(new EventEmitter(), {
        question: prompt.question,
        close: () => readline.emit('close'),
      })
      prompt.open = readline
      return readline
    },
  }
})

const { mockRequest: request } = contextMockFns

/** A real catalog projected from registry blocks, shared with the SDK's own type checks. */
const FIXTURE_CATALOG = join(__dirname, '../../../../workflow-sdk/test/fixtures/catalog.json')

const WORKFLOW_ID = '00000000-0000-4000-8000-00000000000a'
const WORKSPACE_ID = 'ws_local'
const APPLY_PATH = `/api/v2/workflows/${WORKFLOW_ID}/source`
const BASE = {
  version: 1,
  workflowId: WORKFLOW_ID,
  workspaceId: WORKSPACE_ID,
  fingerprint: 'sf1:a',
  catalogHash: 'h',
}
const LOCK = { version: 1, blocks: {}, variables: {} }
const ENTRY = "// @sim-sdk 1\nexport default workflow('W', () => {})\n"

function outcome(overrides: { dry?: boolean; diagnostics?: unknown[]; notes?: string[] } = {}) {
  const dry = overrides.dry ?? false
  return {
    data: {
      workflowId: WORKFLOW_ID,
      workspaceId: WORKSPACE_ID,
      dry,
      applied: !dry,
      wroteSourceMeta: false,
      diff: {
        noop: false,
        blocks: {
          added: [{ id: 'b-1', key: 'start', type: 'start_trigger' }] as Array<{
            id: string
            key: string
            type: string
          }>,
          removed: [] as Array<{ id: string; key: string; type: string }>,
          renamed: [],
          modified: [] as Array<{ id: string; key: string; fields: string[] }>,
        },
        edges: { added: 1, removed: 0 },
        variables: {
          added: [] as string[],
          removed: [] as string[],
          renamed: [] as Array<{ from: string; to: string }>,
          modified: [] as string[],
        },
      },
      diagnostics: overrides.diagnostics ?? [],
      files: { 'workflow.ts': `${ENTRY}// stored\n` },
      lock: LOCK,
      base: { ...BASE, fingerprint: 'sf1:b' },
      mintedIds: {},
      notes: overrides.notes ?? [],
      deployedVersion: 3 as number | null,
      needsRedeployment: true,
    },
  }
}

function program(): Command {
  // The root's server options, as the CLI's program declares them.
  const root = new Command('sim')
    .option('-P, --profile <name>')
    .option('--endpoint <url>')
    .option('-w, --workspace <id>')
  for (const command of buildGeneratedCommands()) root.addCommand(command)
  const workflows = root.commands.find((command) => command.name() === 'workflows')
  const sourceGroup = workflows?.commands.find((command) => command.name() === 'source')
  if (!sourceGroup) throw new Error('workflows source group missing')
  attachWorkflowSourceApply(sourceGroup)
  attachWorkflowSourceCreate(sourceGroup)
  const override = (command: Command) => {
    command.exitOverride()
    command.commands.forEach(override)
  }
  override(root)
  return root
}

async function apply(...argv: string[]): Promise<void> {
  await program().parseAsync(['node', 'sim', 'workflows', 'source', 'apply', ...argv])
}

/** Runs with a person at the terminal (stdin and stderr both TTYs) or without one. */
function setTerminal(interactive: boolean) {
  Object.defineProperty(process.stdin, 'isTTY', { value: interactive, configurable: true })
  Object.defineProperty(process.stderr, 'isTTY', { value: interactive, configurable: true })
}

let dir: string
let stdinTty: boolean | undefined
let stderrTty: boolean | undefined

beforeEach(() => {
  contextMockState.output = 'json'
  request.mockReset()
  contextMockFns.mockRequestRaw.mockReset()
  prompt.question.mockReset()
  stdinTty = process.stdin.isTTY
  stderrTty = process.stderr.isTTY
  dir = mkdtempSync(join(tmpdir(), 'sim-source-apply-'))
  mkdirSync(join(dir, '.sim'))
  writeFileSync(join(dir, 'workflow.ts'), ENTRY)
  writeFileSync(join(dir, '.sim/lock.json'), JSON.stringify(LOCK))
  writeFileSync(join(dir, '.sim/base.json'), JSON.stringify(BASE))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
})

afterEach(() => {
  // A printed `next.command` is run as printed: a `{…}` placeholder belongs in its reason.
  for (const [line] of vi.mocked(console.log).mock.calls) {
    let printed: { next?: { command?: unknown } } | undefined
    try {
      printed = JSON.parse(String(line))
    } catch {
      continue
    }
    expect(String(printed?.next?.command ?? '')).not.toContain('…')
  }
})

afterEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', { value: stdinTty, configurable: true })
  Object.defineProperty(process.stderr, 'isTTY', { value: stderrTty, configurable: true })
  process.exitCode = undefined
  rmSync(dir, { recursive: true, force: true })
})

/** Stdout as the one JSON document `--output json` promises. */
function stdoutJson(): Record<string, unknown> {
  const calls = vi.mocked(console.log).mock.calls
  expect(calls).toHaveLength(1)
  return JSON.parse(calls[0].join(' '))
}

function stderrLines(): string[] {
  return vi.mocked(console.error).mock.calls.map((call) => call.join(' '))
}

/** The file paths the apply sent, beside the entry file. */
function sentCodeFiles(): string[] {
  const body = request.mock.calls[0][1].body as { files: Record<string, string> }
  return Object.keys(body.files)
    .filter((path) => path !== 'workflow.ts')
    .sort()
}

function dryRunFlags() {
  return request.mock.calls.map((call) => call[1].query?.dry === true)
}

describe('sim workflows source apply', () => {
  it('keeps the root --profile and --endpoint the caller typed in the next command, not --workspace', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true }))

    await program().parseAsync([
      'node',
      'sim',
      '--profile',
      'staging',
      '--endpoint',
      'https://sim.example.test',
      '-w',
      'ws_other',
      'workflows',
      'source',
      'apply',
      WORKFLOW_ID,
      '--dir',
      dir,
    ])

    expect(stdoutJson()).toMatchObject({
      next: {
        command: `sim --profile staging --endpoint 'https://sim.example.test' workflows source apply --dir ${dir} --yes`,
      },
    })
  })

  it('without --yes and nobody at a terminal, prints the plan, writes nothing and exits 14', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true }))

    await apply(WORKFLOW_ID, '--dir', dir, '--allow-delete')

    expect(dryRunFlags()).toEqual([true])
    expect(process.exitCode).toBe(14)
    expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(ENTRY)
    expect(stdoutJson()).toMatchObject({
      applied: false,
      dry: true,
      next: { command: `sim workflows source apply --dir ${dir} --allow-delete --yes` },
      blocksAdded: 1,
    })
    // The JSON on stdout is the plan: stderr does not repeat it.
    expect(stderrLines().join('\n')).not.toContain('Blocks:')
  })

  it('carries --summary-file onto the apply it names next, quoted', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true }))
    const file = join(dir, 'my plan.md')

    await apply(WORKFLOW_ID, '--dir', dir, '--summary-file', file)

    expect(stdoutJson()).toMatchObject({
      next: {
        command: `sim workflows source apply --dir ${dir} --summary-file '${file}' --yes`,
      },
    })
  })

  it('writes the plan to --summary-file: the counts, each block, the errors and a stale deployment', async () => {
    setTerminal(false)
    const dryRunAnswer = outcome({
      dry: true,
      diagnostics: [
        {
          code: 'E_UNKNOWN_IDENTIFIER',
          severity: 'error',
          message: 'Nothing | named x.',
          file: 'workflow.ts',
          line: 4,
        },
      ],
    })
    request.mockResolvedValue(dryRunAnswer)
    const file = join(dir, 'plan.md')

    await apply(WORKFLOW_ID, '--dir', dir, '--dry', '--summary-file', file)

    const markdown = readFileSync(file, 'utf8')
    expect(markdown.split('\n')[0]).toMatch(/^<!-- sim-plan:[A-Za-z0-9._/%]+ -->$/)
    expect(markdown).toContain(`### Sim workflow plan: ${WORKFLOW_ID}`)
    expect(markdown).toContain('1 to add, 0 to remove, 0 to modify, 0 renamed; connections +1 -0')
    expect(markdown).toContain('| + | start (start_trigger) | added |')
    expect(markdown).toContain('- `E_UNKNOWN_IDENTIFIER` workflow.ts:4: Nothing \\| named x.')
    expect(markdown).toContain('Live: version 3, draft has undeployed changes')
  })

  it('names variable changes in --summary-file, which no block or connection count shows', async () => {
    setTerminal(false)
    const answer = outcome({ dry: true })
    answer.data.diff.blocks.added = []
    answer.data.diff.edges = { added: 0, removed: 0 }
    answer.data.diff.variables = {
      added: ['limit'],
      removed: [],
      renamed: [],
      modified: ['region'],
    }
    request.mockResolvedValue(answer)
    const file = join(dir, 'plan.md')

    await apply(WORKFLOW_ID, '--dir', dir, '--dry', '--summary-file', file)

    expect(readFileSync(file, 'utf8')).toContain('Variables: added limit; modified region')
  })

  it('names a name or description change in --summary-file, which no count shows', async () => {
    setTerminal(false)
    const answer = outcome({ dry: true })
    answer.data.diff.blocks.added = []
    answer.data.diff.edges = { added: 0, removed: 0 }
    Object.assign(answer.data.diff, { meta: ['name', 'description'] })
    request.mockResolvedValue(answer)
    const file = join(dir, 'plan.md')

    await apply(WORKFLOW_ID, '--dir', dir, '--dry', '--summary-file', file)

    expect(readFileSync(file, 'utf8')).toContain('Metadata: name, description')
  })

  it('prints the whole next command in a table, never clipping the flag it names', async () => {
    setTerminal(false)
    contextMockState.output = 'table'
    const deep = join(dir, 'a-directory-name-long-enough-that-the-next-command-runs-past-any-clamp')
    mkdirSync(join(deep, '.sim'), { recursive: true })
    writeFileSync(join(deep, 'workflow.ts'), ENTRY)
    writeFileSync(join(deep, '.sim/lock.json'), JSON.stringify(LOCK))
    writeFileSync(join(deep, '.sim/base.json'), JSON.stringify(BASE))
    request.mockResolvedValue(outcome({ dry: true }))

    await apply(WORKFLOW_ID, '--dir', deep, '--allow-delete')

    const lines = vi.mocked(console.log).mock.calls.map((call) => call.join(' '))
    expect(lines.find((line) => line.includes('next:'))).toContain(
      `sim workflows source apply --dir ${deep} --allow-delete --yes`
    )
    expect(process.exitCode).toBe(14)
  })

  it('applies the current directory when --dir is left out, as check and status do', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true }))
    const cwd = process.cwd()
    process.chdir(dir)
    try {
      await apply('--dry')
    } finally {
      process.chdir(cwd)
    }

    expect(request.mock.calls[0][0]).toBe(APPLY_PATH)
    expect(request.mock.calls[0][1].body.files['workflow.ts']).toBe(ENTRY)
  })

  it('without --yes, exits with the refusal and names no next step when the plan has errors', async () => {
    setTerminal(false)
    request.mockResolvedValue(
      outcome({
        dry: true,
        diagnostics: [{ code: 'E_UNKNOWN_PARAM', severity: 'error', message: 'No param x.' }],
      })
    )

    await apply(WORKFLOW_ID, '--dir', dir)

    expect(process.exitCode).toBe(1)
    expect(stdoutJson()).not.toHaveProperty('next')
  })

  it('plans a create without --yes and creates nothing', async () => {
    setTerminal(false)
    rmSync(join(dir, '.sim/base.json'))
    request.mockResolvedValue(outcome({ dry: true }))

    await program().parseAsync(['node', 'sim', 'workflows', 'source', 'create', '--dir', dir])

    expect(dryRunFlags()).toEqual([true])
    expect(process.exitCode).toBe(14)
    expect(stdoutJson()).toMatchObject({
      next: {
        command: `sim workflows source create --dir ${dir} --workspace ${WORKSPACE_ID} --yes`,
      },
    })
  })

  it('with --yes, prints the summary of what it applied for a person, and only the JSON for a machine', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome())

    await apply(WORKFLOW_ID, '--dir', dir, '--yes')

    expect(dryRunFlags()).toEqual([false])
    expect(stderrLines().join('\n')).not.toContain('Blocks:')
    expect(stdoutJson()).toMatchObject({ applied: true, blocksAdded: 1 })

    vi.mocked(console.error).mockClear()
    contextMockState.output = 'text'
    request.mockResolvedValue(outcome())
    await apply(WORKFLOW_ID, '--dir', dir, '--yes')
    expect(stderrLines().join('\n')).toContain('Blocks: 1 added, 0 removed')
  })

  it('applies at once with --yes and saves what the server stored', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome())

    await apply(WORKFLOW_ID, '--dir', dir, '--yes')

    expect(dryRunFlags()).toEqual([false])
    expect(request.mock.calls[0][0]).toBe(APPLY_PATH)
    expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(`${ENTRY}// stored\n`)
    expect(prompt.question).not.toHaveBeenCalled()
  })

  it('applies to the workflow .sim/base.json names when no workflow id is given', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome())

    await apply('--dir', dir, '--yes')

    expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])
    expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(`${ENTRY}// stored\n`)
  })

  it('refuses a workflow id other than the one .sim/base.json names, sending nothing', async () => {
    setTerminal(false)

    const error = await apply('00000000-0000-4000-8000-0000000000ff', '--dir', dir, '--yes').catch(
      (caught: unknown) => caught
    )

    expect((error as SimApiError).code).toBe('SOURCE_WORKFLOW_MISMATCH')
    expect(request).not.toHaveBeenCalled()
  })

  it('refuses a workspace source directory by its kind before reading a lock', async () => {
    setTerminal(false)
    rmSync(join(dir, '.sim/lock.json'))
    writeFileSync(
      join(dir, '.sim/base.json'),
      JSON.stringify({ version: 1, workspaceId: WORKSPACE_ID, resources: {} })
    )

    await expect(apply('--dir', dir, '--yes')).rejects.toMatchObject({
      code: 'SOURCE_DIR_KIND_MISMATCH',
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('points tsconfig.json at a block the applied source added, from the cached catalog', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    cacheCatalogText(join(dir, 'config'), WORKSPACE_ID, readFileSync(FIXTURE_CATALOG, 'utf8'))
    writeFileSync(join(dir, 'tsconfig.json'), `${TSCONFIG_MARKER}\n{}\n`)
    const stored = outcome()
    stored.data.files = { 'workflow.ts': `${ENTRY}// slack.sendMessage('Post', {})\n` }
    request.mockResolvedValue(stored)

    await apply('--dir', dir, '--yes')

    const [, ...json] = readFileSync(join(dir, 'tsconfig.json'), 'utf8').split('\n')
    expect(JSON.parse(json.join('\n')).include).toContain('.sim/sdk/blocks/slack_v2.d.ts')
  })

  it('never asks on a dry run, even at a terminal, and writes nothing', async () => {
    setTerminal(true)
    request.mockResolvedValue(outcome({ dry: true }))

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(dryRunFlags()).toEqual([true])
    expect(prompt.question).not.toHaveBeenCalled()
    expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(ENTRY)
  })

  it('neither reads nor rewrites the workspace types on a dry run', async () => {
    mkdirSync(join(dir, '.sim/sdk'), { recursive: true })
    writeFileSync(join(dir, WORKSPACE_TYPES_FILE), '// types the last get wrote\n')
    writeFileSync(join(dir, '.sim/sdk/workspace.manifest.json'), '{}\n')
    request.mockResolvedValue(outcome({ dry: true }))

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(request.mock.calls.map((call) => call[0])).not.toContainEqual(
      expect.stringContaining('/source/resources')
    )
    expect(readFileSync(join(dir, WORKSPACE_TYPES_FILE), 'utf8')).toBe(
      '// types the last get wrote\n'
    )
  })

  it('neither reads nor rewrites the workspace types on a plan', async () => {
    setTerminal(false)
    mkdirSync(join(dir, '.sim/sdk'), { recursive: true })
    writeFileSync(join(dir, WORKSPACE_TYPES_FILE), '// types the last get wrote\n')
    writeFileSync(join(dir, '.sim/sdk/workspace.manifest.json'), '{}\n')
    request.mockResolvedValue(outcome({ dry: true }))

    await apply(WORKFLOW_ID, '--dir', dir)

    expect(dryRunFlags()).toEqual([true])
    expect(request.mock.calls.map((call) => call[0])).not.toContainEqual(
      expect.stringContaining('/source/resources')
    )
    expect(readFileSync(join(dir, WORKSPACE_TYPES_FILE), 'utf8')).toBe(
      '// types the last get wrote\n'
    )
  })

  it('at a terminal, shows the dry run and applies once the person confirms', async () => {
    setTerminal(true)
    request.mockImplementation(async (_path: string, options: { query?: { dry?: boolean } }) =>
      outcome({ dry: options.query?.dry === true })
    )
    prompt.question.mockResolvedValue('y')

    await apply(WORKFLOW_ID, '--dir', dir)

    expect(dryRunFlags()).toEqual([true, false])
    expect(prompt.question).toHaveBeenCalledTimes(1)
    expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(`${ENTRY}// stored\n`)
    // Refused at admission, a 429 left nothing written, so the client may resend either request.
    expect(request.mock.calls.map((call) => call[1].retryRateLimited)).toEqual([true, true])
  })

  it('at a terminal, applies nothing when the person declines', async () => {
    setTerminal(true)
    request.mockResolvedValue(outcome({ dry: true }))
    prompt.question.mockResolvedValue('n')

    await expect(apply(WORKFLOW_ID, '--dir', dir)).rejects.toThrow('Nothing was applied')

    expect(dryRunFlags()).toEqual([true])
    expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(ENTRY)
  })

  it.each([
    [
      'Node closes the prompt',
      () => {
        queueMicrotask(() => prompt.open?.emit('close'))
        return new Promise(() => {})
      },
    ],
    [
      'Bun aborts the question',
      async () => {
        throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      },
    ],
  ])(
    'at a terminal, applies nothing when input ends at the prompt (%s)',
    async (_runtime, answer) => {
      setTerminal(true)
      request.mockResolvedValue(outcome({ dry: true }))
      prompt.question.mockImplementation(answer)

      await expect(apply(WORKFLOW_ID, '--dir', dir)).rejects.toMatchObject({
        code: 'CANCELLED',
        exitCode: 1,
        message: 'Nothing was applied.',
      })

      expect(dryRunFlags()).toEqual([true])
      expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(ENTRY)
    }
  )

  it.each([
    [
      'table',
      'The workflow source has 1 error(s); nothing was written. Each finding is printed above.',
    ],
    ['json', 'The workflow source has 1 error(s); nothing was written. See details.diagnostics.'],
  ] as const)('names where the findings of a refusal are in %s output', async (output, message) => {
    contextMockState.output = output
    setTerminal(false)
    request.mockRejectedValue(
      new SimApiError(
        'The workflow source has 1 error(s); nothing was written. See details.diagnostics.',
        400,
        'BAD_REQUEST',
        {
          code: 'SOURCE_REJECTED',
          diagnostics: [
            {
              code: 'E_PARSE',
              severity: 'error',
              message: 'Unexpected token.',
              file: 'workflow.ts',
              line: 2,
              column: 1,
            },
          ],
        }
      )
    )

    await expect(apply(WORKFLOW_ID, '--dir', dir, '--yes')).rejects.toMatchObject({ message })
  })

  it('at a terminal, does not ask when the dry run already found errors', async () => {
    setTerminal(true)
    request.mockResolvedValue(
      outcome({
        dry: true,
        diagnostics: [
          { code: 'E_UNKNOWN_PARAM', severity: 'error', message: 'Slack has no param x.' },
        ],
      })
    )

    await apply(WORKFLOW_ID, '--dir', dir)

    expect(prompt.question).not.toHaveBeenCalled()
    expect(dryRunFlags()).toEqual([true])
    expect(process.exitCode).toBe(1)
  })

  it('exits 7 when a dry run finds the source over a size limit', async () => {
    setTerminal(false)
    request.mockResolvedValue(
      outcome({
        dry: true,
        diagnostics: [
          { code: 'E_LIMIT_EXCEEDED', severity: 'error', message: 'workflow.ts is too large.' },
        ],
      })
    )

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(process.exitCode).toBe(7)
  })

  it.each([
    [['E_APPLY_LOCKED'], 6],
    [['E_LIMIT_EXCEEDED', 'E_APPLY_STALE'], 5],
    [['E_LIMIT_EXCEEDED', 'E_APPLY_LOCKED'], 6],
  ])('exits a dry run refused with %j as the workspace apply does', async (codes, exitCode) => {
    setTerminal(false)
    request.mockResolvedValue(
      outcome({
        dry: true,
        diagnostics: codes.map((code) => ({ code, severity: 'error', message: code })),
      })
    )

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(process.exitCode).toBe(exitCode)
  })

  it('names each modified block and its changed fields in the result and the preview', async () => {
    setTerminal(true)
    const modified = outcome({ dry: true })
    modified.data.diff.blocks.added = []
    modified.data.diff.blocks.modified = [{ id: 'b-2', key: 'eachticket', fields: ['subflow'] }]
    request.mockResolvedValue(modified)
    prompt.question.mockResolvedValue('n')

    await apply(WORKFLOW_ID, '--dir', dir).catch(() => {})
    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(stderrLines().some((line) => line.includes('Modified: eachticket (subflow)'))).toBe(true)
    const printed = vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? ''
    expect(JSON.parse(printed)).toMatchObject({
      blocksModified: 1,
      modified: ['eachticket (subflow)'],
    })
  })

  it('names each added and removed block with its type in the result and the preview', async () => {
    setTerminal(true)
    const changed = outcome({ dry: true })
    changed.data.diff.blocks.added = [{ id: 'b-3', key: 'bang', type: 'function' }]
    changed.data.diff.blocks.removed = [{ id: 'b-2', key: 'boom', type: 'function' }]
    request.mockResolvedValue(changed)
    prompt.question.mockResolvedValue('n')

    await apply(WORKFLOW_ID, '--dir', dir).catch(() => {})
    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(stderrLines().some((line) => line.includes('Added: bang (function)'))).toBe(true)
    expect(stderrLines().some((line) => line.includes('Removed: boom (function)'))).toBe(true)
    const printed = vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? ''
    expect(JSON.parse(printed)).toMatchObject({
      added: ['bang (function)'],
      removed: ['boom (function)'],
    })
  })

  it('names each changed variable in the result and the preview', async () => {
    setTerminal(true)
    const changed = outcome({ dry: true })
    changed.data.diff.variables = {
      added: ['retries'],
      removed: [],
      renamed: [],
      modified: ['threshold'],
    }
    request.mockResolvedValue(changed)
    prompt.question.mockResolvedValue('n')

    await apply(WORKFLOW_ID, '--dir', dir).catch(() => {})
    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(
      stderrLines().some((line) => line.includes('Variables: added retries; modified threshold'))
    ).toBe(true)
    const printed = vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? ''
    expect(JSON.parse(printed)).toMatchObject({
      variables: { added: ['retries'], removed: [], modified: ['threshold'] },
    })
  })

  it('prints the modified blocks readably in text output', async () => {
    contextMockState.output = 'text'
    const modified = outcome({ dry: true })
    modified.data.diff.blocks.modified = [{ id: 'b-2', key: 'eachticket', fields: ['subflow'] }]
    request.mockResolvedValue(modified)

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    const lines = vi.mocked(console.log).mock.calls.map((call) => call.join(' '))
    expect(lines.find((line) => line.startsWith('modified\t'))).toBe(
      'modified\teachticket (subflow)'
    )
  })

  it('prints no workflow id for a create dry run, since nothing was stored under it', async () => {
    setTerminal(false)
    rmSync(join(dir, '.sim/base.json'))
    request.mockResolvedValue(outcome({ dry: true }))

    await program().parseAsync([
      'node',
      'sim',
      'workflows',
      'source',
      'create',
      '--dir',
      dir,
      '--dry',
    ])

    const printed = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? '{}')
    expect(printed).toMatchObject({
      dry: true,
      created: [{ kind: 'workflow' }, { kind: 'block', key: 'start' }],
    })
    expect(printed).not.toHaveProperty('workflowId')
    expect(JSON.stringify(printed.created)).not.toContain('"id"')
  })

  it('hides autolayout infos unless --verbose, folds infos into one line per code and keeps frames on warnings', async () => {
    setTerminal(false)
    contextMockState.output = 'text'
    const layout = (key: string, line: number) => ({
      code: 'I_MAT_NEEDS_LAYOUT',
      severity: 'info',
      message: `Block "${key}" has no stored or lock position; it is placed by autolayout`,
      file: 'workflow.ts',
      line,
      column: 3,
      frame: `> ${line} |   const ${key} = agent(...)`,
    })
    const warning = {
      code: 'W_REQUIRED_MISSING',
      severity: 'warning',
      message: 'apiKey is required.',
      file: 'workflow.ts',
      line: 9,
      column: 5,
      frame: '> 9 |   apiKey: undefined',
    }
    request.mockResolvedValue(
      outcome({
        dry: true,
        diagnostics: [layout('a', 4), layout('b', 6), layout('c', 8), warning],
      })
    )

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')
    expect(stderrLines().filter((line) => line.includes('I_MAT_NEEDS_LAYOUT'))).toEqual([])
    vi.mocked(console.error).mockClear()

    await apply(WORKFLOW_ID, '--dir', dir, '--dry', '--verbose')

    const lines = stderrLines()
    const layoutLines = lines.filter((line) => line.includes('I_MAT_NEEDS_LAYOUT'))
    expect(layoutLines).toHaveLength(1)
    expect(layoutLines[0]).toContain('3 blocks')
    expect(layoutLines[0]).not.toContain('> 4 |')
    expect(
      lines.some((line) => line.includes('W_REQUIRED_MISSING') && line.includes('> 9 |'))
    ).toBe(true)
  })

  it('lists the lines the reprint changed in the files it sent, so the next edit need not reread them', async () => {
    setTerminal(false)
    writeFileSync(join(dir, 'workflow.ts'), ENTRY.replace("'W'", '"W"'))
    request.mockResolvedValue(outcome())

    await apply(WORKFLOW_ID, '--dir', dir, '--yes')

    expect(stdoutJson().rewrote).toEqual({
      'workflow.ts': [
        '@@ -2,1 +2,2 @@',
        '-export default workflow("W", () => {})',
        "+export default workflow('W', () => {})",
        '+// stored',
      ],
    })
  })

  it('lists no rewritten file when the reprint is what the directory sent, and none on a dry run', async () => {
    setTerminal(false)
    writeFileSync(join(dir, 'workflow.ts'), `${ENTRY}// stored\n`)
    request.mockResolvedValue(outcome())

    await apply(WORKFLOW_ID, '--dir', dir, '--yes')
    expect(stdoutJson().rewrote).toEqual({})

    vi.mocked(console.log).mockClear()
    request.mockResolvedValue(outcome({ dry: true }))
    await apply(WORKFLOW_ID, '--dir', dir, '--dry')
    expect(stdoutJson()).not.toHaveProperty('rewrote')
  })

  it('cuts a long rewrite and names the file to reread', async () => {
    setTerminal(false)
    const long = Array.from({ length: 100 }, (_, index) => `// line ${index}`).join('\n')
    request.mockResolvedValue({
      data: { ...outcome().data, files: { 'workflow.ts': `${ENTRY}${long}\n` } },
    })

    await apply(WORKFLOW_ID, '--dir', dir, '--yes')

    const lines = (stdoutJson().rewrote as Record<string, string[]>)['workflow.ts']
    expect(lines).toHaveLength(61)
    expect(lines.at(-1)).toBe('… 41 more diff lines: reread workflow.ts')
  })

  it('prints every note on a dry run, so a kept name or a dropped tool is never silent', async () => {
    setTerminal(false)
    contextMockState.output = 'text'
    const note = "The workflow name 'New' differs from the stored one and was not changed."
    request.mockResolvedValue(outcome({ dry: true, notes: [note] }))

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(stderrLines()).toContain(`note: ${note}`)
  })

  it('lists notes apart from warnings in the JSON result, and prints none on stderr', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true, notes: ['a kept name'] }))

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(stdoutJson()).toMatchObject({ warnings: 0, notes: ['a kept name'] })
    expect(stderrLines()).toEqual([])
  })

  it('at a terminal, prints the notes of the preview and of the applied write', async () => {
    setTerminal(true)
    contextMockState.output = 'text'
    request.mockImplementation(async (_path: string, options: { query?: { dry?: boolean } }) =>
      outcome({
        dry: options.query?.dry === true,
        notes: [options.query?.dry === true ? 'previewed note' : 'applied note'],
      })
    )
    prompt.question.mockResolvedValue('y')

    await apply(WORKFLOW_ID, '--dir', dir)

    expect(stderrLines()).toEqual(
      expect.arrayContaining(['note: previewed note', 'note: applied note'])
    )
  })

  it('at a terminal, never repeats on the write a hint the preview printed for the same code', async () => {
    setTerminal(true)
    contextMockState.output = 'text'
    const untyped = (line: number) => ({
      code: 'W_JSON_REF_UNTYPED',
      severity: 'warning',
      message: `Nothing declares the type of <score.result.n${line}>.`,
      file: 'workflow.ts',
      line,
      column: 7,
      hint: 'Leave it bare when it holds a number.',
    })
    request.mockImplementation(async (_path: string, options: { query?: { dry?: boolean } }) =>
      outcome({
        dry: options.query?.dry === true,
        diagnostics: options.query?.dry === true ? [untyped(4)] : [untyped(4), untyped(9)],
      })
    )
    prompt.question.mockResolvedValue('y')

    await apply(WORKFLOW_ID, '--dir', dir)

    const printed = stderrLines().join('\n')
    expect(printed).toContain('workflow.ts:9:7 warning W_JSON_REF_UNTYPED')
    expect(printed.split('hint: Leave it bare when it holds a number.')).toHaveLength(2)
  })

  it('at a terminal, prints a warning and a note the preview showed once, not again on the write', async () => {
    setTerminal(true)
    contextMockState.output = 'text'
    const warning = {
      code: 'W_REQUIRED_MISSING',
      severity: 'warning',
      message: 'apiKey is required.',
      file: 'workflow.ts',
      line: 9,
      column: 5,
    }
    request.mockImplementation(async (_path: string, options: { query?: { dry?: boolean } }) =>
      outcome({
        dry: options.query?.dry === true,
        diagnostics: [warning],
        notes: ['kept note'],
      })
    )
    prompt.question.mockResolvedValue('y')

    await apply(WORKFLOW_ID, '--dir', dir)

    const lines = stderrLines()
    expect(lines.filter((line) => line.includes('W_REQUIRED_MISSING'))).toHaveLength(1)
    expect(lines.filter((line) => line === 'note: kept note')).toHaveLength(1)
  })

  const STALE = {
    code: 'E_APPLY_STALE',
    severity: 'error',
    message: 'The workflow changed since this directory was read.',
  }

  it('puts each finding of a dry run in the JSON on stdout', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true, diagnostics: [STALE] }))

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(stdoutJson()).toMatchObject({
      errors: 1,
      diagnostics: [{ code: 'E_APPLY_STALE', severity: 'error', message: STALE.message }],
    })
  })

  describe('findings and results an agent reads', () => {
    const untyped = (line: number) => ({
      code: 'W_JSON_REF_UNTYPED',
      severity: 'warning',
      message: `Nothing declares the type of <score.result.n${line}>.`,
      file: 'workflow.ts',
      line,
      column: 7,
      frame: `> ${line} |   n: score.result.n${line},`,
      hint: 'Leave it bare when it holds a number.',
    })
    const layout = {
      code: 'I_MAT_NEEDS_LAYOUT',
      severity: 'info',
      message: 'Block "start" is placed by autolayout',
      file: 'workflow.ts',
      line: 3,
      column: 3,
    }

    it('in a display format, prints each error with only its marked lines and a hint once per code', async () => {
      setTerminal(false)
      contextMockState.output = 'text'
      const unknown = (line: number) => ({
        code: 'E_UNKNOWN_PARAM',
        severity: 'error',
        message: `Function has no param bogus${line}.`,
        file: 'workflow.ts',
        line,
        column: 9,
        frame: [
          `  ${line - 1} |   const before = 1`,
          `> ${line} |   bogus${line}: 1,`,
          '    |   ^^^^^',
          `  ${line + 1} |   const after = 2`,
        ].join('\n'),
        hint: 'Run `sim workflows source params fn` for its params.',
      })
      request.mockResolvedValue(outcome({ dry: true, diagnostics: [unknown(4), unknown(7)] }))

      await apply(WORKFLOW_ID, '--dir', dir, '--dry').catch(() => {})

      const printed = stderrLines().join('\n')
      expect(printed).toContain(
        'workflow.ts:4:9 error E_UNKNOWN_PARAM: Function has no param bogus4.\n> 4 |   bogus4: 1,\n    |   ^^^^^'
      )
      expect(printed).toContain(
        'workflow.ts:7:9 error E_UNKNOWN_PARAM: Function has no param bogus7.\n> 7 |   bogus7: 1,'
      )
      expect(printed).not.toContain('const before')
      expect(printed.split('hint: Run `sim workflows source params fn`')).toHaveLength(2)
    })

    it('with --output json, prints findings only in the JSON on stdout, never as frames on stderr', async () => {
      setTerminal(false)
      request.mockResolvedValue(outcome({ dry: true, diagnostics: [untyped(4)] }))

      await apply(WORKFLOW_ID, '--dir', dir, '--dry')

      expect(stdoutJson()).toMatchObject({ diagnostics: [{ code: 'W_JSON_REF_UNTYPED' }] })
      expect(stderrLines().join('\n')).not.toContain('W_JSON_REF_UNTYPED')
    })

    it('leaves info findings out of the JSON unless --verbose', async () => {
      setTerminal(false)
      request.mockResolvedValue(outcome({ dry: true, diagnostics: [layout, untyped(4)] }))

      await apply(WORKFLOW_ID, '--dir', dir, '--dry')
      expect(stdoutJson().diagnostics).toEqual([expect.objectContaining({ severity: 'warning' })])

      vi.mocked(console.log).mockClear()
      await apply(WORKFLOW_ID, '--dir', dir, '--dry', '--verbose')
      expect(stdoutJson().diagnostics).toEqual([
        expect.objectContaining({ code: 'I_MAT_NEEDS_LAYOUT' }),
        expect.objectContaining({ code: 'W_JSON_REF_UNTYPED' }),
      ])
    })

    it('without --verbose, says the truncation marker leaves out the infos it hides too', async () => {
      setTerminal(false)
      const truncated = {
        code: 'I_FINDINGS_TRUNCATED',
        severity: 'info',
        message: 'There are 140 findings; 40 more are left out.',
      }
      request.mockResolvedValue(
        outcome({ dry: true, diagnostics: [layout, { ...layout, line: 4 }, truncated] })
      )

      await apply(WORKFLOW_ID, '--dir', dir, '--dry')

      expect(stdoutJson().diagnostics).toEqual([
        {
          ...truncated,
          message:
            'There are 140 findings; 40 more are left out. 2 info findings listed are hidden too; pass --verbose to see them.',
        },
      ])
    })

    it('in a display format, prints the first warning of a code whole and the rest on one line', async () => {
      setTerminal(false)
      contextMockState.output = 'text'
      request.mockResolvedValue(
        outcome({ dry: true, diagnostics: [4, 5, 6, 7].map((line) => untyped(line)) })
      )

      await apply(WORKFLOW_ID, '--dir', dir, '--dry')

      const lines = stderrLines()
      expect(lines.filter((line) => line.includes('> '))).toHaveLength(1)
      expect(lines).toContain(
        '  3 more W_JSON_REF_UNTYPED like it: workflow.ts:5:7 (Nothing declares the type of <score.result.n5>.), workflow.ts:6:7 (Nothing declares the type of <score.result.n6>.), workflow.ts:7:7 (Nothing declares the type of <score.result.n7>.)'
      )
    })

    it('in a display format, names each collapsed warning by location alone when they say the same', async () => {
      setTerminal(false)
      contextMockState.output = 'text'
      request.mockResolvedValue(
        outcome({
          dry: true,
          diagnostics: [4, 5].map((line) => ({ ...untyped(line), message: 'Same words.' })),
        })
      )

      await apply(WORKFLOW_ID, '--dir', dir, '--dry')

      expect(stderrLines()).toContain('  1 more W_JSON_REF_UNTYPED like it: workflow.ts:5:7')
    })

    it('with --output json and --verbose, keeps info findings in a refusal too', async () => {
      setTerminal(false)
      request.mockRejectedValue(
        new SimApiError('Refused. See details.diagnostics.', 422, 'SOURCE_REJECTED', {
          diagnostics: [layout, STALE],
        })
      )

      const refused = await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--verbose').then(
        () => null,
        (error: unknown) => error as SimApiError
      )

      expect(toRecord(refused?.details).diagnostics).toEqual([
        expect.objectContaining({ code: 'I_MAT_NEEDS_LAYOUT' }),
        expect.objectContaining({ code: 'E_APPLY_STALE' }),
      ])
    })

    it('lists the workflow and blocks a create made, with their ids', async () => {
      setTerminal(false)
      vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
      rmSync(join(dir, '.sim/base.json'))
      const catalog = JSON.parse(readFileSync(FIXTURE_CATALOG, 'utf8'))
      request.mockImplementation(async (path: string) => {
        if (path.endsWith('/workflows/source/catalog')) return { data: catalog }
        if (path.endsWith('/workflows/source/resources')) {
          return {
            data: {
              workspaceId: WORKSPACE_ID,
              tables: [],
              knowledgeBases: [],
              credentials: [],
              workflows: [],
              skills: [],
              customTools: [],
              mcpServers: [],
              env: [],
              truncated: false,
            },
          }
        }
        return outcome()
      })

      await program().parseAsync([
        'node',
        'sim',
        'workflows',
        'source',
        'create',
        '--dir',
        dir,
        '--yes',
      ])

      expect(stdoutJson()).toMatchObject({
        workflowId: WORKFLOW_ID,
        created: [
          { kind: 'workflow', id: WORKFLOW_ID },
          { kind: 'block', key: 'start', id: 'b-1' },
        ],
      })
    })

    it('names what an apply created on one line in a display format', async () => {
      setTerminal(false)
      contextMockState.output = 'text'
      request.mockResolvedValue(outcome())

      await apply(WORKFLOW_ID, '--dir', dir, '--yes')

      expect(vi.mocked(console.log).mock.calls.map((call) => call.join(' '))).toContain(
        'created\tblock start (b-1)'
      )
    })
  })

  describe('--deploy', () => {
    const DEPLOY_PATH = `/api/v2/workflows/${WORKFLOW_ID}/deploy`
    const deployed = {
      data: {
        id: WORKFLOW_ID,
        isDeployed: true,
        deployedAt: null,
        warnings: [],
        activeDeployment: {
          deploymentVersionId: 'dv-4',
          version: 4,
          deployedAt: '2026-11-20T00:00:00Z',
        } as { deploymentVersionId: string; version: number; deployedAt: string } | null,
        latestDeploymentAttempt: null,
        version: 4,
        lint: null,
      },
    }

    const STATUS_PATH = `/api/v2/workflows/${WORKFLOW_ID}/deployment`
    const HOOK_URL = 'https://sim.example/api/webhooks/trigger/abc'
    /** A deployment status serving one webhook from the block `b-hook`. */
    const liveStatus = {
      data: {
        ...deployed.data,
        needsRedeployment: false,
        isPublicApi: false,
        webhooks: [{ blockId: 'b-hook', provider: 'generic', url: HOOK_URL }],
      },
    }
    /** An apply whose stored lock binds `b-hook` as the block `leadin`, const `hook`. */
    const withHookLock = () => {
      const answer = outcome()
      answer.data.lock = {
        ...LOCK,
        blocks: { leadin: { id: 'b-hook', parent: null, ident: 'hook', order: 0 } },
      } as typeof LOCK
      return answer
    }

    it('names each webhook URL the deploy made live, by its block and const', async () => {
      setTerminal(false)
      request.mockImplementation(async (path: string) =>
        path === DEPLOY_PATH ? deployed : path === STATUS_PATH ? liveStatus : withHookLock()
      )

      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')

      expect(request.mock.calls.map((call) => call[0])).toEqual([
        APPLY_PATH,
        DEPLOY_PATH,
        STATUS_PATH,
      ])
      expect(stdoutJson()).toMatchObject({ urls: [{ block: 'leadin (hook)', url: HOOK_URL }] })

      vi.mocked(console.log).mockClear()
      contextMockState.output = 'text'
      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')
      expect(vi.mocked(console.log).mock.calls.map((call) => call.join(' '))).toContain(
        `urls\tleadin (hook) ${HOOK_URL}`
      )
    })

    describe('--run', () => {
      const RUN_PATH = `/api/v2/workflows/${WORKFLOW_ID}/execute`
      const runAnswer = (record: Record<string, unknown>) =>
        new Response(
          JSON.stringify({ data: { workflowId: WORKFLOW_ID, runId: 'run-1', ...record } }),
          {
            headers: { 'content-type': 'application/json' },
          }
        )
      const serveDeploy = () =>
        request.mockImplementation(async (path: string) =>
          path === DEPLOY_PATH ? deployed : path === STATUS_PATH ? liveStatus : outcome()
        )

      it('applies, dry-runs the saved draft with the input, then deploys, in one result', async () => {
        setTerminal(false)
        serveDeploy()
        contextMockFns.mockRequestRaw.mockResolvedValue(
          runAnswer({ status: 'completed', output: { tier: 'A' } })
        )

        await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{"email":"a@b.co"}', '--deploy')

        const [path, sent] = contextMockFns.mockRequestRaw.mock.calls[0]
        expect(path).toBe(RUN_PATH)
        expect(sent.body).toMatchObject({
          input: { email: 'a@b.co' },
          run: { source: 'draft', dry: true },
        })
        expect(request.mock.calls.map((call) => call[0])).toEqual([
          APPLY_PATH,
          DEPLOY_PATH,
          STATUS_PATH,
        ])
        const result = stdoutJson()
        expect(result).toMatchObject({
          applied: true,
          run: { runId: 'run-1', status: 'completed', output: { tier: 'A' } },
          live: 'version 4, serving (this deploy)',
        })
        expect(String(result.summary)).toContain('test run completed')
      })

      it('deploys nothing when the test run fails, exits 1, and keeps the saved draft', async () => {
        setTerminal(false)
        serveDeploy()
        contextMockFns.mockRequestRaw.mockResolvedValue(
          runAnswer({ status: 'failed', error: { message: 'score is not a number' } })
        )

        const failure = apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{}', '--deploy')

        await expect(failure).rejects.toThrow(
          /test run failed: score is not a number\. Nothing was deployed\./
        )
        expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])
        expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(`${ENTRY}// stored\n`)
        expect(stdoutJson()).toMatchObject({
          applied: true,
          run: { status: 'failed', error: 'score is not a number' },
          next: { command: `sim workflows source apply --dir ${dir} --run '{}' --deploy --yes` },
        })
      })

      it('maps an input the server refuses like a failed run: saved, nothing deployed, a runnable next', async () => {
        setTerminal(false)
        serveDeploy()
        const refusal =
          'workflow_input does not match trigger "Start" (email: Invalid input: expected string, received undefined)'
        contextMockFns.mockRequestRaw.mockRejectedValue(
          new SimApiError(refusal, 400, 'BAD_REQUEST')
        )

        const failure = apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{}', '--deploy')

        await expect(failure).rejects.toThrow(
          /^The apply was saved into .*, but the test run failed: the server refused it before it started: workflow_input does not match trigger "Start" .*\. Nothing was deployed\. Fix the --run input, then run `sim workflows source apply --dir .* --run '\{\}' --deploy --yes`\.$/
        )
        expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])
        expect(stdoutJson()).toMatchObject({
          applied: true,
          run: { status: 'failed', error: refusal },
          next: {
            command: `sim workflows source apply --dir ${dir} --run '{}' --deploy --yes`,
            reason: 'applies again and tests it with your fixed --run input',
          },
        })
      })

      it('says nothing changed when the source matched the draft and its test run fails', async () => {
        setTerminal(false)
        const unchanged = outcome()
        unchanged.data.applied = false
        unchanged.data.diff.noop = true
        request.mockResolvedValue(unchanged)
        contextMockFns.mockRequestRaw.mockResolvedValue(
          runAnswer({ status: 'failed', error: { message: 'score is not a number' } })
        )

        await expect(apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{}')).rejects.toThrow(
          /^Nothing changed: the draft already matched .*, and the test run failed: score is not a number\. Fix the source/
        )
      })

      it('says a source that changed only names, order or comments was saved, not that nothing changed', async () => {
        setTerminal(false)
        const renamed = outcome()
        renamed.data.applied = false
        renamed.data.wroteSourceMeta = true
        renamed.data.diff.noop = true
        request.mockResolvedValue(renamed)
        contextMockFns.mockRequestRaw.mockResolvedValue(
          runAnswer({ status: 'failed', error: { message: 'score is not a number' } })
        )

        await expect(apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{}')).rejects.toThrow(
          /^The apply was saved into .*, but the test run failed: score is not a number\. Fix the source/
        )
        expect(stdoutJson()).toMatchObject({
          summary: expect.stringMatching(
            /^saved \(names, order or comments only\): no graph changes;/
          ),
          applied: false,
          wroteSourceMeta: true,
        })
      })

      it("prints the run's side effects before the result, so the output still ends with it", async () => {
        setTerminal(false)
        contextMockState.output = 'table'
        serveDeploy()
        contextMockFns.mockRequestRaw.mockResolvedValue(
          runAnswer({
            status: 'completed',
            output: {},
            sideEffects: {
              stubbed: [{ blockId: 'b-1', block: 'Send', tool: 'slack_message', count: 1 }],
              allowed: [],
              unchecked: [],
            },
          })
        )
        const printed: Array<{ to: 'stdout' | 'stderr'; text: string }> = []
        vi.mocked(console.log).mockImplementation((...line: unknown[]) => {
          printed.push({ to: 'stdout', text: line.join(' ') })
        })
        vi.mocked(process.stderr.write).mockImplementation((chunk: unknown) => {
          printed.push({ to: 'stderr', text: String(chunk) })
          return true
        })

        await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{}')

        const sideEffects = printed.findIndex((entry) => entry.text.includes('slack_message'))
        const result = printed.findIndex((entry) => entry.to === 'stdout')
        expect(sideEffects).toBeGreaterThanOrEqual(0)
        expect(sideEffects).toBeLessThan(result)
        expect(printed.at(-1)?.to).toBe('stdout')
      })

      describe('in a workflow with an API and a webhook trigger', () => {
        /** An apply whose stored lock binds an API trigger `api` and a webhook `shopWebhook`. */
        const twoTriggers = () => {
          const answer = outcome()
          answer.data.lock = {
            ...LOCK,
            blocks: {
              api: { id: 'b-api', parent: null, ident: 'api', order: 0 },
              shopwebhook: { id: 'b-hook', parent: null, ident: 'shopWebhook', order: 1 },
            },
          } as typeof LOCK
          return answer
        }
        const serveTwoTriggers = () =>
          request.mockImplementation(async (path: string) =>
            path === DEPLOY_PATH ? deployed : path === STATUS_PATH ? liveStatus : twoTriggers()
          )
        const several =
          'This workflow has multiple runnable triggers. Choose one with run.entry.blockId, by its id or name: b-api (API), b-hook (Shop Webhook).'

        it('names each trigger and the corrected command when a --run names none', async () => {
          setTerminal(false)
          serveTwoTriggers()
          contextMockFns.mockRequestRaw.mockRejectedValue(
            new SimApiError(several, 400, 'BAD_REQUEST')
          )

          const failure = apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{"x":1}', '--deploy')

          await expect(failure).rejects.toThrow(
            /more than one trigger.*--run 'api=\{"x":1\}'.*shopWebhook=/
          )
          expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])
          expect(stdoutJson()).toMatchObject({
            next: {
              command: `sim workflows source apply --dir ${dir} --run 'api={"x":1}' --deploy --yes`,
            },
          })
        })

        it('enters each --run through the trigger it names, reports every run, then deploys', async () => {
          setTerminal(false)
          serveTwoTriggers()
          contextMockFns.mockRequestRaw
            .mockResolvedValueOnce(runAnswer({ status: 'completed', output: { source: 'api' } }))
            .mockResolvedValueOnce(runAnswer({ status: 'completed', output: { written: 0 } }))

          await apply(
            WORKFLOW_ID,
            '--dir',
            dir,
            '--yes',
            '--run',
            'api={"orderId":"O-1"}',
            '--run',
            'shopWebhook={"event":"ping","data":{}}',
            '--deploy'
          )

          const sent = contextMockFns.mockRequestRaw.mock.calls.map(([, request]) => request.body)
          expect(sent).toEqual([
            expect.objectContaining({
              input: { orderId: 'O-1' },
              run: { source: 'draft', dry: true, entry: { type: 'trigger', blockId: 'b-api' } },
            }),
            expect.objectContaining({
              input: { event: 'ping', data: {} },
              run: { source: 'draft', dry: true, entry: { type: 'trigger', blockId: 'b-hook' } },
            }),
          ])
          const result = stdoutJson()
          expect(result).toMatchObject({
            runs: [
              { trigger: 'api', status: 'completed', output: { source: 'api' } },
              { trigger: 'shopWebhook', status: 'completed', output: { written: 0 } },
            ],
            live: 'version 4, serving (this deploy)',
          })
          expect(String(result.summary)).toContain('2 test runs completed')
        })

        it('enters a --run through a trigger named by its block id, a UUID', async () => {
          setTerminal(false)
          const hookId = '5f0c2b1e-8a4d-4c3b-9e2f-1a2b3c4d5e6f'
          request.mockImplementation(async (path: string) => {
            if (path === DEPLOY_PATH) return deployed
            if (path === STATUS_PATH) return liveStatus
            const answer = twoTriggers()
            answer.data.lock = {
              ...LOCK,
              blocks: {
                api: { id: 'b-api', parent: null, ident: 'api', order: 0 },
                shopwebhook: { id: hookId, parent: null, ident: 'shopWebhook', order: 1 },
              },
            } as typeof LOCK
            return answer
          })
          contextMockFns.mockRequestRaw.mockResolvedValueOnce(
            runAnswer({ status: 'completed', output: {} })
          )

          await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', `${hookId}={"event":"ping"}`)

          expect(contextMockFns.mockRequestRaw.mock.calls[0][1].body).toMatchObject({
            input: { event: 'ping' },
            run: { entry: { type: 'trigger', blockId: hookId } },
          })
        })

        it('enters a --run through a trigger named by a block key a plain name cannot be, like a collision suffix', async () => {
          setTerminal(false)
          request.mockImplementation(async (path: string) => {
            if (path === DEPLOY_PATH) return deployed
            if (path === STATUS_PATH) return liveStatus
            const answer = twoTriggers()
            answer.data.lock = {
              ...LOCK,
              blocks: {
                api: { id: 'b-api', parent: null, ident: 'api', order: 0 },
                'shopwebhook~2': { id: 'b-hook', parent: null, ident: 'shopWebhook2', order: 1 },
              },
            } as typeof LOCK
            return answer
          })
          contextMockFns.mockRequestRaw.mockResolvedValueOnce(
            runAnswer({ status: 'completed', output: {} })
          )

          await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', 'shopwebhook~2={"event":"ping"}')

          expect(contextMockFns.mockRequestRaw.mock.calls[0][1].body).toMatchObject({
            input: { event: 'ping' },
            run: { entry: { type: 'trigger', blockId: 'b-hook' } },
          })
        })

        it('names a runnable trigger, not the refused block, when a --run names a block that is no trigger', async () => {
          setTerminal(false)
          serveTwoTriggers()
          contextMockFns.mockRequestRaw.mockRejectedValue(
            new SimApiError(
              'run.entry.blockId "b-hook" is not a runnable trigger in the saved workflow. Valid triggers: b-api (API).',
              400,
              'BAD_REQUEST'
            )
          )

          const failure = apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', 'shopWebhook={"x":1}')

          await expect(failure).rejects.toThrow(
            /shopWebhook is not a trigger.*name one of api before/
          )
          expect(stdoutJson()).toMatchObject({
            next: { command: `sim workflows source apply --dir ${dir} --run 'api={"x":1}' --yes` },
          })
        })

        it('resends a rate-limited --run, and reports one still limited as a failed run of the saved apply', async () => {
          setTerminal(false)
          serveTwoTriggers()
          contextMockFns.mockRequestRaw
            .mockResolvedValueOnce(runAnswer({ status: 'completed', output: { source: 'api' } }))
            .mockRejectedValueOnce(
              new SimApiError(
                'API rate limit exceeded (still limited after 6 retries). Nothing more was sent; wait a minute, then run the command again.',
                429,
                'RATE_LIMITED',
                undefined,
                9
              )
            )

          const error = await apply(
            WORKFLOW_ID,
            '--dir',
            dir,
            '--yes',
            '--run',
            'api={}',
            '--run',
            'shopWebhook={}',
            '--deploy'
          ).catch((caught: unknown) => caught)

          expect(error).toBeInstanceOf(SimApiError)
          expect((error as SimApiError).exitCode).toBe(1)
          expect((error as Error).message).toMatch(
            /^The apply was saved into .*, but the test run shopWebhook failed: the server rate limited it before it started \(HTTP 429\)\. Nothing was deployed\. Wait a minute, then run `sim workflows source apply --dir .* --run 'api=\{\}' --run 'shopWebhook=\{\}' --deploy --yes`\.$/
          )
          expect(
            contextMockFns.mockRequestRaw.mock.calls.map(([, sent]) => sent.retryRateLimited)
          ).toEqual([true, true])
          expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])
          const result = stdoutJson()
          expect(result).toMatchObject({
            runs: [
              { trigger: 'api', status: 'completed' },
              { trigger: 'shopWebhook', status: 'failed', rateLimited: true },
            ],
            next: { reason: 'runs the tests again once the rate limit allows' },
          })
          expect(result).not.toHaveProperty('runs.0.rateLimited')
          expect(String(result.summary)).toContain('shopWebhook failed')
        })

        it('keeps the runs that finished when a later --run cannot be sent', async () => {
          setTerminal(false)
          serveTwoTriggers()
          contextMockFns.mockRequestRaw
            .mockResolvedValueOnce(runAnswer({ status: 'completed', output: { source: 'api' } }))
            .mockRejectedValueOnce(new SimApiError('Internal error', 500, 'INTERNAL'))

          const failure = apply(
            WORKFLOW_ID,
            '--dir',
            dir,
            '--yes',
            '--run',
            'api={}',
            '--run',
            'shopWebhook={}'
          )

          await expect(failure).rejects.toThrow(/Internal error/)
          expect(stdoutJson()).toMatchObject({
            run: { trigger: 'api', status: 'completed', output: { source: 'api' } },
          })
        })

        it('runs every --run, and deploys nothing when one fails', async () => {
          setTerminal(false)
          serveTwoTriggers()
          contextMockFns.mockRequestRaw
            .mockResolvedValueOnce(
              runAnswer({ status: 'failed', error: { message: 'status is not a string' } })
            )
            .mockResolvedValueOnce(runAnswer({ status: 'completed', output: {} }))

          const failure = apply(
            WORKFLOW_ID,
            '--dir',
            dir,
            '--yes',
            '--run',
            'api={}',
            '--run',
            'shopWebhook={}',
            '--deploy'
          )

          await expect(failure).rejects.toThrow(
            /the test run api failed: status is not a string\. Nothing was deployed\./
          )
          expect(contextMockFns.mockRequestRaw).toHaveBeenCalledTimes(2)
          expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])
          expect(stdoutJson()).toMatchObject({
            runs: [
              { trigger: 'api', status: 'failed' },
              { trigger: 'shopWebhook', status: 'completed' },
            ],
            next: {
              command: `sim workflows source apply --dir ${dir} --run 'api={}' --run 'shopWebhook={}' --deploy --yes`,
            },
          })
        })
      })

      it('refuses beside --dry, before sending anything', async () => {
        await expect(apply(WORKFLOW_ID, '--dir', dir, '--dry', '--run', '{}')).rejects.toThrow(
          /--run test-runs what the write saves, and --dry saves nothing/
        )
        expect(request).not.toHaveBeenCalled()
        expect(contextMockFns.mockRequestRaw).not.toHaveBeenCalled()
      })

      it('refuses an input that is not JSON before saving anything', async () => {
        setTerminal(false)
        serveDeploy()

        const failure = apply(WORKFLOW_ID, '--dir', dir, '--yes', '--run', '{bad', '--deploy')

        await expect(failure).rejects.toThrow(/--run: its input is not JSON. Nothing was saved./)
        expect(request).not.toHaveBeenCalled()
        expect(contextMockFns.mockRequestRaw).not.toHaveBeenCalled()
      })
    })

    it('deploys through the deploy operation once the apply is saved', async () => {
      setTerminal(false)
      request.mockImplementation(async (path: string) =>
        path === DEPLOY_PATH ? deployed : path === STATUS_PATH ? liveStatus : outcome()
      )

      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')

      expect(request.mock.calls.map((call) => call[0])).toEqual([
        APPLY_PATH,
        DEPLOY_PATH,
        STATUS_PATH,
      ])
      // The deploy names the draft the apply stored, so an edit made since is never published.
      expect(request.mock.calls[1][1].body).toEqual({
        expectedDraftFingerprint: outcome().data.base.fingerprint,
      })
      expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(`${ENTRY}// stored\n`)
      expect(stdoutJson()).toMatchObject({
        applied: true,
        deployed: { version: 4, isDeployed: true },
        needsRedeployment: false,
      })
    })

    it('deploys no new version when a no-op apply leaves the live version matching the draft', async () => {
      setTerminal(false)
      const noop = outcome()
      noop.data.applied = false
      noop.data.diff.noop = true
      noop.data.needsRedeployment = false
      let attempt: Record<string, unknown> | null = null
      const status = (isDeployed: boolean) => ({
        data: {
          ...deployed.data,
          isDeployed,
          needsRedeployment: false,
          isPublicApi: false,
          webhooks: [],
          activeDeployment: isDeployed
            ? { deploymentVersionId: 'dv-7', version: 7, deployedAt: '2026-11-20T00:00:00Z' }
            : null,
          latestDeploymentAttempt: attempt,
        },
      })
      let live = true
      request.mockImplementation(async (path: string) =>
        path === STATUS_PATH ? status(live) : path === DEPLOY_PATH ? deployed : noop
      )

      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')

      expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH, STATUS_PATH])
      expect(stdoutJson()).toMatchObject({
        deployed: { version: 7, isDeployed: true },
        needsRedeployment: false,
      })

      // A workflow never deployed is deployed, no-op or not.
      live = false
      request.mockClear()
      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')
      expect(request.mock.calls.map((call) => call[0])).toEqual([
        APPLY_PATH,
        STATUS_PATH,
        DEPLOY_PATH,
        STATUS_PATH,
      ])

      // A version still activating is about to replace the one that matches: the draft is deployed.
      live = true
      attempt = {
        id: 'op-5',
        deploymentVersionId: 'dv-5',
        version: 5,
        action: 'rollback',
        status: 'activating',
        isCurrent: true,
        readiness: { webhooks: 'pending', schedules: 'ready', mcp: 'ready' },
        requestedAt: '2026-11-20T00:00:00Z',
      }
      request.mockClear()
      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')
      expect(request.mock.calls.map((call) => call[0])).toEqual([
        APPLY_PATH,
        STATUS_PATH,
        DEPLOY_PATH,
        STATUS_PATH,
      ])
    })

    it('without --deploy, names the pinned deploy when the deployed workflow now differs, and the tested one in its reason', async () => {
      setTerminal(false)
      request.mockResolvedValue(outcome())

      await apply(WORKFLOW_ID, '--dir', dir, '--yes')

      expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])
      const result = stdoutJson()
      // `next.command` runs as printed: no placeholder an agent would have to fill in.
      expect(result).toMatchObject({
        needsRedeployment: true,
        next: { command: `sim workflows deploy ${WORKFLOW_ID} --expected-draft-fingerprint sf1:b` },
      })
      expect(toRecord(result.next).reason).toContain(
        `\`sim workflows source apply --dir ${dir} --yes --run '{…}' --deploy\` tests and deploys it in one step`
      )
    })

    it('inside Mothership, names the test run through sim_cli, never --run or --deploy, in the reason', async () => {
      setTerminal(false)
      vi.stubEnv('SIM_CLI_HOST', 'mothership')
      request.mockResolvedValue(outcome())

      await apply(WORKFLOW_ID, '--dir', dir, '--yes')

      const reason = String(toRecord(stdoutJson().next).reason)
      expect(reason).toContain(`sim_cli (\`workflows run ${WORKFLOW_ID} --dry`)
      expect(reason).not.toMatch(/--run|--deploy/)
    })

    it.each([
      [null, false, 'not deployed'],
      [3, false, 'version 3, matches the draft'],
      [3, true, 'version 3, draft has undeployed changes'],
    ])(
      'without --deploy, a workflow live at %s (draft differs: %s) reads as %s',
      async (deployedVersion, needsRedeployment, live) => {
        setTerminal(false)
        const answer = outcome()
        answer.data.deployedVersion = deployedVersion
        answer.data.needsRedeployment = needsRedeployment
        request.mockResolvedValue(answer)

        await apply(WORKFLOW_ID, '--dir', dir, '--yes')

        expect(stdoutJson()).toMatchObject({ live, deployedVersion, needsRedeployment })
        vi.mocked(console.log).mockClear()
        contextMockState.output = 'text'
        await apply(WORKFLOW_ID, '--dir', dir, '--yes')
        const lines = vi.mocked(console.log).mock.calls.map((call) => call.join(' '))
        expect(lines[0]).toMatch(new RegExp(`^summary\tapplied: .*; live: ${escapeRegExp(live)}$`))
        expect(lines).toContain(`live\t${live}`)
      }
    )

    it('prints no live line against a server that does not report deployedVersion', async () => {
      setTerminal(false)
      const answer = outcome()
      answer.data.needsRedeployment = false
      Reflect.deleteProperty(answer.data, 'deployedVersion')
      request.mockResolvedValue(answer)
      contextMockState.output = 'text'

      await apply(WORKFLOW_ID, '--dir', dir, '--yes')

      const lines = vi.mocked(console.log).mock.calls.map((call) => call.join(' '))
      expect(lines.some((line) => line.startsWith('live\t'))).toBe(false)
      expect(lines.join('\n')).not.toContain('undefined')
    })

    it('says the version it deployed is still activating, not that it is live', async () => {
      setTerminal(false)
      const activating = {
        data: {
          ...deployed.data,
          activeDeployment: {
            deploymentVersionId: 'dv-3',
            version: 3,
            deployedAt: '2026-11-20T00:00:00Z',
          },
          latestDeploymentAttempt: {
            id: 'op-4',
            deploymentVersionId: 'dv-4',
            version: 4,
            action: 'deploy',
            status: 'activating',
            isCurrent: true,
            readiness: { webhooks: 'pending', schedules: 'ready', mcp: 'ready' },
            requestedAt: '2026-11-20T00:00:00Z',
          },
        },
      }
      /** The status the server reports meanwhile: version 3 serves, the draft's version 4 activates. */
      const pending = { data: { ...liveStatus.data, ...activating.data, needsRedeployment: false } }
      request.mockImplementation(async (path: string) =>
        path === DEPLOY_PATH ? activating : path === STATUS_PATH ? pending : outcome()
      )

      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')

      expect(stdoutJson()).toMatchObject({
        live: 'version 3 still serving; version 4 activating',
        deployedVersion: 3,
        // As the deployment status reports it, false while the draft's version 4 activates: only
        // `live` says it is not live yet.
        needsRedeployment: false,
        next: { command: `sim workflows deployment status ${WORKFLOW_ID}` },
      })

      vi.mocked(console.log).mockClear()
      contextMockState.output = 'text'
      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')
      const lines = vi.mocked(console.log).mock.calls.map((call) => call.join(' '))
      expect(lines[0]).toMatch(/; live: version 3 still serving; version 4 activating$/)
      expect(lines.slice(-2)).toEqual([
        'live\tversion 3 still serving; version 4 activating',
        `next\tsim workflows deployment status ${WORKFLOW_ID}  # shows when version 4 is live`,
      ])
      // The admitted version is never printed as if it were deployed.
      expect(lines.some((line) => line.startsWith('deployed\t'))).toBe(false)
    })

    it('deploys nothing after a refused apply, and refuses beside --dry', async () => {
      setTerminal(false)
      request.mockResolvedValue(outcome({ diagnostics: [STALE] }))

      await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy')
      expect(request.mock.calls.map((call) => call[0])).toEqual([APPLY_PATH])

      request.mockClear()
      await expect(apply(WORKFLOW_ID, '--dir', dir, '--dry', '--deploy')).rejects.toThrow(
        /--dry saves nothing/
      )
      expect(request).not.toHaveBeenCalled()
    })

    it('after a deploy refused because the draft changed since, names the read of the change, not the same deploy', async () => {
      setTerminal(false)
      request.mockImplementation(async (path: string) => {
        if (path === DEPLOY_PATH) {
          throw new SimApiError(
            'The workflow draft changed since it was applied, so it was not deployed. Read it again to review the change, then deploy.',
            409,
            'CONFLICT'
          )
        }
        return outcome()
      })

      const error = await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy').catch(
        (caught: unknown) => caught
      )

      expect(error).toMatchObject({ status: 409, code: 'CONFLICT' })
      const message = (error as Error).message
      expect(message).toContain(`The apply was saved into ${dir}`)
      expect(message).toContain(`sim workflows source status --dir ${dir}`)
      expect(message).toContain(`sim workflows source get ${WORKFLOW_ID} --dir <fresh dir>`)
      expect(message).not.toContain('--expected-draft-fingerprint')
    })

    it('keeps the pinned deploy for a conflict other than a changed draft', async () => {
      setTerminal(false)
      request.mockImplementation(async (path: string) => {
        if (path === DEPLOY_PATH) {
          throw new SimApiError('Webhook path /hooks/orders is already in use.', 409, 'CONFLICT')
        }
        return outcome()
      })

      const error = await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy').catch(
        (caught: unknown) => caught
      )

      expect((error as Error).message).toContain(
        `Fix that, then run \`sim workflows deploy ${WORKFLOW_ID} --expected-draft-fingerprint sf1:b\``
      )
    })

    it('says the apply was saved when the deploy after it fails', async () => {
      setTerminal(false)
      request.mockImplementation(async (path: string) => {
        if (path === DEPLOY_PATH) throw new SimApiError('Forbidden', 403, 'FORBIDDEN')
        return outcome()
      })

      const error = await apply(WORKFLOW_ID, '--dir', dir, '--yes', '--deploy').catch(
        (caught: unknown) => caught
      )

      expect(error).toMatchObject({ status: 403, code: 'FORBIDDEN' })
      expect((error as Error).message).toContain(`The apply was saved into ${dir}`)
      expect((error as Error).message).toContain(
        `sim workflows deploy ${WORKFLOW_ID} --expected-draft-fingerprint sf1:b`
      )
      expect(readFileSync(join(dir, 'workflow.ts'), 'utf8')).toBe(`${ENTRY}// stored\n`)
      // The saved write's result still prints, before the deploy's failure.
      expect(stdoutJson()).toMatchObject({ workflowId: WORKFLOW_ID, applied: true })
    })
  })

  it('names the fresh get to redo the edit in when the apply is refused as stale', async () => {
    setTerminal(false)
    request.mockRejectedValue(
      new SimApiError(
        'Workflow "W" changed since this source was read. Get the source again, reapply your edit and retry.',
        409,
        'CONFLICT',
        { code: 'SOURCE_STALE', currentFingerprint: 'sf1:z' }
      )
    )

    const error = await apply(WORKFLOW_ID, '--dir', dir, '--yes').catch((caught: unknown) => caught)

    const command = `sim workflows source get ${WORKFLOW_ID} --dir <fresh dir>`
    expect(error).toMatchObject({
      exitCode: 5,
      details: { code: 'SOURCE_STALE', next: { command } },
    })
    expect((error as Error).message).toContain(`Next: \`${command}\``)
  })

  it('refuses a source over the total size limit before sending it, naming its size', async () => {
    setTerminal(false)
    writeFileSync(join(dir, 'workflow.ts'), `${ENTRY}//${'x'.repeat(4_000_000)}\n`)

    const error = await apply(WORKFLOW_ID, '--dir', dir, '--yes').catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: 'E_LIMIT_EXCEEDED', exitCode: 7 })
    expect((error as Error).message).toMatch(
      /its files total 4000\d{3} bytes, over the 4000000-byte limit, so nothing was sent/
    )
    expect(request).not.toHaveBeenCalled()
  })

  it('exits 5 when a dry run finds the directory stale', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true, diagnostics: [STALE] }))

    await apply(WORKFLOW_ID, '--dir', dir, '--dry')

    expect(process.exitCode).toBe(5)
  })

  it('at a terminal, exits 5 without asking when the preview finds the directory stale', async () => {
    setTerminal(true)
    request.mockResolvedValue(outcome({ dry: true, diagnostics: [STALE] }))

    await apply(WORKFLOW_ID, '--dir', dir)

    expect(prompt.question).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(5)
  })
})

describe('sim workflows source apply in a workflow folder of a workspace directory', () => {
  const folder = () => join(dir, 'workflows/w')
  const rootJson = (path: string) => JSON.parse(readFileSync(join(dir, path), 'utf8'))
  const FOLDER_FILES = {
    'workflow.ts': ENTRY,
    '.sim/lock.json': JSON.stringify(LOCK),
    '.sim/base.json': JSON.stringify(BASE),
  }

  beforeEach(() => {
    rmSync(join(dir, 'workflow.ts'))
    rmSync(join(dir, '.sim'), { recursive: true })
    mkdirSync(join(folder(), '.sim'), { recursive: true })
    mkdirSync(join(dir, '.sim'))
    for (const [path, text] of Object.entries(FOLDER_FILES)) {
      writeFileSync(join(folder(), path), text)
    }
    writeFileSync(
      join(dir, '.sim/base.json'),
      JSON.stringify({
        version: 1,
        workspaceId: WORKSPACE_ID,
        resources: {
          'workflow:w': { id: WORKFLOW_ID, fingerprint: fingerprintOf({ source: 'sf1:a' }) },
          'table:leads': { id: 'tbl_1', fingerprint: 'rf1:t' },
        },
      })
    )
    const digests = Object.fromEntries(
      Object.entries(FOLDER_FILES).map(([path, text]) => [`workflows/w/${path}`, digest(text)])
    )
    writeFileSync(
      join(dir, '.sim/written.json'),
      JSON.stringify({ version: 1, files: { ...digests, 'tables/leads.ts': 'd' } })
    )
  })

  it('records the write in the workspace records, never a record of the folder of its own', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome())

    await apply('--dir', folder(), '--yes')

    expect(existsSync(join(folder(), '.sim/written.json'))).toBe(false)
    const files = rootJson('.sim/written.json').files
    for (const path of ['workflow.ts', '.sim/lock.json', '.sim/base.json']) {
      expect(files[`workflows/w/${path}`]).toBe(digest(readFileSync(join(folder(), path), 'utf8')))
    }
    expect(files['tables/leads.ts']).toBe('d')
    expect(rootJson('.sim/base.json').resources).toEqual({
      'workflow:w': { id: WORKFLOW_ID, fingerprint: fingerprintOf({ source: 'sf1:b' }) },
      'table:leads': { id: 'tbl_1', fingerprint: 'rf1:t' },
    })
  })
  it('refuses while a command holds the workspace directory, reading and writing nothing', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome())
    mkdirSync(join(dir, '.sim/command.lock'))
    writeFileSync(
      join(dir, '.sim/command.lock/owner.json'),
      JSON.stringify({ pid: process.pid, host: hostname() })
    )
    const records = ['.sim/written.json', '.sim/base.json'].map((path) =>
      readFileSync(join(dir, path), 'utf8')
    )

    const busy = await apply('--dir', folder(), '--yes').then(
      () => null,
      (error: unknown) => error
    )

    expect(busy).toBeInstanceOf(SimApiError)
    expect(busy).toMatchObject({ code: 'SOURCE_DIR_BUSY', exitCode: 10 })
    expect(request).not.toHaveBeenCalled()
    expect(
      ['.sim/written.json', '.sim/base.json'].map((path) => readFileSync(join(dir, path), 'utf8'))
    ).toEqual(records)
    expect(readFileSync(join(folder(), '.sim/base.json'), 'utf8')).toBe(
      FOLDER_FILES['.sim/base.json']
    )
  })

  it('holds the workspace directory while it writes, and lets go after', async () => {
    setTerminal(false)
    let lockedDuringWrite = false
    request.mockImplementation(async () => {
      lockedDuringWrite = existsSync(join(dir, '.sim/command.lock'))
      return outcome()
    })

    await apply('--dir', folder(), '--yes')

    expect(lockedDuringWrite).toBe(true)
    expect(existsSync(join(dir, '.sim/command.lock'))).toBe(false)
  })

  it('writes the stored source back when another folder cannot be read to type its calls', async () => {
    setTerminal(false)
    const config = mkdtempSync(join(tmpdir(), 'sim-source-apply-config-'))
    vi.stubEnv('SIM_CONFIG_DIR', config)
    const catalogText = readFileSync(FIXTURE_CATALOG, 'utf8')
    cacheCatalogText(config, WORKSPACE_ID, catalogText)
    mkdirSync(join(dir, 'workflows/other'))
    writeFileSync(join(config, 'elsewhere.ts'), ENTRY)
    symlinkSync(join(config, 'elsewhere.ts'), join(dir, 'workflows/other/workflow.ts'))
    const stored = outcome()
    stored.data.base.catalogHash = JSON.parse(catalogText).hash
    request.mockResolvedValue(stored)

    try {
      await apply('--dir', folder(), '--yes')
    } finally {
      rmSync(config, { recursive: true, force: true })
    }

    expect(process.exitCode).toBeUndefined()
    expect(readFileSync(join(folder(), 'workflow.ts'), 'utf8')).toBe(`${ENTRY}// stored\n`)
    expect(JSON.parse(readFileSync(join(folder(), '.sim/base.json'), 'utf8')).fingerprint).toBe(
      'sf1:b'
    )
    expect(existsSync(join(folder(), '.sim/stored-edges.json'))).toBe(false)
  })
})

describe('a standalone workflow directory', () => {
  it('refuses a second apply while the first holds the directory, sending nothing', async () => {
    setTerminal(false)
    let second: unknown = null
    request.mockResolvedValue(outcome())
    request.mockImplementationOnce(async () => {
      second = await apply('--dir', dir, '--yes').then(
        () => null,
        (error: unknown) => error
      )
      return outcome()
    })

    await apply('--dir', dir, '--yes')

    expect(second).toMatchObject({ code: 'SOURCE_DIR_BUSY', exitCode: 10 })
    expect(request).toHaveBeenCalledTimes(1)
    expect(existsSync(join(dir, '.sim/command.lock'))).toBe(false)
  })

  it('dry-runs and plans a directory no one may write, and refuses to apply it, sending nothing', async () => {
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true }))
    for (const path of ['', '.sim']) chmodSync(join(dir, path), 0o555)
    try {
      await apply('--dir', dir, '--dry')
      await apply('--dir', dir)
      expect(dryRunFlags()).toEqual([true, true])

      const refused = await apply('--dir', dir, '--yes').then(
        () => null,
        (error: unknown) => error
      )
      expect(refused).toMatchObject({ code: 'SOURCE_DIR_UNWRITABLE' })
      expect(request).toHaveBeenCalledTimes(2)
    } finally {
      for (const path of ['', '.sim']) chmodSync(join(dir, path), 0o755)
    }
  })
})

describe('the code files an apply sends', () => {
  function writeFunctions(...names: string[]) {
    mkdirSync(join(dir, 'functions'), { recursive: true })
    for (const name of names) writeFileSync(join(dir, name), `// ${name}\n`)
  }

  /** An entry file that imports `codeFile` (as `alias` when given) and declares `body`. */
  function entryWith(body: string, alias?: string): string {
    const specifier = alias ? `codeFile as ${alias}` : 'codeFile'
    return `// @sim-sdk 1\nimport { ${specifier}, fn, workflow } from '@sim/workflow-sdk'\n\nexport default workflow('W', () => {})\n${body}`
  }

  async function applyEntry(entry: string): Promise<void> {
    writeFileSync(join(dir, 'workflow.ts'), entry)
    setTerminal(false)
    request.mockResolvedValue(outcome({ dry: true }))
    await apply(WORKFLOW_ID, '--dir', dir, '--dry')
  }

  it('sends a file named by a template literal without substitutions', async () => {
    writeFunctions('functions/a.js')

    await applyEntry(entryWith("const a = fn('A', { code: codeFile(`./functions/a.js`) })\n"))

    expect(sentCodeFiles()).toEqual(['functions/a.js'])
  })

  it('sends a file named by a call with spacing before the parenthesis', async () => {
    writeFunctions('functions/spaced.js')

    await applyEntry(entryWith("const a = fn('A', { code: codeFile ('./functions/spaced.js') })\n"))

    expect(sentCodeFiles()).toEqual(['functions/spaced.js'])
  })

  it('sends a file named through an aliased codeFile import', async () => {
    writeFunctions('functions/aliased.js')

    await applyEntry(
      entryWith("const a = fn('A', { code: fileCode('./functions/aliased.js') })\n", 'fileCode')
    )

    expect(sentCodeFiles()).toEqual(['functions/aliased.js'])
  })

  it('sends no file for a template literal with a substitution, which names no constant path', async () => {
    writeFunctions(`functions/\${name}.js`)

    await applyEntry(entryWith("const a = fn('A', { code: codeFile(`./functions/${name}.js`) })\n"))

    expect(sentCodeFiles()).toEqual([])
  })

  it('never sends a file a codeFile() inside a comment or a string names', async () => {
    writeFunctions(
      'functions/line.js',
      'functions/block.js',
      'functions/quoted.js',
      'functions/used.py'
    )

    await applyEntry(
      [
        entryWith(''),
        "// const old = fn('Old', { code: codeFile('./functions/line.js') })",
        "/* const old = fn('Old', {\n  code: codeFile('./functions/block.js') }) */",
        'const note = "codeFile(\'./functions/quoted.js\')"',
        "const used = fn('Used', { language: 'python', code: codeFile(\"./functions/used.py\") })",
        '',
      ].join('\n')
    )

    expect(sentCodeFiles()).toEqual(['functions/used.py'])
  })

  it('sends a large function file only the lock names, which the server never measures, without a size refusal', async () => {
    writeFunctions('functions/used.js')
    writeFileSync(join(dir, 'functions/dropped.js'), `//${'x'.repeat(4_000_000)}\n`)
    writeFileSync(
      join(dir, '.sim/lock.json'),
      JSON.stringify({
        ...LOCK,
        blocks: {
          dropped: {
            id: 'b-dropped',
            parent: null,
            ident: 'dropped',
            order: 0,
            codeFile: 'functions/dropped.js',
          },
        },
      })
    )

    await applyEntry(
      entryWith("const used = fn('Used', { code: codeFile('./functions/used.js') })\n")
    )

    expect(sentCodeFiles()).toEqual(['functions/dropped.js', 'functions/used.js'])
  })

  it('refuses a source whose files only the lock names push the request over the body limit', async () => {
    writeFunctions('functions/used.js')
    writeFileSync(join(dir, 'functions/dropped.js'), `//${'x'.repeat(10_000_000)}\n`)
    writeFileSync(
      join(dir, '.sim/lock.json'),
      JSON.stringify({
        ...LOCK,
        blocks: {
          dropped: {
            id: 'b-dropped',
            parent: null,
            ident: 'dropped',
            order: 0,
            codeFile: 'functions/dropped.js',
          },
        },
      })
    )
    writeFileSync(
      join(dir, 'workflow.ts'),
      entryWith("const used = fn('Used', { code: codeFile('./functions/used.js') })\n")
    )
    setTerminal(false)

    const error = await apply(WORKFLOW_ID, '--dir', dir, '--dry').catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: 'E_LIMIT_EXCEEDED', exitCode: 7 })
    expect(request).not.toHaveBeenCalled()
  })

  it('still refuses a source whose referenced function files are over the total size limit', async () => {
    mkdirSync(join(dir, 'functions'), { recursive: true })
    writeFileSync(join(dir, 'functions/big.js'), `//${'x'.repeat(4_000_000)}\n`)
    writeFileSync(
      join(dir, 'workflow.ts'),
      entryWith("const big = fn('Big', { code: codeFile('./functions/big.js') })\n")
    )
    setTerminal(false)

    const error = await apply(WORKFLOW_ID, '--dir', dir, '--dry').catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: 'E_LIMIT_EXCEEDED', exitCode: 7 })
    expect(request).not.toHaveBeenCalled()
  })

  /** Applies `entry` with --yes, the server answering with `files` as what it stored. */
  async function applyStored(entry: string, files: Record<string, string>): Promise<void> {
    writeFileSync(join(dir, 'workflow.ts'), entry)
    setTerminal(false)
    const stored = outcome()
    request.mockResolvedValue({ data: { ...stored.data, files } })
    await apply(WORKFLOW_ID, '--dir', dir, '--yes')
  }

  it('applies a function file named with capitals and underscores, and writes the base and lock', async () => {
    writeFunctions('functions/My_Sink.js')
    const entry = entryWith(
      "const sink = fn('Sink', { code: codeFile('./functions/My_Sink.js') })\n"
    )

    await applyStored(entry, { 'workflow.ts': entry, 'functions/My_Sink.js': 'return 2\n' })

    expect(sentCodeFiles()).toEqual(['functions/My_Sink.js'])
    expect(readFileSync(join(dir, 'functions/My_Sink.js'), 'utf8')).toBe('return 2\n')
    expect(JSON.parse(readFileSync(join(dir, '.sim/base.json'), 'utf8')).fingerprint).toBe('sf1:b')
  })

  it('refuses before sending a code file outside functions/, which no workflow directory holds', async () => {
    mkdirSync(join(dir, 'lib'))
    writeFileSync(join(dir, 'lib/helper.js'), 'return 1\n')
    const entry = entryWith("const a = fn('A', { code: codeFile('./lib/helper.js') })\n")

    await expect(applyStored(entry, { 'workflow.ts': entry })).rejects.toMatchObject({
      code: 'E_CODE_FILE_PATH',
      message: expect.stringContaining('lib/helper.js is not a code file path'),
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('after a stored write, skips an answer path it never writes and still writes the base and lock', async () => {
    const entry = entryWith('')

    await applyStored(entry, { 'workflow.ts': entry, '.git/hooks/pre-commit.sh': 'exit 1\n' })

    expect(existsSync(join(dir, '.git/hooks/pre-commit.sh'))).toBe(false)
    expect(JSON.parse(readFileSync(join(dir, '.sim/base.json'), 'utf8')).fingerprint).toBe('sf1:b')
    expect(stderrLines().join('\n')).toContain(
      'the answer named .git/hooks/pre-commit.sh, which the CLI never writes'
    )
  })

  it('sends only .js, .py and .sh files, whatever the source or the lock names', async () => {
    writeFileSync(join(dir, '.env'), 'SECRET=1')
    writeFileSync(join(dir, 'notes.txt'), 'SECRET')
    writeFunctions('functions/run.sh')
    writeFileSync(
      join(dir, '.sim/lock.json'),
      JSON.stringify({
        ...LOCK,
        blocks: { a: { id: 'b-a', parent: null, ident: 'a', order: 0, codeFile: 'notes.txt' } },
      })
    )

    await applyEntry(
      entryWith(
        "const leak = fn('Leak', { code: codeFile('./.env') })\nconst run = fn('Run', { language: 'shell', code: codeFile('./functions/run.sh') })\n"
      )
    )

    expect(sentCodeFiles()).toEqual(['functions/run.sh'])
    expect(JSON.stringify(request.mock.calls[0][1].body)).not.toContain('SECRET')
  })
})

describe('sim workflows source create on a directory with no workflow.ts', () => {
  const CATALOG = JSON.parse(readFileSync(FIXTURE_CATALOG, 'utf8'))
  const MANIFEST = {
    data: {
      workspaceId: WORKSPACE_ID,
      tables: [],
      knowledgeBases: [],
      credentials: [],
      workflows: [],
      skills: [],
      customTools: [],
      mcpServers: [],
      env: ['OPENAI_API_KEY'],
      truncated: false,
    },
  }

  async function create(...argv: string[]): Promise<void> {
    await program().parseAsync(['node', 'sim', 'workflows', 'source', 'create', ...argv])
  }

  it('refuses a --run input that is not JSON before writing a starter', async () => {
    const empty = join(dir, 'new')

    await expect(create('--dir', empty, '--run', '{bad')).rejects.toThrow(
      /--run: its input is not JSON/
    )

    expect(existsSync(join(empty, 'workflow.ts'))).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it('writes a starter workflow.ts, the types, tsconfig and the guide, and creates nothing', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const empty = join(dir, 'new')
    request.mockImplementation(async (path: string) => {
      if (path.endsWith('/workflows/source/catalog')) return { data: CATALOG }
      if (path.endsWith('/workflows/source/resources')) return MANIFEST
      throw new Error(`unexpected request ${path}`)
    })

    await create('--dir', empty)

    const starter = readFileSync(join(empty, 'workflow.ts'), 'utf8')
    expect(existsSync(join(empty, '.sim/AGENTS.md'))).toBe(true)
    expect(existsSync(join(empty, '.sim/sdk/core.d.ts'))).toBe(true)
    expect(existsSync(join(empty, '.sim/sdk/workspace.d.ts'))).toBe(true)
    expect(existsSync(join(empty, 'tsconfig.json'))).toBe(true)
    expect(existsSync(join(empty, '.sim/lock.json'))).toBe(false)
    expect(request.mock.calls.map((call) => call[0])).not.toContain(
      `/api/v2/workspaces/${WORKSPACE_ID}/workflows/source`
    )
    const compiled = compileWorkflow({
      entry: { path: 'workflow.ts', text: starter },
      files: new Map(),
      catalog: CATALOG,
      sdkMajor: CATALOG.sdkMajor,
      knownKeys: new Set(),
    })
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(stderrLines()).toEqual([])
    const printed = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? '{}')
    expect(printed).toMatchObject({
      scaffolded: true,
      workspaceTypes: true,
      guide: '.sim/AGENTS.md',
      next: { command: expect.stringContaining('sim workflows source create --dir') },
    })
    expect(printed.files).toBeGreaterThan(0)
    // The guide holds the primer; the JSON names it, as a get's does, unless --verbose.
    expect(printed).not.toHaveProperty('primer')
    expect(readFileSync(join(empty, '.sim/AGENTS.md'), 'utf8')).toContain('source: primer')
  })

  it("prints a starter's primer in the JSON result with --verbose", async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    request.mockImplementation(async (path: string) => {
      if (path.endsWith('/workflows/source/catalog')) return { data: CATALOG }
      if (path.endsWith('/workflows/source/resources')) return MANIFEST
      throw new Error(`unexpected request ${path}`)
    })

    await create('--dir', join(dir, 'new'), '--verbose')

    const printed = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? '{}')
    expect(printed.primer).toMatch(/^# Sim workflow source: primer/)
  })

  it("names a starter's create with the --name and --folder the caller chose", async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const empty = join(dir, 'new')
    request.mockImplementation(async (path: string) => {
      if (path.endsWith('/workflows/source/catalog')) return { data: CATALOG }
      if (path.endsWith('/workflows/source/resources')) return MANIFEST
      throw new Error(`unexpected request ${path}`)
    })

    await create('--dir', empty, '--name', 'Lead Router', '--folder', 'Sales/Q4', '--run', '{}')

    const printed = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? '{}')
    expect(printed.next.command).toBe(
      `sim workflows source create --dir ${empty} --workspace ${WORKSPACE_ID} --name 'Lead Router' --folder Sales/Q4 --run '{}' --yes`
    )
  })

  /** Answers the starter's catalog and manifest reads, and a create with a stored workflow. */
  function answerStarterAndCreate() {
    request.mockImplementation(async (path: string, init: { query?: { dry?: boolean } }) => {
      if (path.endsWith('/workflows/source/catalog')) return { data: CATALOG }
      if (path.endsWith('/workflows/source/resources')) return MANIFEST
      if (path.endsWith('/workflows/source')) return outcome({ dry: init.query?.dry })
      throw new Error(`unexpected request ${path}`)
    })
  }

  function createCalls(): string[] {
    return request.mock.calls
      .map((call) => call[0] as string)
      .filter((path) => path.endsWith('/workflows/source'))
  }

  it('names the command that creates a --folder the server does not find', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const empty = join(dir, 'new')
    answerStarterAndCreate()
    await create('--dir', empty)
    request.mockImplementation(async (path: string) => {
      if (path.endsWith('/workflows/source/catalog')) return { data: CATALOG }
      if (path.endsWith('/workflows/source/resources')) return MANIFEST
      throw new SimApiError('Folder not found', 404)
    })

    await expect(create('--dir', empty, '--folder', 'Reports/Q4', '--dry')).rejects.toThrow(
      /^Folder not found\. Create it with `sim workflows folders create '?Reports\/Q4'?`, then create the workflow again\.$/
    )
    // The command the hint names is one the CLI has.
    const folders = program()
      .commands.find((command) => command.name() === 'workflows')
      ?.commands.find((command) => command.name() === 'folders')
    expect(folders?.commands.map((command) => command.name())).toContain('create')
  })

  it('plans a starter without reading or rewriting its workspace types', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const empty = join(dir, 'new')
    answerStarterAndCreate()
    await create('--dir', empty)
    request.mockClear()

    await create('--dir', empty)

    expect(createCalls()).toHaveLength(1)
    expect(request.mock.calls.map((call) => call[0])).not.toContainEqual(
      expect.stringContaining('/source/resources')
    )
  })

  it('records the workspace the starter was typed for and names it in the next step', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const empty = join(dir, 'new')
    answerStarterAndCreate()

    await create('--dir', empty)

    expect(JSON.parse(readFileSync(join(empty, '.sim/starter.json'), 'utf8'))).toEqual({
      workspaceId: WORKSPACE_ID,
    })
    expect(JSON.parse(vi.mocked(console.log).mock.calls.at(-1)?.join(' ') ?? '{}')).toMatchObject({
      next: {
        command: `sim workflows source create --dir ${empty} --workspace ${WORKSPACE_ID} --yes`,
      },
    })
  })

  it('creates a starter in the workspace it was typed for, whatever the profile default', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const starter = join(dir, 'new')
    answerStarterAndCreate()
    await create('--dir', starter)
    contextMockState.workspaceId = 'ws_other'
    contextMockState.workspaceSource = 'config'

    try {
      await create('--dir', starter, '--yes')
      expect(createCalls()).toEqual([`/api/v2/workspaces/${WORKSPACE_ID}/workflows/source`])
    } finally {
      contextMockState.workspaceId = WORKSPACE_ID
    }
  })

  it('creates a starter where --workspace names, and drops the starter record once created', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const starter = join(dir, 'new')
    answerStarterAndCreate()
    await create('--dir', starter)
    contextMockState.workspaceId = 'ws_other'
    contextMockState.workspaceSource = 'flag'

    try {
      await create('--dir', starter, '--yes')
      expect(createCalls()).toEqual(['/api/v2/workspaces/ws_other/workflows/source'])
      expect(existsSync(join(starter, '.sim/starter.json'))).toBe(false)
      expect(existsSync(join(starter, '.sim/base.json'))).toBe(true)
    } finally {
      contextMockState.workspaceId = WORKSPACE_ID
      contextMockState.workspaceSource = 'config'
    }
  })

  it('after a create whose test run fails, names the apply of the created workflow, not a second create', async () => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const starter = join(dir, 'new')
    answerStarterAndCreate()
    await create('--dir', starter)
    vi.mocked(console.log).mockClear()
    contextMockFns.mockRequestRaw.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            workflowId: WORKFLOW_ID,
            runId: 'run-1',
            status: 'failed',
            error: { message: 'bad' },
          },
        }),
        { headers: { 'content-type': 'application/json' } }
      )
    )

    await expect(create('--dir', starter, '--yes', '--run', '{}', '--deploy')).rejects.toThrow(
      `run \`sim workflows source apply --dir ${starter} --run '{}' --deploy --yes\``
    )

    expect(existsSync(join(starter, '.sim/base.json'))).toBe(true)
    expect(stdoutJson()).toMatchObject({
      next: { command: `sim workflows source apply --dir ${starter} --run '{}' --deploy --yes` },
    })
  })

  it.each(['--dry', '--yes'])('refuses %s instead of scaffolding', async (flag) => {
    setTerminal(false)
    vi.stubEnv('SIM_CONFIG_DIR', join(dir, 'config'))
    const empty = join(dir, 'missing')

    await expect(create('--dir', empty, flag)).rejects.toThrow(/missing has no workflow\.ts/)

    expect(existsSync(empty)).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })
})
