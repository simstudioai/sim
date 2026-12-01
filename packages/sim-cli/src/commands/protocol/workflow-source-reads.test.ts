import { jsonResponse } from '@sim/testing/helpers/http'
import { describe, expect, it } from 'vitest'
import { runEmbeddedCli } from '../../embed'

const WORKSPACE_ID = 'a2e3ab27-2f9d-4b8a-a2f2-3c47a1b0c9d1'
const OTHER_WORKSPACE_ID = 'b7c1d2e3-4f5a-4b6c-8d7e-9f0a1b2c3d4e'
const WORKFLOW_ID = 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f'
const HOME = '/home/user'

/**
 * Runs `argv` embedded with the caller's machine at `HOME` holding `files`, recording every path
 * the CLI asks that machine for and every URL it calls.
 */
async function embedded(argv: string[], files: Record<string, unknown> = {}) {
  const reads: string[] = []
  const urls: URL[] = []
  const result = await runEmbeddedCli(
    ['--output', 'json', ...argv],
    {
      endpoint: 'https://sim.internal.test',
      apiKey: 'sk-embedded-test',
      workspaceId: WORKSPACE_ID,
      transport: async (input) => {
        urls.push(new URL(String(input)))
        return jsonResponse({ data: {} })
      },
    },
    {
      workingDirectory: HOME,
      readFile: async (path) => {
        reads.push(path)
        if (path in files) return JSON.stringify(files[path])
        throw new Error('missing')
      },
    }
  )
  return { result, reads, urls }
}

describe('embedded workflows source resources|catalog --dir', () => {
  it.each(['resources', 'catalog'])(
    '%s reads nothing outside the caller working directory',
    async (command) => {
      const { result, reads } = await embedded(['workflows', 'source', command])

      expect(result.exitCode).toBe(0)
      expect(reads.length).toBeGreaterThan(0)
      for (const path of reads) expect(path.startsWith(`${HOME}/`)).toBe(true)
    }
  )

  it('resolves a relative --dir against the caller working directory, reading its workflow', async () => {
    const { result, reads, urls } = await embedded(
      ['workflows', 'source', 'catalog', '--dir', 'wf'],
      {
        [`${HOME}/wf/.sim/base.json`]: { workspaceId: WORKSPACE_ID, workflowId: WORKFLOW_ID },
      }
    )

    expect(result.exitCode).toBe(0)
    expect(reads).toContain(`${HOME}/wf/.sim/base.json`)
    for (const path of reads) expect(path.startsWith(`${HOME}/`)).toBe(true)
    expect(urls.map((url) => url.searchParams.get('workflowId'))).toEqual([WORKFLOW_ID])
  })

  it('refuses a --dir read from another workspace than the one the caller acts in', async () => {
    const { result, urls } = await embedded(['workflows', 'source', 'resources', '--dir', 'wf'], {
      [`${HOME}/wf/.sim/base.json`]: { workspaceId: OTHER_WORKSPACE_ID },
    })

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('SOURCE_OTHER_WORKSPACE')
    expect(urls).toEqual([])
  })

  it('reads a --dir outside the working directory alone, never the directories above it', async () => {
    const { result, reads } = await embedded([
      'workflows',
      'source',
      'resources',
      '--dir',
      '/srv/wf',
    ])

    expect(result.exitCode).toBe(0)
    expect(reads.length).toBeGreaterThan(0)
    for (const path of reads) expect(path.startsWith('/srv/wf/')).toBe(true)
  })
})
