/**
 * A meeting's documents across the Socket.IO, Redis and internal HTTP boundaries: the app decides
 * who the owner is, for each socket, and the relay acts on what it says.
 */
import { createServer, type Server as HttpServer } from 'node:http'
import { createLogger } from '@sim/logger'
import { ROOM_ACCESS_REVOKED_EVENT } from '@sim/realtime-protocol/events'
import {
  FILE_DOC_EVENTS,
  FILE_DOC_SCHEMA_VERSION,
  FILE_DOC_SEED,
  type JoinFileDocSuccess,
} from '@sim/realtime-protocol/file-doc'
import { generateId } from '@sim/utils/id'
import { Server } from 'socket.io'
import { io as connect, type Socket } from 'socket.io-client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { startAccessRevalidationSweep } from '@/access-revalidation'
import { env } from '@/env'
import {
  cleanupFileDocForSocket,
  flushAllFileDocRooms,
  setupWorkspaceFileDocHandlers,
} from '@/handlers/file-doc'
import { getFileDocStore, initFileDocStore } from '@/handlers/file-doc-store'
import type { AuthenticatedSocket } from '@/middleware/auth'
import { ROLE_REVALIDATION_TTL_MS } from '@/middleware/permissions'
import { RedisRoomManager } from '@/rooms'
import { createHttpHandler } from '@/routes/http'

const meetingId = generateId()
const owner = { entityType: 'meeting', entityId: meetingId }
const docId = generateId()
const seeded = new Y.Doc()
seeded.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.flag, true)
seeded.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.docIdKey, docId)
const seed = Buffer.from(Y.encodeStateAsUpdate(seeded)).toString('base64')

/** What the app answers for each person: the owner, or a refusal of one kind or another. */
const answers = new Map<string, number>([
  ['owner', 200],
  ['shared', 404],
  ['outsider', 403],
])
const asked: { path: string; actor: string; connection: string; body: Record<string, unknown> }[] =
  []
const clients: Socket[] = []
let app: HttpServer
let http: HttpServer
let io: Server
let manager: RedisRoomManager
let url: string

async function listen(server: HttpServer) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture port')
  return `http://127.0.0.1:${address.port}`
}

beforeAll(async () => {
  await initFileDocStore(env.REDIS_URL)
  app = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const path = request.url ?? ''
    const actor = String(request.headers['x-sim-subject-user-id'])
    const connection = String(request.headers['x-sim-realtime-connection-id'])
    asked.push({ path, actor, connection, body: JSON.parse(text) })
    const status =
      request.headers['x-api-key'] === env.INTERNAL_API_SECRET ? (answers.get(actor) ?? 404) : 401
    const [, part, action] =
      path.match(`^/api/internal/meeting-doc/${meetingId}/(notes|summary)/(\\w+)$`) ?? []
    const bodies: Record<string, unknown> = {
      access: { meetingId, part, docId },
      seed: { update: seed, version: 1 },
      persist: { status: 'persisted', version: 2 },
    }
    response.setHeader('Content-Type', 'application/json')
    response.writeHead(action ? status : 404)
    response.end(JSON.stringify(status === 200 ? bodies[action] : {}))
  })
  env.NEXT_PUBLIC_APP_URL = await listen(app)
  http = createServer()
  io = new Server(http)
  manager = new RedisRoomManager(io, env.REDIS_URL)
  await manager.initialize()
  http.on('request', createHttpHandler(manager, createLogger('MeetingDocFixture')))
  io.on('connection', (socket) => {
    const authed = socket as AuthenticatedSocket
    authed.userId = socket.handshake.auth.actor
    authed.userName = 'Fixture'
    authed.userImage = 'https://fixture.invalid/avatar.png'
    setupWorkspaceFileDocHandlers(authed, manager)
    socket.on('disconnect', () => cleanupFileDocForSocket(socket.id, io))
  })
  url = await listen(http)
})

afterAll(async () => {
  for (const socket of clients) socket.disconnect()
  await flushAllFileDocRooms()
  await new Promise<void>((resolve) => io.close(() => resolve()))
  await new Promise<void>((resolve) => app.close(() => resolve()))
  await getFileDocStore().shutdown()
  await manager.shutdown()
})

async function join(actor: string, target: object) {
  const socket = connect(url, { transports: ['websocket'], auth: { actor } })
  clients.push(socket)
  await new Promise<void>((resolve) => socket.once('connect', resolve))
  const outcome = new Promise<{ joined: JoinFileDocSuccess } | { refused: string }>((resolve) => {
    socket.once(FILE_DOC_EVENTS.JOIN_SUCCESS, (joined) => resolve({ joined }))
    socket.once(FILE_DOC_EVENTS.JOIN_ERROR, ({ code, error, retryable }) =>
      resolve({ refused: `${code} ${error} ${retryable}` })
    )
  })
  socket.emit(FILE_DOC_EVENTS.JOIN, {
    ...target,
    clientId: new Y.Doc().clientID,
    schemaVersion: FILE_DOC_SCHEMA_VERSION,
  })
  return { socket, outcome: await outcome }
}

describe('a meeting’s documents', () => {
  it('open for their owner, whose edits are saved as theirs against the version they opened', async () => {
    const { socket, outcome } = await join('owner', { fileId: 'notes', owner })
    expect(outcome).toMatchObject({ joined: { owner, docId, version: 1, canWrite: true } })
    const edit = new Y.Doc()
    edit.getText('body').insert(0, 'typed')
    const ack = await socket.emitWithAck(FILE_DOC_EVENTS.UPDATE, {
      fileId: 'notes',
      owner,
      docId,
      updateId: generateId(),
      update: Y.encodeStateAsUpdate(edit),
    })
    expect(ack).toMatchObject({ status: 'accepted' })
    await flushAllFileDocRooms()
    const saved = asked.filter(({ path }) => path.endsWith('/persist'))
    expect(saved).toEqual([
      {
        path: `/api/internal/meeting-doc/${meetingId}/notes/persist`,
        actor: 'owner',
        connection: socket.id,
        body: { docState: expect.any(String), expectedVersion: 1 },
      },
    ])
  })

  it('are refused to everyone else in the same words, whatever the reason', async () => {
    const refusals = await Promise.all([
      join('shared', { fileId: 'notes', owner }),
      join('outsider', { fileId: 'notes', owner }),
      join('owner', { fileId: 'notes', owner: { ...owner, entityId: generateId() } }),
    ])
    expect(refusals.map(({ outcome }) => outcome)).toEqual(
      Array(3).fill({ refused: 'NOT_FOUND File not found false' })
    )
  })

  it('are asked for by name only, and nothing else reaches the app', async () => {
    const before = asked.length
    const { outcome } = await join('owner', { fileId: 'transcript', owner })
    expect(outcome).toEqual({ refused: 'INVALID_PAYLOAD Invalid join payload false' })
    expect(asked).toHaveLength(before)
  })

  it('close for a socket whose person is no longer the owner', async () => {
    const { socket, outcome } = await join('owner', { fileId: 'summary', owner })
    expect(outcome).toHaveProperty('joined')
    const revoked = new Promise((resolve) => socket.once(ROOM_ACCESS_REVOKED_EVENT, resolve))
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ROLE_REVALIDATION_TTL_MS + 1 })
    answers.set('owner', 404)
    const sweep = startAccessRevalidationSweep(manager)
    try {
      await sweep.runOnce()
      expect(await revoked).toMatchObject({
        room: { type: 'meeting-doc', id: `${meetingId}/summary` },
      })
    } finally {
      sweep.stop()
      answers.set('owner', 200)
      vi.useRealTimers()
    }
    const ack = await socket.emitWithAck(FILE_DOC_EVENTS.UPDATE, {
      fileId: 'summary',
      owner,
      docId,
      updateId: generateId(),
      update: Y.encodeStateAsUpdate(seeded),
    })
    expect(ack).toMatchObject({ status: 'rejected', code: 'NOT_JOINED' })
  })
})
