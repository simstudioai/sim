/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { getToolResultTitle, getToolStatusDisplayTitle } from '@/lib/mothership/tools/display'

describe('getToolStatusDisplayTitle', () => {
  // An errored row lost its shimmer but kept "Running …", so it read as still in progress.
  it('never leaves an errored call in its in-progress wording', () => {
    expect(getToolStatusDisplayTitle('Running npm test', 'error')).toBe("Couldn't run npm test")
    expect(getToolStatusDisplayTitle('Failed: Creating table', 'error')).toBe(
      "Couldn't create table"
    )
  })

  it('reads a declined call as skipped, not as still running', () => {
    expect(getToolStatusDisplayTitle('Deleting table', 'rejected')).toBe('Skipped deleting table')
  })
})

describe('getToolResultTitle', () => {
  const run = (command: string) => ({ operation: 'run', args: { command } })

  // Every successful run read "Ran …": a failing test run, a dev server still going, an editor.
  it('titles a terminal run from what its result says happened', () => {
    expect(
      getToolResultTitle('terminal', run('npm test'), { status: 'completed', exitCode: 1 })
    ).toBe('Ran npm test · exit 1')
    expect(
      getToolResultTitle('terminal', run('npm test'), { status: 'completed', exitCode: 0 })
    ).toBe('Ran npm test')
    expect(
      getToolResultTitle('terminal', run('npm run dev'), { status: 'running', exitCode: null })
    ).toBe('Started npm run dev')
    expect(
      getToolResultTitle('terminal', run('vim'), { status: 'interactive', exitCode: null })
    ).toBe('Opened vim')
  })

  it('leaves other calls and other terminal operations to their own titles', () => {
    expect(getToolResultTitle('terminal', { operation: 'read' }, { status: 'completed' })).toBe(
      undefined
    )
    expect(getToolResultTitle('read', { path: 'a' }, { status: 'completed' })).toBe(undefined)
  })
})
