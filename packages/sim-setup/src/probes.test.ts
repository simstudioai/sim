import net, { type AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { redisPing } from './probes'

let server: net.Server | undefined

/** Takes one command off the front of `buffer`, in either form Redis accepts (RESP or inline). */
function takeCommand(buffer: string): { args: string[]; rest: string } | null {
  const lineEnd = buffer.indexOf('\r\n')
  if (lineEnd === -1) return null
  const line = buffer.slice(0, lineEnd)
  let rest = buffer.slice(lineEnd + 2)
  if (!line.startsWith('*')) return { args: line.split(' ').filter(Boolean), rest }

  const args: string[] = []
  for (let remaining = Number(line.slice(1)); remaining > 0; remaining--) {
    const header = /^\$(\d+)\r\n/.exec(rest)
    if (!header) return null
    const start = header[0].length
    const end = start + Number(header[1])
    if (rest.length < end + 2) return null
    args.push(rest.slice(start, end))
    rest = rest.slice(end + 2)
  }
  return { args, rest }
}

/** A Redis that answers PING only to a connection that sent exactly these AUTH arguments. */
async function listenRequiring(credentials: string[]): Promise<number> {
  const listening = net.createServer((socket) => {
    let buffer = ''
    let authenticated = false
    // Byte-per-character, so RESP's byte lengths index the string.
    socket.setEncoding('latin1')
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      buffer += chunk
      for (let next = takeCommand(buffer); next; next = takeCommand(buffer)) {
        buffer = next.rest
        const [name, ...args] = next.args.map((arg) => Buffer.from(arg, 'latin1').toString('utf8'))
        if (name === 'AUTH') {
          authenticated = JSON.stringify(args) === JSON.stringify(credentials)
          socket.write(authenticated ? '+OK\r\n' : '-WRONGPASS invalid username-password pair\r\n')
        } else {
          socket.write(authenticated ? '+PONG\r\n' : '-NOAUTH Authentication required.\r\n')
        }
      }
    })
  })
  server = listening
  await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve))
  return (listening.address() as AddressInfo).port
}

describe('redisPing credentials', () => {
  afterEach(() => {
    server?.close()
    server = undefined
  })

  it.each([
    ['a base64 key, whose = the URL parser escapes', ':c2VjcmV0a2V5=', ['c2VjcmV0a2V5=']],
    ['a percent-encoded password', 'default:p%40ss%2Fw0rd', ['default', 'p@ss/w0rd']],
    ['a percent-encoded username', 'app%40prod:secret', ['app@prod', 'secret']],
    ['a password holding a space and multi-byte text', ':p%C3%A4ss%20word', ['päss word']],
  ])('authenticates with %s', async (_case, userinfo, credentials) => {
    const port = await listenRequiring(credentials)

    await expect(redisPing(`redis://${userinfo}@127.0.0.1:${port}`)).resolves.toEqual({ ok: true })
  })

  it('reports credentials that cannot be decoded as an invalid URL instead of throwing', async () => {
    await expect(redisPing('redis://:50%@127.0.0.1:1')).resolves.toEqual({
      ok: false,
      error: 'invalid REDIS_URL',
    })
  })
})
