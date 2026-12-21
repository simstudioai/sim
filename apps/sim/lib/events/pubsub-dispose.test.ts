import { createServer, type Server } from 'node:net'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { afterEach, expect, it } from 'vitest'
import { createPubSubChannel } from '@/lib/events/pubsub'

let server: Server | undefined

afterEach(() => {
  server?.close()
})

/**
 * A Redis server that holds back its reply to the client's ready check until `ready` resolves, so
 * the real client stays connected but not ready, with its commands queued, for as long as a test
 * needs. Records what each connection sent, by connection name.
 */
async function startRedis(ready: Promise<void>, onReadyCheck: () => void) {
  const received = new Map<string, string[]>()
  server = createServer((socket) => {
    const commands: string[] = []
    socket.on('error', () => {})
    socket.on('data', async (data) => {
      const words = [...data.toString().matchAll(/\$\d+\r\n([^\r]*)\r\n/g)].map(([, word]) => word)
      const named = words.find((word) => /-(pub|sub)$/.test(word))
      if (named) received.set(named, commands)
      for (const word of words.map((entry) => entry.toLowerCase())) {
        if (word === 'info') {
          onReadyCheck()
          await ready
          if (socket.writable) socket.write('$11\r\nloading:0\r\n\r\n')
        } else if (word === 'publish') {
          commands.push(word)
          socket.write(':1\r\n')
        } else if (word === 'quit') {
          commands.push(word)
          socket.end('+OK\r\n')
        } else if (word === 'client') {
          socket.write('+OK\r\n')
        }
      }
    })
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The Redis fixture did not bind')
  redisConfigMockFns.mockGetConfiguredRedisUrl.mockReturnValue(`redis://127.0.0.1:${address.port}`)
  return received
}

it('sends what was published before it quits, when disposed while still connecting', async () => {
  const ready = createDeferred<void>()
  const connecting = createDeferred<void>()
  const received = await startRedis(ready.promise, connecting.resolve)
  const channel = createPubSubChannel<{ id: string }>({ channel: 'test', label: 'test' })

  channel.publish({ id: 'last words' })
  await connecting.promise
  channel.dispose()
  ready.resolve()

  await expect.poll(() => received.get('test-pub')).toEqual(['publish', 'quit'])
})
