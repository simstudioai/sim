import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  countWindowsWithUnsavedChanges,
  createQuitGuard,
  describeInFlightWork,
  type InFlightWork,
} from '@/main/in-flight-work'

vi.mock('electron', () => import('@/test/electron-mock'))

function windowAnswering(answer: () => Promise<unknown>, state = { destroyed: false }) {
  return {
    isDestroyed: () => state.destroyed,
    isCrashed: () => false,
    executeJavaScript: vi.fn(answer),
  } as unknown as WebContents
}

describe('countWindowsWithUnsavedChanges', () => {
  it('never reports a window it could not ask as clean', async () => {
    const counts = await countWindowsWithUnsavedChanges([
      windowAnswering(() => Promise.resolve(true)),
      windowAnswering(() => Promise.resolve(false)),
      windowAnswering(() => Promise.reject(new Error('Script failed to execute'))),
      windowAnswering(() => Promise.resolve(true), { destroyed: true }),
    ])

    expect(counts).toEqual({ unsavedWindowCount: 1, unresponsiveWindowCount: 1 })
  })
})

describe('describeInFlightWork', () => {
  const IDLE: InFlightWork = {
    terminalCommands: [],
    uncheckedTerminalCount: 0,
    computerUseApp: null,
    browserToolRunning: false,
    agentWorkRunning: false,
    downloadCount: 0,
    unsavedWindowCount: 0,
    unresponsiveWindowCount: 0,
  }

  it('warns about a terminal it could not check rather than restarting silently', () => {
    expect(describeInFlightWork({ ...IDLE, uncheckedTerminalCount: 2 })).toEqual([
      "2 terminals couldn't be checked and may still be running commands.",
    ])
    expect(describeInFlightWork({ ...IDLE, uncheckedTerminalCount: 1 })).toEqual([
      "A terminal couldn't be checked and may still be running a command.",
    ])
  })

  it('starts the sentence for an unannounced command with a capital', () => {
    expect(describeInFlightWork({ ...IDLE, terminalCommands: [''] })).toEqual([
      'A command is still running in a terminal.',
    ])
    expect(describeInFlightWork({ ...IDLE, terminalCommands: ['npm run dev'] })).toEqual([
      'npm is still running in a terminal.',
    ])
  })

  it('counts unannounced commands rather than naming "a command" twice', () => {
    expect(describeInFlightWork({ ...IDLE, terminalCommands: ['', ''] })).toEqual([
      '2 terminal commands are still running.',
    ])
    expect(describeInFlightWork({ ...IDLE, terminalCommands: ['', 'npm run dev'] })).toEqual([
      'npm and a command are still running in terminals.',
    ])
    expect(
      describeInFlightWork({ ...IDLE, terminalCommands: ['', 'npm run dev', 'claude'] })
    ).toEqual(['3 terminal commands are still running.'])
  })
})

describe('createQuitGuard', () => {
  function guardWith(
    work: () => Promise<string[]>,
    answer: (work: readonly string[]) => Promise<boolean>
  ) {
    const deps = {
      describeWork: vi.fn(work),
      confirm: vi.fn(answer),
      quit: vi.fn(),
      onCancel: vi.fn(),
    }
    return { deps, guard: createQuitGuard(deps) }
  }

  it('lets a quit with nothing running through without asking', async () => {
    const { deps, guard } = guardWith(
      async () => [],
      async () => false
    )

    expect(guard.holdQuit()).toBe(true)
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1))
    expect(deps.confirm).not.toHaveBeenCalled()
    expect(guard.holdQuit()).toBe(false)
    expect(guard.isInterruptionConfirmed()).toBe(false)
  })

  it('asks once, however many quits arrive while it asks, and quits on Quit Anyway', async () => {
    let answer: (quit: boolean) => void = () => {}
    const { deps, guard } = guardWith(
      async () => ['A download is still in progress.'],
      () => new Promise((resolve) => (answer = resolve))
    )

    expect(guard.holdQuit()).toBe(true)
    await vi.waitFor(() => expect(deps.confirm).toHaveBeenCalledTimes(1))
    expect(guard.holdQuit()).toBe(true)
    expect(deps.describeWork).toHaveBeenCalledTimes(1)

    answer(true)
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1))
    expect(guard.isInterruptionConfirmed()).toBe(true)
    expect(guard.holdQuit()).toBe(false)
    expect(deps.confirm).toHaveBeenCalledTimes(1)
  })

  it('keeps the app running on Cancel and asks again on the next quit', async () => {
    const { deps, guard } = guardWith(
      async () => ['A download is still in progress.'],
      async () => false
    )

    expect(guard.holdQuit()).toBe(true)
    await vi.waitFor(() => expect(deps.onCancel).toHaveBeenCalledTimes(1))
    expect(deps.quit).not.toHaveBeenCalled()
    expect(guard.isInterruptionConfirmed()).toBe(false)

    expect(guard.holdQuit()).toBe(true)
    await vi.waitFor(() => expect(deps.confirm).toHaveBeenCalledTimes(2))
  })

  it('asks when the work cannot be checked rather than quitting blind', async () => {
    const { deps, guard } = guardWith(
      () => Promise.reject(new Error('probe failed')),
      async () => false
    )

    guard.holdQuit()
    await vi.waitFor(() => expect(deps.confirm).toHaveBeenCalledTimes(1))
    expect(deps.confirm.mock.calls[0][0]).toHaveLength(1)
    expect(deps.quit).not.toHaveBeenCalled()
  })

  it('quits when the prompt itself cannot be shown, so the app can always be quit', async () => {
    const { deps, guard } = guardWith(
      async () => ['A download is still in progress.'],
      () => Promise.reject(new Error('dialog failed'))
    )

    guard.holdQuit()
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1))
    expect(guard.isInterruptionConfirmed()).toBe(false)
  })

  it('does not let a quit that skipped the guard leave its clearance for a later quit', async () => {
    const { deps, guard } = guardWith(
      async () => ['A download is still in progress.'],
      async () => true
    )

    // A quit the guard must not hold (a committed relaunch) is let through without a check.
    expect(guard.holdQuit({ bypass: true })).toBe(false)
    expect(deps.describeWork).not.toHaveBeenCalled()

    guard.holdQuit()
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1))
    // The cleared quit is held by account teardown and resumes unguarded.
    expect(guard.holdQuit({ bypass: true })).toBe(false)

    expect(guard.holdQuit()).toBe(true)
    await vi.waitFor(() => expect(deps.confirm).toHaveBeenCalledTimes(2))
  })

  it('forgets an earlier Quit Anyway once a new check starts', async () => {
    let answer: (quit: boolean) => void = () => {}
    const { deps, guard } = guardWith(
      async () => ['A download is still in progress.'],
      () => new Promise((resolve) => (answer = resolve))
    )
    guard.holdQuit()
    await vi.waitFor(() => expect(deps.confirm).toHaveBeenCalledTimes(1))
    answer(true)
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1))
    expect(guard.holdQuit()).toBe(false)

    expect(guard.holdQuit()).toBe(true)
    expect(guard.isInterruptionConfirmed()).toBe(false)
  })

  it('asks again after a confirmed quit was cancelled elsewhere', async () => {
    const { deps, guard } = guardWith(
      async () => ['A download is still in progress.'],
      async () => true
    )

    guard.holdQuit()
    await vi.waitFor(() => expect(deps.quit).toHaveBeenCalledTimes(1))
    guard.reset()

    expect(guard.isInterruptionConfirmed()).toBe(false)
    expect(guard.holdQuit()).toBe(true)
    await vi.waitFor(() => expect(deps.confirm).toHaveBeenCalledTimes(2))
  })
})
