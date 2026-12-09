import { describe, expect, it } from 'vitest'
import { runEmbeddedCli } from '../embed'
import { flagSpecFor, readListFlag } from './request'

const identity = { endpoint: 'https://sim.test', apiKey: 'fixture', workspaceId: 'workspace' }

/** Runs one embedded invocation, recording each request body it sends. */
async function run(argv: string[]) {
  const bodies: unknown[] = []
  const result = await runEmbeddedCli(argv, {
    ...identity,
    transport: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({ data: { deletedItems: { files: 2 } } })
    },
  })
  return { ...result, bodies }
}

/** The file references one batch-delete invocation sends. */
async function sentFileIds(argv: string[]) {
  const result = await run(['files', 'batch-delete', ...argv, '--yes'])
  expect(result.stderr).toBe('')
  return result.bodies.map((body) => (body as { fileIds: string[] }).fileIds)
}

describe('files batch-delete reads the references a caller writes', () => {
  it('answers to --ids and --paths as it does to --file-ids', async () => {
    expect(await sentFileIds(['--ids', 'wf_a', 'wf_b'])).toEqual([['wf_a', 'wf_b']])
    expect(await sentFileIds(['--paths', 'files/a.png', 'files/qc/b.png'])).toEqual([
      ['files/a.png', 'files/qc/b.png'],
    ])
  })

  it('reads a comma-joined run of ids, or a JSON array, as its entries', async () => {
    expect(await sentFileIds(['--ids', 'wf_a,wf_b, wf_c'])).toEqual([['wf_a', 'wf_b', 'wf_c']])
    expect(await sentFileIds(['--file-ids', '["wf_a","wf_b"]'])).toEqual([['wf_a', 'wf_b']])
    expect(await sentFileIds(['--paths', '["files/qc/a.png","files/b.png"]'])).toEqual([
      ['files/qc/a.png', 'files/b.png'],
    ])
    expect(await sentFileIds(['wf_a,wf_b'])).toEqual([['wf_a', 'wf_b']])
  })

  it('refuses a JSON array or comma-joined run with an empty entry, before any request', async () => {
    for (const value of ['["wf_a",""]', 'wf_a,,wf_b', 'wf_a,']) {
      const result = await run(['files', 'batch-delete', '--ids', value, '--yes'])
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('--file-ids values cannot be empty')
      expect(result.bodies).toEqual([])
    }
  })

  it('keeps a comma inside a path, so one file is never read as two', async () => {
    expect(await sentFileIds(['--paths', 'files/qc/a,b.png', 'files/c.png'])).toEqual([
      ['files/qc/a,b.png', 'files/c.png'],
    ])
    expect(await sentFileIds(['--paths', '/files/Reports/Q1, Q2.pdf'])).toEqual([
      ['/files/Reports/Q1, Q2.pdf'],
    ])
  })

  it('refuses an empty JSON array, or a bracketed value that is not one, before any request', async () => {
    const empty = await run(['files', 'batch-delete', '--ids', '[]', '--yes'])
    expect(empty.exitCode).toBe(1)
    expect(empty.stderr).toContain('--file-ids values cannot be empty')
    const unquoted = await run(['files', 'batch-delete', '--ids', '[wf_a,wf_b]', '--yes'])
    expect(unquoted.exitCode).toBe(1)
    expect(unquoted.stderr).toContain('--file-ids must be a JSON array of strings: [wf_a,wf_b]')
    expect([...empty.bodies, ...unquoted.bodies]).toEqual([])
  })

  it('refuses two spellings at once, before any request', async () => {
    const both = await run([
      'files',
      'batch-delete',
      '--ids',
      'wf_a',
      '--file-ids',
      'wf_b',
      '--yes',
    ])
    expect(both.exitCode).toBe(1)
    expect(both.stderr).toContain('--ids is another spelling of --file-ids; pass one, not both')
    const aliases = await run([
      'files',
      'batch-delete',
      '--ids',
      'wf_a',
      '--paths',
      'files/b',
      '--yes',
    ])
    expect(aliases.exitCode).toBe(1)
    expect([...both.bodies, ...aliases.bodies]).toEqual([])
  })

  it('keeps the confirmation for every spelling', async () => {
    const unconfirmed = await run(['files', 'batch-delete', '--ids', 'wf_a,wf_b'])
    expect(unconfirmed.exitCode).toBe(1)
    expect(unconfirmed.stderr).toContain('Re-run with --yes to confirm')
    expect(unconfirmed.bodies).toEqual([])
  })
})

/** The value of one query parameter on each request an invocation sends. */
async function sentParam(argv: string[], param: string) {
  const urls: string[] = []
  const result = await runEmbeddedCli(argv, {
    ...identity,
    transport: async (url) => {
      urls.push(String(url))
      return Response.json({ data: [], nextCursor: null })
    },
  })
  expect(result.exitCode).toBe(0)
  return urls.map((url) => new URL(url).searchParams.get(param))
}

describe('flags answer to the other spellings callers reach for', () => {
  it.each([
    [['logs', 'list', '--workflow-ids', 'wf_a', 'wf_b'], 'workflowIds', 'wf_a,wf_b'],
    [['logs', 'list', '--workflow-id', 'wf_a'], 'workflowIds', 'wf_a'],
    [['files', 'list', '--path', '/reports'], 'folderPath', '/reports'],
    [
      ['workflows', 'operations', 'apply', 'wf_a', '--operations', '[]', '--dry-run', '--yes'],
      'dry',
      'true',
    ],
  ])('sends %j as the documented flag', async (argv, param, expected) => {
    expect(await sentParam(argv, param)).toEqual([expected])
  })

  it('sends tables rows batch-delete --row-ids as --row', async () => {
    const result = await run([
      'tables',
      'rows',
      'batch-delete',
      'tbl_a',
      '--row-ids',
      'row_a',
      '--yes',
    ])
    expect(result.exitCode).toBe(0)
    expect(result.bodies).toEqual([{ workspaceId: 'workspace', rowIds: ['row_a'] }])
  })
})

/**
 * A workflow is `--workflow` on every command. Four commands derived `--workflow-id` from the
 * request field instead; that spelling still works on them, with the rename warning.
 */
describe('one --workflow flag across commands', () => {
  const WORKFLOW_ID = '3a9e21d8-5f47-4c0b-b2ea-91d7c6034ef8'
  const RENAMED = /--workflow-id\\?" has been renamed to \\?"--workflow\\?"/

  /** Runs one invocation, answering every request with an empty page, and records each request. */
  async function invoke(argv: string[]) {
    const requests: { url: URL; body: unknown }[] = []
    const result = await runEmbeddedCli(argv, {
      ...identity,
      transport: async (url, init) => {
        const sent = new URL(String(url))
        requests.push({ url: sent, body: init?.body ? JSON.parse(String(init.body)) : undefined })
        return sent.pathname === '/api/v2/workflows'
          ? Response.json({ data: [{ id: WORKFLOW_ID, name: 'Nightly sync' }], nextCursor: null })
          : Response.json({ data: [], nextCursor: null })
      },
    })
    return { ...result, requests }
  }

  const commands: { argv: string[]; sent: (request: { url: URL; body: unknown }) => unknown }[] = [
    {
      argv: ['chat-deployments', 'list'],
      sent: ({ url }) => url.searchParams.get('workflowId'),
    },
    {
      argv: ['workflows', 'source', 'catalog'],
      sent: ({ url }) => url.searchParams.get('workflowId'),
    },
    {
      argv: ['workflow-mcp-servers', 'tools', 'create', 'srv_a'],
      sent: ({ body }) => (body as { workflowId?: string }).workflowId,
    },
    {
      argv: ['tables', 'groups', 'update', 'tbl_a', '--group-id', 'grp_a'],
      sent: ({ body }) => (body as { workflowId?: string }).workflowId,
    },
  ]

  it.each(commands)('$argv takes --workflow silently', async ({ argv, sent }) => {
    const result = await invoke([...argv, '--workflow', WORKFLOW_ID])
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    expect(`${result.stdout}${result.stderr}`).not.toContain('renamed')
    expect(sent(result.requests.at(-1) as { url: URL; body: unknown })).toBe(WORKFLOW_ID)
  })

  it.each(commands)(
    '$argv still takes --workflow-id, warning it was renamed',
    async ({ argv, sent }) => {
      const result = await invoke([...argv, '--workflow-id', WORKFLOW_ID])
      expect(result.exitCode).toBe(0)
      expect(`${result.stdout}${result.stderr}`).toMatch(RENAMED)
      expect(sent(result.requests.at(-1) as { url: URL; body: unknown })).toBe(WORKFLOW_ID)
    }
  )

  it('resolves a workflow name under the former spelling on workflows source catalog', async () => {
    const result = await invoke(['workflows', 'source', 'catalog', '--workflow-id', 'Nightly sync'])
    expect(result.exitCode).toBe(0)
    expect(result.requests.at(-1)?.url.searchParams.get('workflowId')).toBe(WORKFLOW_ID)
  })

  it('refuses both spellings at once, before any request', async () => {
    const result = await invoke([
      'chat-deployments',
      'list',
      '--workflow-id',
      WORKFLOW_ID,
      '--workflow',
      WORKFLOW_ID,
    ])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      '--workflow-id is the former name of --workflow; pass one, not both'
    )
    expect(result.requests).toEqual([])
  })

  it.each([
    [['--workflow-id', 'Nightly sync', '--workflow', 'Nightly sync']],
    [['--workflow', 'Nightly sync', '--workflow-id', 'Nightly sync']],
  ])(
    'refuses both spellings on workflows source catalog before resolving a name (%j)',
    async (flags) => {
      const result = await invoke(['workflows', 'source', 'catalog', ...flags])
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(
        '--workflow-id is the former name of --workflow; pass one, not both'
      )
      expect(result.requests).toEqual([])
    }
  )

  it('still requires a workflow on workflow-mcp-servers tools create, by either spelling', async () => {
    const result = await invoke(['workflow-mcp-servers', 'tools', 'create', 'srv_a'])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("required option '--workflow <value>' not specified")
    expect(result.requests).toEqual([])
  })

  it('names only --workflow in help', async () => {
    for (const argv of commands.map(({ argv }) => argv)) {
      const help = await runEmbeddedCli([...argv, '--help'], identity)
      expect(help.stdout).toMatch(/--workflow </)
      expect(help.stdout).not.toContain('--workflow-id')
    }
  })

  it.each([
    [
      ['files', 'rename', 'file_1', '--', '--name'],
      'Example: sim files rename <fileId> --name <value>',
    ],
    [
      ['workflows', 'runs', 'get', '--', '-Ab3x'],
      'Example: sim workflows runs get <runId> --workflow',
    ],
  ])('names no unknown option for an operand escaped with -- (%j)', async (argv, example) => {
    const result = await runEmbeddedCli(argv, identity)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).not.toContain('is not an option of')
    expect(result.stderr).not.toContain('Did you mean')
    expect(result.stderr).toContain(example)
  })

  it('suggests the required flag an unknown one was typed for, which commander never reaches', async () => {
    const result = await runEmbeddedCli(
      ['workflows', 'runs', 'get', 'run_a', '--workflow-id', WORKFLOW_ID],
      identity
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      '--workflow-id is not an option of sim workflows runs get. (Did you mean --workflow?)'
    )
    expect(result.stderr).toContain(
      'Example: sim workflows runs get <runId> --workflow <workflowId>'
    )
  })

  it.each([
    [
      ['workflows', 'runs', 'get', 'run_a', '--verbose'],
      '--verbose is not an option of sim workflows runs get.',
    ],
    [
      ['tables', 'dispatches', 'create', 'tbl_a', '--limit', '5', '--yes'],
      '--yes is not an option of sim tables dispatches create.',
    ],
  ])('suggests no required flag spelled nothing like the unknown one (%j)', async (argv, named) => {
    const result = await runEmbeddedCli(argv, identity)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(named)
    expect(result.stderr).not.toContain('Did you mean')
  })
})

describe('every id list reads repeated, comma-joined and JSON-array values alike', () => {
  async function sentRowIds(listArgs: string[]) {
    const result = await run(['tables', 'rows', 'batch-delete', 'tbl_a', ...listArgs, '--yes'])
    expect(result.exitCode).toBe(0)
    return result.bodies.map((body) => (body as { rowIds: string[] }).rowIds)
  }

  it('sends each row of a comma-joined --row-ids, not one id holding the commas', async () => {
    expect(await sentRowIds(['--row-ids', 'row_a,row_b'])).toEqual([['row_a', 'row_b']])
    expect(await sentRowIds(['--row', 'row_a, row_b'])).toEqual([['row_a', 'row_b']])
  })

  it('sends the same rows for the repeated and JSON-array forms', async () => {
    expect(await sentRowIds(['--row', 'row_a', '--row', 'row_b'])).toEqual([['row_a', 'row_b']])
    expect(await sentRowIds(['--row-ids', '["row_a","row_b"]'])).toEqual([['row_a', 'row_b']])
  })

  it('keeps a comma that belongs to the value: a requirement specifier', async () => {
    const result = await run([
      'sandboxes',
      'create',
      '--name',
      'box',
      '--language',
      'python',
      '--dependencies',
      'requests>=2,<3',
    ])
    expect(result.exitCode).toBe(0)
    expect(result.bodies).toEqual([expect.objectContaining({ dependencies: ['requests>=2,<3'] })])
  })
})

describe('lists whose values hold commas still read a JSON array', () => {
  it('sends each specifier of a JSON-array --dependencies, keeping the commas inside one', async () => {
    const result = await run([
      'sandboxes',
      'create',
      '--name',
      'box',
      '--language',
      'python',
      '--dependencies',
      '["requests>=2,<3","httpx"]',
    ])
    expect(result.exitCode).toBe(0)
    expect(result.bodies).toEqual([
      expect.objectContaining({ dependencies: ['requests>=2,<3', 'httpx'] }),
    ])
  })

  it('keeps an output selector naming a block whose name holds a comma as one selector', async () => {
    const flag = flagSpecFor('executeWorkflow', 'selectedOutputs')
    expect(await readListFlag(['Draft, Review.content'], flag, 'select-output')).toEqual([
      'Draft, Review.content',
    ])
    expect(await readListFlag(['["a.content","b"]'], flag, 'select-output')).toEqual([
      'a.content',
      'b',
    ])
  })
})
