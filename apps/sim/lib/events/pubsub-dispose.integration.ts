/**
 * Closing Redis connections over the real client. A pub/sub channel (SIM-1856) needs a real socket:
 * the client decides what it writes from the connection's state, which only a server that controls
 * when the connection becomes ready can hold still. Exiting without Redis (SIM-1879) needs a real
 * process, since what a hang keeps alive is the process.
 */
import { execFile } from 'node:child_process'
import { createServer, type Server, type Socket } from 'node:net'
import { promisify } from 'node:util'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const redis = vi.hoisted(() => ({ url: '' }))
vi.mock('@/lib/core/config/redis', () => ({
  getConfiguredRedisUrl: () => redis.url,
  getRedisConnectionDefaults: () => ({}),
}))

import { createPubSubChannel, type PubSubChannel } from '@/lib/events/pubsub'

/** What the publisher connection sent, and whether it is still open. */
const publisher = { commands: [] as string[], open: false }
const sockets = new Set<Socket>()
let server: Server
let channel: PubSubChannel<{ id: string }>
/** Settles once a client is connected and waiting for the reply to its ready check. */
let connecting = createDeferred<void>()
/** Lets the server answer ready checks. */
let ready = createDeferred<void>()

/** Takes the complete commands off the front of `buffer`: a chunk can end inside one. */
function takeCommands(buffer: string): { commands: string[][]; rest: string } {
  const commands: string[][] = []
  let rest = buffer
  for (;;) {
    const count = Number(/^\*(\d+)\r\n/.exec(rest)?.[1])
    const command = new RegExp(`^\\*\\d+\\r\\n(?:\\$\\d+\\r\\n[^\\r]*\\r\\n){${count || 0}}`).exec(
      rest
    )
    if (!count || !command) return { commands, rest }
    commands.push([...command[0].matchAll(/\$\d+\r\n([^\r]*)\r\n/g)].map(([, word]) => word))
    rest = rest.slice(command[0].length)
  }
}

async function answer(socket: Socket, [name, ...args]: string[]): Promise<void> {
  if (name === 'client' && args.at(-1) === 'test-pub') {
    publisher.open = true
    socket.on('close', () => {
      publisher.open = false
    })
    socket.on('command', (command: string) => publisher.commands.push(command))
  }
  if (name === 'publish' || name === 'quit') socket.emit('command', name)
  if (name === 'quit') socket.end('+OK\r\n')
  else if (name === 'publish') socket.write(':1\r\n')
  else if (name === 'info') {
    connecting.resolve()
    await ready.promise
    if (socket.writable) socket.write('$11\r\nloading:0\r\n\r\n')
  } else socket.write('+OK\r\n')
}

describe('disposing a pub/sub channel that is still connecting', () => {
  beforeEach(async () => {
    publisher.commands = []
    publisher.open = false
    connecting = createDeferred<void>()
    ready = createDeferred<void>()
    server = createServer((socket) => {
      sockets.add(socket)
      let buffer = ''
      socket.on('error', () => socket.destroy())
      socket.on('data', (data) => {
        const { commands, rest } = takeCommands(buffer + data.toString())
        buffer = rest
        for (const command of commands) void answer(socket, command)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The Redis fixture did not bind')
    redis.url = `redis://127.0.0.1:${address.port}`
    channel = createPubSubChannel({ channel: 'test', label: 'test' })
  })

  afterEach(async () => {
    channel.dispose()
    ready.resolve()
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('sends what was published before it quits', async () => {
    channel.publish({ id: 'last words' })
    await connecting.promise
    channel.dispose()
    ready.resolve()

    await expect.poll(() => publisher.commands).toEqual(['publish', 'quit'])
  })

  it('drops the connection when Redis never becomes ready', async () => {
    channel.publish({ id: 'last words' })
    await expect.poll(() => publisher.open).toBe(true)
    channel.dispose()

    await expect.poll(() => publisher.open, { timeout: 5_000 }).toBe(false)
    expect(publisher.commands).toEqual([])
  })
})

describe('a process shutting down while Redis is unreachable', () => {
  it.concurrent.each([
    [
      'a pub/sub channel',
      `import { createPubSubChannel } from '@/lib/events/pubsub'
      const channel = createPubSubChannel({ channel: 'test', label: 'test' })
      channel.publish({ id: 'last words' })
      channel.dispose()`,
    ],
    [
      'the shared Redis client',
      `import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
      getRedisClient().ping().catch(() => {})
      await closeRedisConnection()`,
    ],
  ])('exits once it has closed %s', async (_closed, script) => {
    /** Nothing listens on port 1. A process that hangs never exits; the timeout kills it and rejects. */
    await promisify(execFile)('bun', ['--no-env-file', '-e', script], {
      cwd: new URL('../../', import.meta.url),
      env: { ...process.env, REDIS_URL: 'redis://127.0.0.1:1' },
      timeout: 25_000,
    })
  })
})
