import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockRunDetection } = vi.hoisted(() => ({ mockRunDetection: vi.fn() }))

vi.mock('./detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./detect')>()
  return { ...actual, runDetection: mockRunDetection }
})

import { runWizard } from './wizard'

describe('setup wizard without a terminal', () => {
  const stdinIsTTY = process.stdin.isTTY

  afterEach(() => {
    process.stdin.isTTY = stdinIsTTY
  })

  it('fails before detecting or prompting, since no one can answer', async () => {
    process.stdin.isTTY = false

    await expect(runWizard({ quick: true })).rejects.toMatchObject({
      name: 'SetupError',
      message: 'The setup wizard needs an interactive terminal.',
    })
    expect(mockRunDetection).not.toHaveBeenCalled()
  })
})
