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

describe('id lists answer to the request field name behind a shortened flag', () => {
  it('sends logs list --workflow-ids as --workflow', async () => {
    const urls: string[] = []
    const result = await runEmbeddedCli(['logs', 'list', '--workflow-ids', 'wf_a', 'wf_b'], {
      ...identity,
      transport: async (url) => {
        urls.push(String(url))
        return Response.json({ data: [], nextCursor: null })
      },
    })
    expect(result.exitCode).toBe(0)
    expect(urls.map((url) => new URL(url).searchParams.get('workflowIds'))).toEqual(['wf_a,wf_b'])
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
 * Most commands name a workflow `--workflow`; a few derive `--workflow-id` from the request field.
 * An agent that learned one spelling on a sibling types it here, so each command that takes one
 * workflow filter answers to both, without listing the other spelling in its help.
 */
describe('a workflow filter answers to --workflow and --workflow-id alike', () => {
  const WORKFLOW_ID = '3a9e21d8-5f47-4c0b-b2ea-91d7c6034ef8'

  /** The query parameter each request of one invocation sent. */
  async function sentQuery(argv: string[], parameter: string) {
    const urls: string[] = []
    const result = await runEmbeddedCli(argv, {
      ...identity,
      transport: async (url) => {
        urls.push(String(url))
        return Response.json({ data: [], nextCursor: null })
      },
    })
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    return urls.map((url) => new URL(url).searchParams.get(parameter))
  }

  it('sends logs list and logs stats --workflow-id as --workflow', async () => {
    expect(await sentQuery(['logs', 'list', '--workflow-id', 'wf_a'], 'workflowIds')).toEqual([
      'wf_a',
    ])
    expect(await sentQuery(['logs', 'stats', '--workflow-id', 'wf_a'], 'workflowIds')).toEqual([
      'wf_a',
    ])
  })

  it('sends chat-deployments list --workflow as --workflow-id', async () => {
    expect(
      await sentQuery(['chat-deployments', 'list', '--workflow', WORKFLOW_ID], 'workflowId')
    ).toEqual([WORKFLOW_ID])
  })

  it('resolves a workflow name given to workflows source catalog --workflow, as --workflow-id does', async () => {
    const urls: URL[] = []
    const result = await runEmbeddedCli(
      ['workflows', 'source', 'catalog', '--workflow', 'Nightly sync'],
      {
        ...identity,
        transport: async (url) => {
          const sent = new URL(String(url))
          urls.push(sent)
          return sent.pathname === '/api/v2/workflows'
            ? Response.json({ data: [{ id: WORKFLOW_ID, name: 'Nightly sync' }], nextCursor: null })
            : Response.json({ data: {} })
        },
      }
    )
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    expect(urls.at(-1)?.searchParams.get('workflowId')).toBe(WORKFLOW_ID)
  })

  it('refuses both spellings at once, before any request', async () => {
    const result = await run([
      'chat-deployments',
      'list',
      '--workflow',
      WORKFLOW_ID,
      '--workflow-id',
      WORKFLOW_ID,
    ])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      '--workflow is another spelling of --workflow-id; pass one, not both'
    )
    expect(result.bodies).toEqual([])
  })

  it('names the spelling a run command does not take, which its missing --workflow hides', async () => {
    const result = await runEmbeddedCli(
      ['workflows', 'runs', 'get', 'run_a', '--workflow-id', WORKFLOW_ID],
      identity
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('--workflow-id is not an option of sim workflows runs get.')
    expect(result.stderr).toContain(
      'Example: sim workflows runs get <runId> --workflow <workflowId>'
    )
  })

  it('keeps the other spelling out of help', async () => {
    const [logs, catalog] = await Promise.all([
      runEmbeddedCli(['logs', 'list', '--help'], identity),
      runEmbeddedCli(['workflows', 'source', 'catalog', '--help'], identity),
    ])
    expect(logs.stdout).toContain('--workflow <value...>')
    expect(logs.stdout).not.toContain('--workflow-id')
    expect(catalog.stdout).toContain('--workflow-id <value>')
    expect(catalog.stdout).not.toMatch(/--workflow </)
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
