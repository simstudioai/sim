import type { TerminalCommandEvent } from '@sim/terminal-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  stripAnsi,
  stripTerminalQueries,
  TerminalSession,
  toInputChunks,
} from '@/main/terminal/session'

const ptyStub = vi.hoisted(() => ({
  dataHandler: null as ((data: string) => void) | null,
  exitHandler: null as (() => void) | null,
  writes: [] as string[],
}))

vi.mock('@lydell/node-pty', () => ({
  spawn: () => ({
    pid: 1234,
    onData: (handler: (data: string) => void) => {
      ptyStub.dataHandler = handler
    },
    onExit: (handler: () => void) => {
      ptyStub.exitHandler = handler
    },
    write: (data: string) => ptyStub.writes.push(data),
    resize: vi.fn(),
    kill: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  }),
}))

vi.mock('@/main/terminal/shell-integration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/main/terminal/shell-integration')>()
  return { ...actual, createNonce: () => 'test-nonce' }
})

afterEach(() => {
  vi.useRealTimers()
  ptyStub.dataHandler = null
  ptyStub.exitHandler = null
  ptyStub.writes.length = 0
})

describe('toInputChunks', () => {
  it('separates Enter from the text so the text is actually submitted', () => {
    // A full-screen program reads one stdin chunk as one input event: "hi\r"
    // arriving together is read as text, lands in the composer, and never
    // submits. Enter has to be its own chunk.
    expect(toInputChunks('hi\n')).toEqual(['hi', '\r'])
  })

  it('collapses CRLF so one Enter is not sent twice', () => {
    expect(toInputChunks('hi\r\n')).toEqual(['hi', '\r'])
  })
})

describe('stripAnsi', () => {
  it('removes colour and cursor sequences so the model reads plain text', () => {
    expect(stripAnsi('\u001b[31mred\u001b[0m')).toBe('red')
    expect(stripAnsi('a\u001b[2Kb')).toBe('ab')
  })
})

describe('stripTerminalQueries', () => {
  // Replaying recorded bytes into a live emulator makes it answer every query
  // in the recording, and those answers are written to the pty as keystrokes.
  // With the asker long gone they pile up on the shell prompt as junk.
  it('removes device attribute queries and their replies', () => {
    expect(stripTerminalQueries('a\u001b[cb')).toBe('ab')
    expect(stripTerminalQueries('a\u001b[>cb')).toBe('ab')
    expect(stripTerminalQueries('a\u001b[?1;2cb')).toBe('ab')
    expect(stripTerminalQueries('a\u001b[>0;276;0cb')).toBe('ab')
  })
})

describe('TerminalSession command lifecycle', () => {
  it('returns the output of a command whose start, output and end arrive in one read', async () => {
    const originalShell = process.env.SHELL
    process.env.SHELL = '/bin/zsh'
    const session = TerminalSession.create({
      terminalId: 'terminal-1',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      callbacks: { onData: () => {}, onState: () => {}, onCommand: () => {}, onExit: () => {} },
    })

    try {
      const resultPromise = session.runCommand('printf done', 'tool-call-fast', 5_000)
      // A fast command's echo, start marker, output, end marker and next prompt can share one read.
      ptyStub.dataHandler?.(
        'printf done\r\n\u001b]633;C;test-nonce\u0007done\u001b]633;P;Cwd=/tmp;test-nonce\u0007\u001b]633;D;0;test-nonce\u0007\u001b]633;A;test-nonce\u0007% '
      )
      expect(await resultPromise).toMatchObject({
        status: 'completed',
        exitCode: 0,
        output: 'done',
      })
    } finally {
      session.dispose()
      if (originalShell === undefined) process.env.SHELL = undefined
      else process.env.SHELL = originalShell
    }
  })

  it('reports a full-screen program that exits within one read as completed, with its exit code', async () => {
    const originalShell = process.env.SHELL
    process.env.SHELL = '/bin/zsh'
    const session = TerminalSession.create({
      terminalId: 'terminal-1',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      callbacks: { onData: () => {}, onState: () => {}, onCommand: () => {}, onExit: () => {} },
    })

    try {
      const resultPromise = session.runCommand("vim -c 'cq'", 'tool-call-vim', 5_000)
      ptyStub.dataHandler?.(
        '\u001b]633;C;test-nonce\u0007\u001b[?1049h\u001b[?1049l\u001b]633;D;1;test-nonce\u0007\u001b]633;A;test-nonce\u0007'
      )
      expect(await resultPromise).toMatchObject({ status: 'completed', exitCode: 1 })
    } finally {
      session.dispose()
      if (originalShell === undefined) process.env.SHELL = undefined
      else process.env.SHELL = originalShell
    }
  })

  it('shows a full-screen program as open when it starts in the same read the previous command ended', () => {
    const originalShell = process.env.SHELL
    process.env.SHELL = '/bin/zsh'
    const session = TerminalSession.create({
      terminalId: 'terminal-1',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      callbacks: { onData: () => {}, onState: () => {}, onCommand: () => {}, onExit: () => {} },
    })

    try {
      // Typed-ahead `ls` then `vim`: the end of one and the start of the next can share a read.
      ptyStub.dataHandler?.(
        '\u001b]633;C;test-nonce\u0007a b\r\n\u001b]633;D;0;test-nonce\u0007\u001b]633;A;test-nonce\u0007% \u001b]633;C;test-nonce\u0007\u001b[?1049h'
      )
      expect(session.tabState(true).interactive).toBe(true)
    } finally {
      session.dispose()
      if (originalShell === undefined) process.env.SHELL = undefined
      else process.env.SHELL = originalShell
    }
  })

  it('keeps normal long-command activity until the foreground process exits', async () => {
    vi.useFakeTimers()
    const originalShell = process.env.SHELL
    process.env.SHELL = '/bin/zsh'
    const commandEvents: TerminalCommandEvent[] = []
    const session = TerminalSession.create({
      terminalId: 'terminal-1',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      callbacks: {
        onData: () => {},
        onState: () => {},
        onCommand: (event) => commandEvents.push(event),
        onExit: () => {},
      },
    })

    try {
      const resultPromise = session.runCommand('sleep 10', 'tool-call-long', 100)
      ptyStub.dataHandler?.('\u001b]633;C;test-nonce\u0007working\n')
      await vi.advanceTimersByTimeAsync(100)
      expect(await resultPromise).toMatchObject({ status: 'running' })
      expect(commandEvents.filter((event) => event.phase === 'end')).toEqual([])

      ptyStub.dataHandler?.('\u001b]633;D;0;test-nonce\u0007')
      expect(commandEvents.at(-1)).toMatchObject({
        terminalId: 'terminal-1',
        phase: 'end',
        command: 'sleep 10',
        toolCallId: 'tool-call-long',
        exitCode: 0,
      })
    } finally {
      session.dispose()
      if (originalShell === undefined) process.env.SHELL = undefined
      else process.env.SHELL = originalShell
    }
  })

  it('ends tool activity when an interactive command detaches, not when its process exits', async () => {
    vi.useFakeTimers()
    const originalShell = process.env.SHELL
    process.env.SHELL = '/bin/zsh'
    const commandEvents: TerminalCommandEvent[] = []
    const session = TerminalSession.create({
      terminalId: 'terminal-1',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      callbacks: {
        onData: () => {},
        onState: () => {},
        onCommand: (event) => commandEvents.push(event),
        onExit: () => {},
      },
    })

    try {
      const resultPromise = session.runCommand('vim', 'tool-call-1', 10_000)
      ptyStub.dataHandler?.('\u001b]633;C;test-nonce\u0007\u001b[?1049h')
      expect(await resultPromise).toMatchObject({ status: 'interactive' })
      // Detached from the tool call, the command is still the agent's until it exits.
      expect(session.runningToolCallId).toBeNull()
      expect(session.agentCommandToolCallId).toBe('tool-call-1')

      expect(commandEvents.at(-1)).toMatchObject({
        terminalId: 'terminal-1',
        phase: 'end',
        command: 'vim',
        toolCallId: 'tool-call-1',
      })

      ptyStub.dataHandler?.('\u001b]633;D;0;test-nonce\u0007')

      expect(commandEvents.at(-1)).toMatchObject({
        terminalId: 'terminal-1',
        phase: 'end',
        command: 'vim',
        exitCode: 0,
      })
      expect(session.agentCommandToolCallId).toBeNull()
      expect(commandEvents.at(-1)?.toolCallId).toBeUndefined()
    } finally {
      session.dispose()
      if (originalShell === undefined) process.env.SHELL = undefined
      else process.env.SHELL = originalShell
    }
  })

  it('stops pressing a batch of keys once the call is stopped', async () => {
    vi.useFakeTimers()
    const session = TerminalSession.create({
      terminalId: 'terminal-keys',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      callbacks: { onData: () => {}, onState: () => {}, onCommand: () => {}, onExit: () => {} },
    })
    try {
      const writesBefore = ptyStub.writes.length
      const stop = new AbortController()
      const pressing = session.pressKeys(['down', 'down', 'down', 'enter'], stop.signal)
      expect(ptyStub.writes.length - writesBefore).toBe(1)
      stop.abort()
      await vi.runAllTimersAsync()
      await pressing

      expect(ptyStub.writes.length - writesBefore).toBe(1)
    } finally {
      session.dispose()
    }
  })

  it('ends the wait between keystrokes on Stop while the program keeps redrawing', async () => {
    vi.useFakeTimers()
    const session = TerminalSession.create({
      terminalId: 'terminal-redraw',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      callbacks: { onData: () => {}, onState: () => {}, onCommand: () => {}, onExit: () => {} },
    })
    const redraw = setInterval(() => ptyStub.dataHandler?.('frame'), 20)
    try {
      const writesBefore = ptyStub.writes.length
      const stop = new AbortController()
      let settled = false
      const typing = session.type('first\nsecond', stop.signal).then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(300)
      expect(settled).toBe(false)

      stop.abort()
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBe(true)
      await typing

      expect(ptyStub.writes.slice(writesBefore)).toEqual(['first'])
    } finally {
      clearInterval(redraw)
      session.dispose()
    }
  })
})
