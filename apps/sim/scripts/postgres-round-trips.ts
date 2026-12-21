import { createServer as createHttpServer } from 'node:http'
import { createConnection, createServer } from 'node:net'
import { createLogger } from '@sim/logger'

/**
 * A TCP relay in front of a test Postgres that counts round trips: each time a client sends after
 * the server last spoke on that connection. It is the total over every connection, whether or not
 * they overlap, so it shows a query added or removed and not two queries run at once. It barely
 * depends on the machine, unlike a duration: only a client sending between two parts of one reply,
 * or a new connection's handshake, can add to it.
 *
 * `GET /` on the control port returns the total so far. Point the app's `DATABASE_URL` at the
 * relay port to have its traffic counted.
 *
 * Requires ROUND_TRIPS_RELAY_PORT, ROUND_TRIPS_CONTROL_PORT and ROUND_TRIPS_DATABASE_URL.
 */
const logger = createLogger('PostgresRoundTrips')

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must be explicitly provided`)
  return value
}

const target = new URL(requiredEnvironment('ROUND_TRIPS_DATABASE_URL'))
const relayPort = Number(requiredEnvironment('ROUND_TRIPS_RELAY_PORT'))
const controlPort = Number(requiredEnvironment('ROUND_TRIPS_CONTROL_PORT'))
let roundTrips = 0

createServer((client) => {
  const server = createConnection({ host: target.hostname, port: Number(target.port || 5432) })
  client.setNoDelay(true)
  server.setNoDelay(true)
  let serverSpokeLast = true
  client.on('data', () => {
    if (serverSpokeLast) roundTrips += 1
    serverSpokeLast = false
  })
  server.on('data', () => {
    serverSpokeLast = true
  })
  client.pipe(server)
  server.pipe(client)
  client.on('error', () => server.destroy())
  server.on('error', () => client.destroy())
}).listen(relayPort, '127.0.0.1')

createHttpServer((_request, response) => {
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ roundTrips }))
}).listen(controlPort, '127.0.0.1')

logger.info('Counting Postgres round trips', { relayPort, controlPort })
