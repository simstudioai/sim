import {
  FILE_DOC_EVENTS,
  FILE_DOC_MESSAGE_TYPE,
  FILE_DOC_SCHEMA_VERSION,
  FILE_DOC_SEED,
  FILE_DOC_TIMEOUTS,
} from '@sim/realtime-protocol/file-doc'
import { fileDocAdmissionRoom } from '@sim/realtime-protocol/file-doc-target'
import { ROOM_TYPES } from '@sim/realtime-protocol/rooms'
import { flushMicrotasks } from '@sim/testing/helpers'
import { sleep } from '@sim/utils/helpers'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import type { IRoomManager } from '@/rooms'

const {
  mockFetchFileDocAccess,
  mockFetchFileDocSeed,
  mockFetchFileDocMerge,
  mockFetchFileDocPersist,
} = vi.hoisted(() => ({
  mockFetchFileDocAccess: vi.fn(),
  mockFetchFileDocSeed: vi.fn(),
  mockFetchFileDocMerge: vi.fn(),
  mockFetchFileDocPersist: vi.fn(),
}))

vi.mock('@sim/platform-authz/rooms', () => ({ authorizeRoom: vi.fn() }))

vi.mock('redis', async () => {
  const { makeClient } = await import('@/handlers/fixtures/redis.fixture')
  return { createClient: () => makeClient() }
})

vi.mock('@/handlers/file-doc-app', () => ({
  fetchFileDocAccess: mockFetchFileDocAccess,
  fetchFileDocSeed: mockFetchFileDocSeed,
  fetchFileDocMerge: mockFetchFileDocMerge,
  fetchFileDocPersist: mockFetchFileDocPersist,
}))

import {
  applyMarkdownToLiveFileDoc,
  cleanupFileDocForSocket,
  flushAllFileDocRooms,
  invalidateLiveFileDocument,
  setupWorkspaceFileDocHandlers,
} from '@/handlers/file-doc'
import {
  FileDocInvalidatedError,
  getFileDocStore,
  initFileDocStore,
} from '@/handlers/file-doc-store'
import { createBacking, fakeRedis } from '@/handlers/fixtures/redis.fixture'
import * as permissions from '@/middleware/permissions'
import {
  beginRoomPermissionRead,
  commitRoomPermission,
  ROLE_REVALIDATION_TTL_MS,
} from '@/middleware/permissions'

type Handler = (...payload: unknown[]) => Promise<void> | void

const ROOM_NAME = 'workspace-file-doc:file-1'

interface SentMessage {
  target: string
  except?: string[]
  event: string
  payload: unknown
}

/** An `io` mock that records every server-originated emit with its target/except. */
function createIo(
  deliver?: (message: SentMessage) => void,
  fetchSockets = async () => [...testSockets.values()]
) {
  const sent: SentMessage[] = []
  const emit = (message: SentMessage) => {
    sent.push(message)
    deliver?.(message)
  }
  /** Records `io.in(socketId).socketsLeave(room)` — a socket forced out of a room from outside. */
  const left: { socketId: string; room: string }[] = []
  const channel = (target: string, excluded: string[] = []) => ({
    except: (exclude: string) => channel(target, [...excluded, exclude]),
    emit: (event: string, payload: unknown) => emit({ target, except: excluded, event, payload }),
    fetchSockets,
  })
  const to = vi.fn((target: string) => channel(target))
  const inFn = vi.fn((socketId: string) => ({
    socketsLeave: (room: string) => {
      left.push({ socketId, room })
    },
  }))
  // A single replica: local and adapter broadcasts reach the same clients.
  return {
    io: {
      to,
      in: inFn,
      local: { to },
      sockets: { sockets: testSockets },
      serverSideEmit: vi.fn(),
    } as unknown as IRoomManager['io'],
    sent,
    left,
  }
}

/** Every socket id a test created, so `afterEach` can drop their rooms without a
 * hardcoded list drifting out of sync with the tests. */
const createdSocketIds = new Set<string>()
const testSockets = new Map<string, ReturnType<typeof createSocket>['socket']>()

function createSocket(id: string, overrides?: Record<string, unknown>) {
  createdSocketIds.add(id)
  const handlers: Record<string, Handler> = {}
  const socket = {
    id,
    data: {},
    userId: 'user-1',
    userName: 'Test User',
    // Set so the server's roster resolves the avatar from the socket (never the DB).
    userImage: 'avatar.png',
    disconnected: false,
    on: vi.fn((event: string, handler: Handler) => {
      handlers[event] =
        event === FILE_DOC_EVENTS.JOIN
          ? (payload) =>
              handler({
                schemaVersion: FILE_DOC_SCHEMA_VERSION,
                ...(payload as Record<string, unknown>),
              })
          : handler
    }),
    emit: vi.fn(),
    join: vi.fn(),
    leave: vi.fn(),
    ...overrides,
  }
  testSockets.set(id, socket)
  return { handlers, socket }
}

function createRoomManager(
  io: IRoomManager['io'],
  overrides?: Partial<IRoomManager>
): IRoomManager {
  return {
    isReady: vi.fn().mockReturnValue(true),
    io,
    ...overrides,
  } as unknown as IRoomManager
}

function setup(id: string, io: IRoomManager['io'], socketOverrides?: Record<string, unknown>) {
  const { socket, handlers } = createSocket(id, socketOverrides)
  setupWorkspaceFileDocHandlers(
    socket as unknown as Parameters<typeof setupWorkspaceFileDocHandlers>[0],
    createRoomManager(io)
  )
  return { socket, handlers }
}

const FILE_DOC_FIELD = 'default'

/** Enough turns to drain a fire-and-forget chain (seed, append, persist) through the fake Redis store. */
const SEED_CHAIN_TICKS = 200

/**
 * An encoded Yjs update shaped like the server seed builder's output: some content in the shared
 * `default` type plus the {@link FILE_DOC_SEED} flag, so applying it marks the doc seeded.
 */
function seedResult(
  content: string,
  docId = 'doc-default'
): { update: Uint8Array; version: number } {
  const doc = new Y.Doc()
  doc.getText(FILE_DOC_FIELD).insert(0, content)
  doc.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.flag, true)
  if (docId) doc.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.docIdKey, docId)
  return { update: Y.encodeStateAsUpdate(doc), version: 1 }
}

/** Apply a server sync reply frame (`[SYNC tag][sync message]`) into a fresh client doc. */
function applySyncReply(frameBytes: Uint8Array, doc: Y.Doc): void {
  const decoder = decoding.createDecoder(frameBytes)
  decoding.readVarUint(decoder) // skip the message-type tag
  syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, null)
}

/** Frame a Yjs message with its type tag, exactly as the client provider would. */
function frame(type: number, write: (encoder: encoding.Encoder) => void): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, type)
  write(encoder)
  return encoding.toUint8Array(encoder)
}

/** Build a real awareness frame carrying a single client's state. */
function awarenessFrame(clientId: number, name: string): { frame: Uint8Array; clientId: number } {
  const doc = new Y.Doc()
  // Force a specific clientID so the test can bind/spoof deliberately.
  doc.clientID = clientId
  const awareness = new awarenessProtocol.Awareness(doc)
  awareness.setLocalStateField('user', { name })
  const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [clientId])
  return {
    frame: frame(FILE_DOC_MESSAGE_TYPE.AWARENESS, (e) => encoding.writeVarUint8Array(e, update)),
    clientId,
  }
}

function joinSuccessFileId(socket: { emit: ReturnType<typeof vi.fn> }) {
  const calls = socket.emit.mock.calls.filter(
    (call: unknown[]) => call[0] === FILE_DOC_EVENTS.JOIN_SUCCESS
  )
  const last = calls[calls.length - 1]
  return (last?.[1] as { fileId: string } | undefined)?.fileId
}

describe('setupWorkspaceFileDocHandlers', () => {
  beforeEach(async () => {
    fakeRedis.backing = createBacking()
    await initFileDocStore('redis://fake')
    mockFetchFileDocAccess.mockResolvedValue({
      allowed: true,
      status: 200,
      workspaceId: 'ws-1',
      workspacePermission: 'write',
    })
    mockFetchFileDocSeed.mockResolvedValue(seedResult(''))
    // Default: the merge builder returns a valid no-op (empty-doc) update. Tests exercising copilot
    // merges override it.
    mockFetchFileDocMerge.mockResolvedValue(Y.encodeStateAsUpdate(new Y.Doc()))
    // Default: persist succeeds. Tests asserting conflict/reconcile override this per-case.
    mockFetchFileDocPersist.mockResolvedValue({ status: 'persisted', version: 1 })
  })

  afterEach(async () => {
    // The room store is module-global; drop every room the test's sockets opened.
    const { io } = createIo()
    // Simulate a full disconnect between tests (`endOfLife`) so the module-global join-generation
    // map is cleared and never bleeds a counter into the next test.
    for (const id of createdSocketIds) cleanupFileDocForSocket(id, io, true)
    createdSocketIds.clear()
    testSockets.clear()
    await getFileDocStore().shutdown()
  })

  it('rejects join when the socket is not authenticated', async () => {
    const { io } = createIo()
    const { socket, handlers } = setup('socket-1', io, { userId: undefined, userName: undefined })

    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })

    expect(socket.emit).toHaveBeenCalledWith(
      FILE_DOC_EVENTS.JOIN_ERROR,
      expect.objectContaining({ code: 'AUTHENTICATION_REQUIRED', retryable: false })
    )
  })

  it('fails closed when authorization does not resolve a workspace context', async () => {
    mockFetchFileDocAccess.mockResolvedValueOnce({
      allowed: true,
      status: 200,
      workspacePermission: 'write',
    })
    const { io } = createIo()
    const { socket, handlers } = setup('socket-no-workspace', io)

    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })

    expect(socket.emit).toHaveBeenCalledWith(
      FILE_DOC_EVENTS.JOIN_ERROR,
      expect.objectContaining({ code: 'JOIN_FAILED', retryable: true })
    )
    expect(socket.join).not.toHaveBeenCalled()
  })

  it('acknowledges user updates only after applying them to the joined document', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# Original', 'doc-1'))
    const { io, sent } = createIo()
    const { handlers } = setup('socket-update', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })

    const source = new Y.Doc()
    source.getText(FILE_DOC_FIELD).insert(0, 'acknowledged edit')
    const acknowledge = vi.fn()
    sent.length = 0

    await handlers[FILE_DOC_EVENTS.UPDATE](
      {
        fileId: 'file-1',
        docId: 'doc-1',
        updateId: 'update-1',
        update: Y.encodeStateAsUpdate(source),
      },
      acknowledge
    )

    await vi.waitFor(() =>
      expect(acknowledge).toHaveBeenCalledWith({ status: 'accepted', updateId: 'update-1' })
    )
    expect(sent).toContainEqual(
      expect.objectContaining({
        target: ROOM_NAME,
        event: FILE_DOC_EVENTS.MESSAGE,
      })
    )
    source.destroy()
  })

  it('keeps a room alive until an acknowledged update finishes appending', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# Original', 'doc-1'))
    let resolveAppend: () => void = () => {}
    const append = new Promise<void>((resolve) => {
      resolveAppend = resolve
    })
    const publish = vi
      .spyOn(getFileDocStore(), 'publishClientUpdateAndWait')
      .mockReturnValue(append)
    const { io } = createIo()
    const { handlers } = setup('socket-update-leave', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    const source = new Y.Doc()
    source.getText(FILE_DOC_FIELD).insert(0, 'accepted before leave')
    const acknowledge = vi.fn()

    handlers[FILE_DOC_EVENTS.UPDATE](
      {
        fileId: 'file-1',
        docId: 'doc-1',
        updateId: 'update-leave',
        update: Y.encodeStateAsUpdate(source),
      },
      acknowledge
    )
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    handlers[FILE_DOC_EVENTS.LEAVE]({ fileId: 'file-1' })
    resolveAppend()

    await vi.waitFor(() =>
      expect(acknowledge).toHaveBeenCalledWith({
        status: 'accepted',
        updateId: 'update-leave',
      })
    )
    publish.mockRestore()
    source.destroy()
  })

  it('rejects a generation-fenced update as a durable document replacement', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# Original', 'doc-1'))
    const publish = vi
      .spyOn(getFileDocStore(), 'publishClientUpdateAndWait')
      .mockRejectedValue(new FileDocInvalidatedError())
    const { io } = createIo()
    const { handlers } = setup('socket-replaced-update', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    const source = new Y.Doc()
    source.getText(FILE_DOC_FIELD).insert(0, 'stale edit')
    const acknowledge = vi.fn()

    await handlers[FILE_DOC_EVENTS.UPDATE](
      {
        fileId: 'file-1',
        docId: 'doc-1',
        updateId: 'update-replaced',
        update: Y.encodeStateAsUpdate(source),
      },
      acknowledge
    )

    expect(acknowledge).toHaveBeenCalledWith({
      status: 'rejected',
      code: 'DOCUMENT_REPLACED',
      retryable: false,
      updateId: 'update-replaced',
    })
    publish.mockRestore()
    source.destroy()
  })

  it.each(['before append', 'during append', 'during append and reseed'] as const)(
    'rejects a document invalidated %s without applying or relaying its stale update',
    async (timing) => {
      mockFetchFileDocSeed.mockResolvedValue(seedResult('Original', 'doc-race'))
      const { io, sent } = createIo()
      const { handlers } = setup('socket-generation-race', io)
      await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
      const store = getFileDocStore()
      let finishAppend!: () => void
      const pendingAppend = new Promise<void>((resolve) => {
        finishAppend = resolve
      })
      const publish =
        timing !== 'before append'
          ? vi.spyOn(store, 'publishClientUpdateAndWait').mockReturnValueOnce(pendingAppend)
          : undefined
      const source = new Y.Doc()
      source.getText(FILE_DOC_FIELD).insert(0, 'Stale text')
      const acknowledge = vi.fn()
      try {
        if (timing === 'before append')
          await invalidateLiveFileDocument({ type: 'workspace-file-doc', id: 'file-1' }, 2)
        sent.length = 0
        handlers[FILE_DOC_EVENTS.UPDATE](
          {
            fileId: 'file-1',
            docId: 'doc-race',
            updateId: 'update-race',
            update: Y.encodeStateAsUpdate(source),
          },
          acknowledge
        )
        if (timing !== 'before append') {
          expect(publish).toHaveBeenCalledTimes(1)
          await invalidateLiveFileDocument({ type: 'workspace-file-doc', id: 'file-1' }, 2)
          if (timing === 'during append and reseed') {
            mockFetchFileDocSeed.mockResolvedValue({
              ...seedResult('Replacement', 'doc-new'),
              version: 2,
            })
            const fresh = setup('socket-generation-fresh', io)
            await fresh.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 2 })
            expect(fresh.socket.emit).toHaveBeenCalledWith(
              FILE_DOC_EVENTS.JOIN_SUCCESS,
              expect.objectContaining({ docId: 'doc-new' })
            )
            sent.length = 0
          }
          finishAppend()
        }
        await vi.waitFor(() =>
          expect(acknowledge).toHaveBeenCalledWith({
            status: 'rejected',
            code: 'DOCUMENT_REPLACED',
            retryable: false,
            updateId: 'update-race',
          })
        )
        expect(sent).toHaveLength(0)
      } finally {
        finishAppend()
        publish?.mockRestore()
        source.destroy()
      }
    }
  )

  it('does not re-enter the room when access was revoked while the join was in flight', async () => {
    // The sweep records a revocation before it evicts, so a join whose authorize
    // completed just before that must not put the socket back in the document.
    const { io } = createIo()
    const { socket, handlers } = setup('socket-race', io, { userId: 'user-race' })

    mockFetchFileDocAccess.mockImplementation(async () => {
      // Simulate the revocation landing between this join's authorize and its commit,
      // exactly as the sweep would record it.
      commitRoomPermission(
        'user-race',
        { type: ROOM_TYPES.WORKSPACE_FILE_DOC, id: 'file-1' },
        null,
        beginRoomPermissionRead()
      )
      return { allowed: true, status: 200, workspaceId: 'ws-1', workspacePermission: 'write' }
    })

    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    expect(socket.emit).toHaveBeenCalledWith(
      FILE_DOC_EVENTS.JOIN_ERROR,
      expect.objectContaining({ code: 'ACCESS_DENIED', retryable: false })
    )
    expect(socket.join).not.toHaveBeenCalled()
    expect(joinSuccessFileId(socket)).toBeUndefined()
  })

  it('re-reads access when the cached decision expired mid-join, instead of failing open', async () => {
    // A join stalled longer than the cache TTL: the sweep's denial is recorded with a
    // later read ticket (so this join's own allow is correctly dropped) but has since
    // expired. Peeking the cache would read that as "unknown" and let the socket back
    // into the document, so the join must re-resolve against the database.
    vi.useFakeTimers()
    try {
      const room = { type: ROOM_TYPES.WORKSPACE_FILE_DOC, id: 'file-stale' }
      const { io } = createIo()
      const { socket, handlers } = setup('socket-stale', io, { userId: 'user-stale' })

      mockFetchFileDocAccess
        // This join's own authorize saw the pre-revocation state, and the sweep records
        // the revocation (later read ticket) while it is still in flight.
        .mockImplementationOnce(async () => {
          commitRoomPermission('user-stale', room, null, beginRoomPermissionRead())
          await sleep(31_000)
          return { allowed: true, status: 200, workspaceId: 'ws-1', workspacePermission: 'write' }
        })
        // The authoritative current answer: access is gone.
        .mockResolvedValue({
          allowed: false,
          status: 403,
          workspaceId: 'ws-1',
          workspacePermission: null,
        })

      const joining = handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-stale', clientId: 1 })
      await vi.advanceTimersByTimeAsync(31_000)
      await joining

      expect(socket.emit).toHaveBeenCalledWith(
        FILE_DOC_EVENTS.JOIN_ERROR,
        expect.objectContaining({ code: 'ACCESS_DENIED', retryable: false })
      )
      expect(socket.join).not.toHaveBeenCalled()
      expect(joinSuccessFileId(socket)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does NOT persist a seeded-but-unedited doc on last disconnect (no clobber of a concurrent write)', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
    const { io } = createIo()
    const { handlers } = setup('socket-1', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS) // let the seed apply

    // Last collaborator leaves without ever editing — projecting this seed back over the file could
    // clobber a concurrent copilot write, so the final flush must NOT persist.
    cleanupFileDocForSocket('socket-1', io, true)
    await flushMicrotasks(SEED_CHAIN_TICKS)
    expect(mockFetchFileDocPersist).not.toHaveBeenCalled()
  })

  it('persists on last disconnect once a genuine user edit has landed', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
    const { io } = createIo()
    const { handlers } = setup('socket-1', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    // A real user edit (socket-origin sync update) marks the doc dirty.
    const edit = new Y.Doc()
    edit.getText(FILE_DOC_FIELD).insert(0, 'user typed this')
    await handlers[FILE_DOC_EVENTS.MESSAGE](
      frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) =>
        syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(edit))
      )
    )
    await flushMicrotasks(SEED_CHAIN_TICKS)

    cleanupFileDocForSocket('socket-1', io, true)
    await flushMicrotasks(SEED_CHAIN_TICKS)
    expect(mockFetchFileDocPersist).toHaveBeenCalled()
  })

  it('drains an accepted update still appending when the last socket closes', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server', 'shutdown-doc'))
    const { io } = createIo()
    const { handlers } = setup('socket-closing-update', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    const store = getFileDocStore()
    const appendToStream = store.publishClientUpdateAndWait.bind(store)
    let finishAppend!: () => void
    const appendGate = new Promise<void>((resolve) => {
      finishAppend = resolve
    })
    const append = vi
      .spyOn(store, 'publishClientUpdateAndWait')
      .mockImplementationOnce(async (...args) => {
        await appendGate
        return appendToStream(...args)
      })
    const edit = new Y.Doc()
    edit.getText(FILE_DOC_FIELD).insert(0, 'accepted before socket close')
    const ack = vi.fn()
    handlers[FILE_DOC_EVENTS.UPDATE](
      {
        fileId: 'file-1',
        docId: 'shutdown-doc',
        updateId: 'shutdown-update',
        update: Y.encodeStateAsUpdate(edit),
      },
      ack
    )
    cleanupFileDocForSocket('socket-closing-update', io, true)
    const completed = vi.fn()
    const flush = flushAllFileDocRooms().then(completed)
    await flushMicrotasks(SEED_CHAIN_TICKS)
    expect(completed).not.toHaveBeenCalled()
    expect(mockFetchFileDocPersist).not.toHaveBeenCalled()
    finishAppend()
    await flush
    expect(ack).toHaveBeenCalledWith({ status: 'accepted', updateId: 'shutdown-update' })
    expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(1)
    const persisted = new Y.Doc()
    Y.applyUpdate(persisted, mockFetchFileDocPersist.mock.calls[0][3])
    expect(persisted.getText(FILE_DOC_FIELD).toString()).toContain('accepted before socket close')
    append.mockRestore()
    edit.destroy()
    persisted.destroy()
  })

  it('drops document frames and evicts once the editor loses write access mid-session', async () => {
    // The join-time check is not a standing right: a collaborator downgraded to `read`
    // (or removed) must stop landing durable edits on the socket they already hold.
    // A distinct user/file so the recorded revocation — written under fake timers, so it
    // outlives this test in real time — cannot leak into siblings through the
    // module-global role cache.
    vi.useFakeTimers()
    try {
      mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
      const { io, sent } = createIo()
      const { socket, handlers } = setup('socket-revoked', io, { userId: 'user-revoked' })
      await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-revoked', clientId: 1 })
      await vi.advanceTimersByTimeAsync(0)

      // Access is downgraded to read-only, and the cached join-time decision expires.
      mockFetchFileDocAccess.mockResolvedValue({
        allowed: false,
        status: 403,
        workspaceId: 'ws-1',
        workspacePermission: 'read',
      })
      await vi.advanceTimersByTimeAsync(31_000)

      const edit = new Y.Doc()
      edit.getText(FILE_DOC_FIELD).insert(0, 'edit after revocation')
      const editFrame = async () =>
        await handlers[FILE_DOC_EVENTS.MESSAGE](
          frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) =>
            syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(edit))
          )
        )

      // The first frame after expiry finds nothing cached, so it is accepted and kicks
      // off the authoritative re-read (never a synchronous DB wait on the relay path).
      editFrame()
      await vi.advanceTimersByTimeAsync(0)

      // The next frame is gated on the now-authoritative denial: dropped, and the socket
      // is evicted rather than left holding the room.
      editFrame()
      await vi.advanceTimersByTimeAsync(0)

      expect(socket.emit).toHaveBeenCalledWith(
        'room-access-revoked',
        expect.objectContaining({ room: { type: 'workspace-file-doc', id: 'file-revoked' } })
      )
      expect(socket.leave).toHaveBeenCalledWith('workspace-file-doc:file-revoked')

      // The binding is gone, so every later frame is inert — nothing is applied and
      // nothing reaches the room.
      const sentAfterEviction = sent.length
      const emitsAfterEviction = socket.emit.mock.calls.length
      editFrame()
      await vi.advanceTimersByTimeAsync(0)
      expect(sent.length).toBe(sentAfterEviction)
      expect(socket.emit.mock.calls.length).toBe(emitsAfterEviction)
    } finally {
      vi.useRealTimers()
    }
  })

  it('publishes write access to a socket only when it changes, not on every frame', async () => {
    // A distinct user/file: role decisions recorded under fake timers outlive this test.
    vi.useFakeTimers()
    try {
      const { io } = createIo()
      const { socket, handlers } = setup('socket-capability', io, { userId: 'user-capability' })
      await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-capability', clientId: 7 })
      await vi.advanceTimersByTimeAsync(0)
      const presence = awarenessFrame(7, 'Capability').frame
      const sendFrames = async () => {
        for (let sent = 0; sent < 3; sent++) {
          void handlers[FILE_DOC_EVENTS.MESSAGE](presence)
          await vi.advanceTimersByTimeAsync(0)
        }
      }
      const published = () =>
        socket.emit.mock.calls
          .filter(([event]) => event === FILE_DOC_EVENTS.PERMISSION)
          .map(([, payload]) => (payload as { canWrite: boolean }).canWrite)
      const changeRole = async (workspacePermission: 'read' | 'write') => {
        mockFetchFileDocAccess.mockResolvedValue({
          allowed: true,
          status: 200,
          workspaceId: 'ws-1',
          workspacePermission,
        })
        await vi.advanceTimersByTimeAsync(ROLE_REVALIDATION_TTL_MS + 1_000)
      }

      await sendFrames()
      expect(published()).toEqual([true])

      await changeRole('read')
      await sendFrames()
      expect(published()).toEqual([true, false])

      await changeRole('write')
      await sendFrames()
      expect(published()).toEqual([true, false, true])
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells an admitted writer it can write even if its cached role lapses before the reply', async () => {
    // A distinct user/file: role decisions recorded under fake timers outlive this test.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { io } = createIo()
      const data: Record<string, unknown> = {}
      // Registration records presence just before the reply; expire the role cache right there.
      Object.defineProperty(data, 'fileDocPresence', {
        set: () => vi.setSystemTime(Date.now() + ROLE_REVALIDATION_TTL_MS + 1),
      })
      const { socket, handlers } = setup('socket-lapse', io, { userId: 'user-lapse', data })
      await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-lapse', clientId: 9 })

      expect(socket.emit).toHaveBeenCalledWith(
        FILE_DOC_EVENTS.JOIN_SUCCESS,
        expect.objectContaining({ fileId: 'file-lapse', canWrite: true })
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('applies + fans out an agent-streamed frame (SYNC_NO_PERSIST) but never persists it', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
    const { io, sent } = createIo()
    const { handlers } = setup('socket-1', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    const before = sent.length
    const edit = new Y.Doc()
    edit.getText(FILE_DOC_FIELD).insert(0, 'agent streamed this')
    await handlers[FILE_DOC_EVENTS.MESSAGE](
      frame(FILE_DOC_MESSAGE_TYPE.SYNC_NO_PERSIST, (e) =>
        syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(edit))
      )
    )
    await flushMicrotasks(SEED_CHAIN_TICKS)

    // It fans out to the WHOLE room — no socket excluded — so peers AND a same-socket sibling provider see
    // the stream live (the emitting provider no-ops on its own echo).
    const fanout = sent
      .slice(before)
      .filter((m) => m.event === FILE_DOC_EVENTS.MESSAGE && !m.except?.includes('socket-1'))
    expect(fanout.length).toBeGreaterThan(0)

    // ...but it must NOT mark the doc dirty: a last-disconnect flush never persists agent content (the
    // copilot's final edit_content write is the authoritative durable persist).
    cleanupFileDocForSocket('socket-1', io, true)
    await flushMicrotasks(SEED_CHAIN_TICKS)
    expect(mockFetchFileDocPersist).not.toHaveBeenCalled()
  })

  it('stops on a persist conflict without clobbering (single attempt, durable left authoritative)', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
    // A persist reports an out-of-band change (If-Match conflict). The relay must NOT re-persist against
    // the current stream (the external write commits durable before its chokepoint merge lands, so a
    // re-persist could clobber it) — it stops after a single attempt and leaves the durable file
    // authoritative; a later flush projects the converged stream once the merge lands.
    mockFetchFileDocPersist.mockResolvedValue({
      status: 'conflict',
    })
    const { io } = createIo()
    const { handlers } = setup('socket-1', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    const edit = new Y.Doc()
    edit.getText(FILE_DOC_FIELD).insert(0, 'user typed this')
    await handlers[FILE_DOC_EVENTS.MESSAGE](
      frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) =>
        syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(edit))
      )
    )
    await flushMicrotasks(SEED_CHAIN_TICKS)

    // The conflict is handled gracefully: the persist is attempted exactly once (never silently skipped,
    // never retried against a possibly-behind stream) and the durable file is left authoritative.
    cleanupFileDocForSocket('socket-1', io, true)
    await flushMicrotasks(SEED_CHAIN_TICKS)
    expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(1)
  })

  /** Joins a fresh room under fake timers; `type` sends one user edit to it. */
  async function joinForPersist(id: string) {
    const { io } = createIo()
    const { handlers } = setup(`socket-${id}`, io, { userId: `user-${id}` })
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: `file-${id}`, clientId: 1 })
    await vi.advanceTimersByTimeAsync(0)
    const type = async (text: string) => {
      const edit = new Y.Doc()
      edit.getText(FILE_DOC_FIELD).insert(0, text)
      await handlers[FILE_DOC_EVENTS.MESSAGE](
        frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) =>
          syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(edit))
        )
      )
    }
    // The fake store keeps keys forever; Redis expires each attempt's cluster persist window.
    const expireWindow = () =>
      fakeRedis.backing?.kv.delete(`filedoc:persistlock:workspace-file-doc:file-${id}`)
    const leave = async () => {
      cleanupFileDocForSocket(`socket-${id}`, io, true)
      await vi.advanceTimersByTimeAsync(0)
    }
    return { type, expireWindow, leave }
  }

  it.each([
    ['fails', () => Promise.reject(new Error('ECONNRESET: The socket connection was closed'))],
    ['is deferred', () => Promise.resolve({ status: 'deferred' as const })],
  ])(
    'writes the edits again after a debounced persist %s, without waiting for another edit',
    async (_name, firstAttempt) => {
      // The room may see no further edit to schedule the next write.
      vi.useFakeTimers()
      try {
        mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
        mockFetchFileDocPersist
          .mockImplementationOnce(firstAttempt)
          .mockResolvedValue({ status: 'persisted', version: 2 })
        const room = await joinForPersist('persist-retry')
        await room.type('last edit before the failed write')
        await vi.advanceTimersByTimeAsync(5_000)
        expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(1)

        await vi.advanceTimersByTimeAsync(FILE_DOC_TIMEOUTS.persistRequestMs)
        room.expireWindow()
        await vi.advanceTimersByTimeAsync(10_000)
        expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(2)
        const persisted = new Y.Doc()
        Y.applyUpdate(persisted, mockFetchFileDocPersist.mock.calls[1][3])
        expect(persisted.getText(FILE_DOC_FIELD).toString()).toContain(
          'last edit before the failed write'
        )
        persisted.destroy()
        await room.leave()
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('keeps the debounce of an edit made while the persist that failed was in flight', async () => {
    vi.useFakeTimers()
    try {
      mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
      const room = await joinForPersist('persist-inflight')
      mockFetchFileDocPersist
        .mockImplementationOnce(async () => {
          await sleep(3_000)
          room.expireWindow()
          throw new Error('ECONNRESET: The socket connection was closed')
        })
        .mockResolvedValue({ status: 'persisted', version: 2 })
      await room.type('first edit')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(1)

      // The write is still in flight; this edit schedules its own debounced persist at +5s, and the
      // failure must not push it back to a retry delay (at least 4s after the failure lands at +3s).
      await vi.advanceTimersByTimeAsync(1_000)
      await room.type('edit during the failing write')
      await vi.advanceTimersByTimeAsync(5_500)
      expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(2)
      await room.leave()
    } finally {
      vi.useRealTimers()
    }
  })

  it('backs off a persist the app keeps refusing, and starts over once one lands', async () => {
    vi.useFakeTimers()
    try {
      mockFetchFileDocSeed.mockResolvedValue(seedResult('# From server'))
      const room = await joinForPersist('persist-backoff')
      // Each attempt's cluster window has expired by the next one, as it would in Redis.
      mockFetchFileDocPersist.mockImplementation(async () => {
        room.expireWindow()
        throw new Error('Persist failed for file file-persist-backoff: 413')
      })

      // The first write at the debounce, then retries about 5, 10, 20 and 40 seconds apart: the fifth
      // attempt comes after a minute, where retrying on the debounce alone reaches it in ~25 seconds.
      await room.type('refused edit')
      let elapsed = 0
      while (mockFetchFileDocPersist.mock.calls.length < 5 && elapsed < 120_000) {
        await vi.advanceTimersByTimeAsync(1_000)
        elapsed += 1_000
      }
      expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(5)
      expect(elapsed).toBeGreaterThanOrEqual(60_000)

      // Typing without a pause 25 seconds into that long backoff (the next retry is at least 64
      // seconds out) neither writes at once nor waits out the backoff: it saves within the max-wait.
      await vi.advanceTimersByTimeAsync(25_000)
      expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(5)
      mockFetchFileDocPersist.mockImplementationOnce(async () => {
        room.expireWindow()
        return { status: 'persisted', version: 2 }
      })
      for (let second = 0; second < 21; second += 3) {
        await room.type(`edit during the backoff ${second}`)
        await vi.advanceTimersByTimeAsync(second === 0 ? 1_000 : 3_000)
        if (second === 0) {
          expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(5)
          await vi.advanceTimersByTimeAsync(2_000)
        }
      }
      expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(6)

      // That write landed and cleared the backoff, so the next failure retries on the debounce.
      await room.type('edit after recovery')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(7)
      await vi.advanceTimersByTimeAsync(6_000)
      expect(mockFetchFileDocPersist).toHaveBeenCalledTimes(8)
      await room.leave()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['write', 'read', null] as const)(
    'withholds document and presence broadcasts until final authorization resolves to %s',
    async (permission) => {
      mockFetchFileDocSeed.mockResolvedValue(seedResult('# Private', 'doc-private'))
      const memberships = new Set<string>()
      let pending: ReturnType<typeof setup>
      const { io } = createIo(({ target, event, payload }) => {
        if (memberships.has(target)) pending.socket.emit(event, payload)
      })
      pending = setup('socket-pending-authorization', io, {
        join: vi.fn((name: string) => {
          memberships.add(name)
        }),
        leave: vi.fn((name: string) => {
          memberships.delete(name)
        }),
      })
      let resolvePermission!: (value: 'write' | 'read' | null) => void
      const authorization = new Promise<'write' | 'read' | null>((resolve) => {
        resolvePermission = resolve
      })
      const guard = vi
        .spyOn(permissions, 'resolveCurrentRoomPermission')
        .mockResolvedValueOnce('write')
        .mockImplementationOnce(() => authorization)
      const joining = pending.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
      try {
        await vi.waitFor(() => expect(guard).toHaveBeenCalledTimes(2))
        const content = frame(FILE_DOC_MESSAGE_TYPE.SYNC, (encoder) =>
          syncProtocol.writeUpdate(encoder, seedResult('# Private update').update)
        )
        io.local.to(ROOM_NAME).emit(FILE_DOC_EVENTS.MESSAGE, content)
        io.to(ROOM_NAME).emit(
          FILE_DOC_EVENTS.MESSAGE,
          new Uint8Array([FILE_DOC_MESSAGE_TYPE.AWARENESS])
        )
        io.to(ROOM_NAME).emit(FILE_DOC_EVENTS.PRESENCE, [{ userId: 'private-peer' }])
        expect(pending.socket.emit).not.toHaveBeenCalledWith(
          FILE_DOC_EVENTS.MESSAGE,
          expect.anything()
        )
        expect(pending.socket.emit).not.toHaveBeenCalledWith(
          FILE_DOC_EVENTS.PRESENCE,
          expect.anything()
        )
        expect(memberships.has(ROOM_NAME)).toBe(false)
        resolvePermission(permission)
        await joining
        expect(memberships.has(ROOM_NAME)).toBe(permission !== null)
        if (permission !== null) {
          expect(joinSuccessFileId(pending.socket)).toBe('file-1')
          expect(pending.socket.emit).toHaveBeenCalledWith(
            FILE_DOC_EVENTS.MESSAGE,
            expect.any(Uint8Array)
          )
        } else {
          expect(joinSuccessFileId(pending.socket)).toBeUndefined()
          expect(pending.socket.emit).toHaveBeenCalledWith(
            FILE_DOC_EVENTS.JOIN_ERROR,
            expect.objectContaining({ code: 'ACCESS_DENIED', retryable: false })
          )
        }
      } finally {
        resolvePermission(permission)
        await joining
        guard.mockRestore()
      }
    }
  )

  it.each(['revoked', 'expired', 'unchanged'] as const)(
    'checks %s access after an asynchronous content-room join',
    async (access) => {
      mockFetchFileDocSeed.mockResolvedValue(seedResult('# Private', 'doc-private'))
      const { io } = createIo()
      const memberships = new Set<string>()
      let finishSubscription!: () => void
      const subscription = new Promise<void>((resolve) => {
        finishSubscription = resolve
      })
      const pending = setup('socket-content-subscription-access', io, {
        join: vi.fn((name: string) => {
          if (name === ROOM_NAME)
            return subscription.then(() => {
              memberships.add(name)
            })
          memberships.add(name)
        }),
        leave: vi.fn((name: string) => memberships.delete(name)),
      })
      const clock = vi.spyOn(Date, 'now')
      const joining = pending.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
      try {
        await vi.waitFor(() => expect(pending.socket.join).toHaveBeenCalledWith(ROOM_NAME))
        expect(joinSuccessFileId(pending.socket)).toBeUndefined()
        if (access === 'revoked') {
          commitRoomPermission(
            'user-1',
            { type: ROOM_TYPES.WORKSPACE_FILE_DOC, id: 'file-1' },
            null,
            beginRoomPermissionRead()
          )
        } else if (access === 'expired') {
          clock.mockReturnValue(Date.now() + ROLE_REVALIDATION_TTL_MS + 1)
        }
        finishSubscription()
        await joining
        expect(memberships.has(fileDocAdmissionRoom({ fileId: 'file-1' }))).toBe(false)
        expect(memberships.has(ROOM_NAME)).toBe(access === 'unchanged')
        if (access === 'unchanged') {
          expect(joinSuccessFileId(pending.socket)).toBe('file-1')
        } else {
          expect(joinSuccessFileId(pending.socket)).toBeUndefined()
          expect(pending.socket.emit).toHaveBeenCalledWith(
            FILE_DOC_EVENTS.JOIN_ERROR,
            expect.objectContaining({
              code: access === 'revoked' ? 'ACCESS_DENIED' : 'JOIN_FAILED',
              retryable: access === 'expired',
            })
          )
          expect(pending.socket.emit).not.toHaveBeenCalledWith(
            FILE_DOC_EVENTS.MESSAGE,
            expect.anything()
          )
          expect(pending.socket.emit).not.toHaveBeenCalledWith(
            FILE_DOC_EVENTS.PRESENCE,
            expect.anything()
          )
        }
      } finally {
        clock.mockRestore()
        finishSubscription()
        await joining
      }
    }
  )

  it('seeds once across concurrent joiners, and every one of them waits for that seed', async () => {
    // Keep the first seed fetch IN FLIGHT so the doc is still unseeded when the second socket joins:
    // that forces the dedup onto the in-flight seed rather than `isDocSeeded`. Both joins must WAIT
    // for it — a joiner answered before the seed would be handed an empty document and would then
    // watch the content arrive as a live update.
    let resolveSeed: (v: { update: Uint8Array; version: number } | null) => void = () => {}
    mockFetchFileDocSeed.mockReturnValueOnce(new Promise((resolve) => (resolveSeed = resolve)))
    const { io } = createIo()
    const a = setup('socket-a', io)
    const b = setup('socket-b', io)

    const joinA = a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    const joinB = b.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 2 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    // The second join found the seed already in flight, so it does not start another one — and
    // neither join has been answered yet.
    expect(mockFetchFileDocSeed).toHaveBeenCalledTimes(1)
    expect(joinSuccessFileId(a.socket)).toBeUndefined()
    expect(joinSuccessFileId(b.socket)).toBeUndefined()

    resolveSeed(seedResult('# From server'))
    await Promise.all([joinA, joinB])
    expect(mockFetchFileDocSeed).toHaveBeenCalledTimes(1)

    // The joiner that never triggered the fetch is served the seeded document all the same.
    b.socket.emit.mockClear()
    await b.handlers[FILE_DOC_EVENTS.MESSAGE](
      frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) => syncProtocol.writeSyncStep1(e, new Y.Doc()))
    )
    const reply = b.socket.emit.mock.calls.find(
      ([event, payload]) => event === FILE_DOC_EVENTS.MESSAGE && payload instanceof Uint8Array
    )
    const clientDoc = new Y.Doc()
    applySyncReply(reply?.[1] as Uint8Array, clientDoc)
    expect(clientDoc.getText(FILE_DOC_FIELD).toString()).toBe('# From server')
  })

  it('rejects a missing seed without publishing an editable blank room and releases its lock', async () => {
    mockFetchFileDocSeed.mockResolvedValueOnce(null)
    const { io, sent } = createIo()
    const { socket, handlers } = setup('socket-missing-seed', io)
    const release = vi.spyOn(getFileDocStore(), 'releaseSeedLock')
    const seed = vi.spyOn(getFileDocStore(), 'seedIfEmpty')
    try {
      await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
      expect(socket.emit).toHaveBeenCalledWith(
        FILE_DOC_EVENTS.JOIN_ERROR,
        expect.objectContaining({ code: 'NOT_FOUND', retryable: false })
      )
      expect(socket.emit).not.toHaveBeenCalledWith(FILE_DOC_EVENTS.JOIN_SUCCESS, expect.anything())
      expect(socket.emit).not.toHaveBeenCalledWith(FILE_DOC_EVENTS.MESSAGE, expect.anything())
      expect(socket.join).not.toHaveBeenCalled()
      expect(sent.some(({ event }) => event === FILE_DOC_EVENTS.PRESENCE)).toBe(false)
      expect(seed).not.toHaveBeenCalled()
      expect(release).toHaveBeenCalledOnce()

      await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 2 })
      expect(socket.emit).toHaveBeenCalledWith(
        FILE_DOC_EVENTS.JOIN_SUCCESS,
        expect.objectContaining({ docId: 'doc-default' })
      )
    } finally {
      release.mockRestore()
      seed.mockRestore()
    }
  })

  it('attaches a client only once the document is whole — no empty sync, no frames before it', async () => {
    // The room assembles itself into the same doc that fans updates out to its room, so a socket
    // attached mid-assembly receives the document's history rather than the document. Nothing about
    // the client exists in the room until the seed has landed: no membership, no sync, and any frame
    // it sends meanwhile is not applied.
    let resolveSeed: (v: { update: Uint8Array; version: number } | null) => void = () => {}
    mockFetchFileDocSeed.mockReturnValueOnce(new Promise((resolve) => (resolveSeed = resolve)))
    const { io } = createIo()
    const { socket, handlers } = setup('socket-1', io)
    const joining = handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    expect(socket.join).not.toHaveBeenCalled()
    expect(joinSuccessFileId(socket)).toBeUndefined()
    expect(
      socket.emit.mock.calls.some(
        ([event, payload]) => event === FILE_DOC_EVENTS.MESSAGE && payload instanceof Uint8Array
      )
    ).toBe(false)

    // A document frame sent before the join was answered reaches an unbound socket and is dropped.
    const early = new Y.Doc()
    early.getText(FILE_DOC_FIELD).insert(0, 'too early')
    await handlers[FILE_DOC_EVENTS.MESSAGE](
      frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) =>
        syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(early))
      )
    )

    resolveSeed(seedResult('# Seeded'))
    await joining
    expect(joinSuccessFileId(socket)).toBe('file-1')

    // The first thing the client is served is the finished document — content and seed flag together.
    socket.emit.mockClear()
    await handlers[FILE_DOC_EVENTS.MESSAGE](
      frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) => syncProtocol.writeSyncStep1(e, new Y.Doc()))
    )
    const reply = socket.emit.mock.calls.find(
      ([event, payload]) => event === FILE_DOC_EVENTS.MESSAGE && payload instanceof Uint8Array
    )
    const clientDoc = new Y.Doc()
    applySyncReply(reply?.[1] as Uint8Array, clientDoc)
    expect(clientDoc.getMap(FILE_DOC_SEED.configMap).get(FILE_DOC_SEED.flag)).toBe(true)
    expect(clientDoc.getText(FILE_DOC_FIELD).toString()).toBe('# Seeded')
  })

  it('rejects a stale versioned merge (not newer than the synced version) without regressing the doc', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# Original')) // seed version 1
    const { io } = createIo()
    const { handlers } = setup('socket-1', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    mockFetchFileDocMerge.mockResolvedValue(Y.encodeStateAsUpdate(new Y.Doc()))

    // A newer durable version lands and is recorded as the synced version.
    expect(
      await applyMarkdownToLiveFileDoc({ type: 'workspace-file-doc', id: 'file-1' }, '# newer', {
        version: 100,
      })
    ).toBe('applied')
    mockFetchFileDocMerge.mockClear()

    // An older durable version arriving out of order (e.g. a concurrent write on another process) is
    // stale: skipped before any diff is computed, so the live doc never regresses to older content and
    // no diff is published that a later persist could write back.
    expect(
      await applyMarkdownToLiveFileDoc(
        { type: 'workspace-file-doc', id: 'file-1' },
        '# older, stale',
        { version: 50 }
      )
    ).toBe('stale')
    // The same version is idempotent — also skipped.
    expect(
      await applyMarkdownToLiveFileDoc(
        { type: 'workspace-file-doc', id: 'file-1' },
        '# same version',
        { version: 100 }
      )
    ).toBe('stale')
    expect(mockFetchFileDocMerge).not.toHaveBeenCalled()
  })

  it('serializes concurrent merges for the same file (second waits for the first)', async () => {
    mockFetchFileDocSeed.mockResolvedValue(seedResult('# Original'))
    const { io } = createIo()
    const { handlers } = setup('socket-1', io)
    await handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await flushMicrotasks(SEED_CHAIN_TICKS)

    // First merge is left in flight; the second must not start its own fetch until the first finishes.
    const noOpUpdate = Y.encodeStateAsUpdate(new Y.Doc())
    let resolveFirst: (v: Uint8Array) => void = () => {}
    mockFetchFileDocMerge
      .mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(noOpUpdate)

    const first = applyMarkdownToLiveFileDoc({ type: 'workspace-file-doc', id: 'file-1' }, '# One')
    const second = applyMarkdownToLiveFileDoc({ type: 'workspace-file-doc', id: 'file-1' }, '# Two')
    await flushMicrotasks(SEED_CHAIN_TICKS)
    expect(mockFetchFileDocMerge).toHaveBeenCalledTimes(1) // second is queued behind the first

    resolveFirst(noOpUpdate)
    await first
    await second
    // Only after the first resolved did the second run — and it snapshotted the post-first state.
    expect(mockFetchFileDocMerge).toHaveBeenCalledTimes(2)
  })

  it('drops an awareness frame that spoofs another client id', async () => {
    const { io, sent } = createIo()
    // socket-a binds client id 100 at join, but sends awareness for client 999.
    const { frame: spoof } = awarenessFrame(999, 'Mallory')
    const a = setup('socket-a', io)
    await a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 100 })
    sent.length = 0

    await a.handlers[FILE_DOC_EVENTS.MESSAGE](spoof)

    const relayed = sent.find(
      (m) =>
        m.event === FILE_DOC_EVENTS.MESSAGE &&
        (m.payload as Uint8Array)[0] === FILE_DOC_MESSAGE_TYPE.AWARENESS
    )
    expect(relayed).toBeUndefined()
  })

  it("rejects a DIFFERENT user binding a peer's client id (spoof)", async () => {
    const { io } = createIo()
    const a = setup('socket-a', io)
    const b = setup('socket-b', io, { userId: 'attacker' })

    await a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 7 })
    await b.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 7 })

    expect(b.socket.emit).toHaveBeenCalledWith(
      FILE_DOC_EVENTS.JOIN_ERROR,
      expect.objectContaining({ code: 'CLIENT_ID_IN_USE' })
    )
    expect(b.socket.leave).toHaveBeenCalledWith(ROOM_NAME)
    expect(joinSuccessFileId(b.socket)).toBeUndefined()
  })

  it('aborts a join superseded by a newer join during authorization (no cross-binding)', async () => {
    const { io } = createIo()
    let resolveFirst: (v: unknown) => void = () => {}
    mockFetchFileDocAccess
      .mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce({
        allowed: true,
        status: 200,
        workspacePermission: 'write',
        workspaceId: 'ws-1',
      })
    const s = setup('socket-a', io)

    const pending = s.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await s.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-2', clientId: 1 })
    resolveFirst({
      allowed: true,
      status: 200,
      workspacePermission: 'write',
      workspaceId: 'ws-1',
    })
    await pending

    // The socket is bound only to the newer file, never cross-bound to file-1.
    expect(s.socket.join).toHaveBeenCalledWith('workspace-file-doc:file-2')
    expect(s.socket.join).not.toHaveBeenCalledWith('workspace-file-doc:file-1')
  })

  it('cancels an in-flight join when the client leaves that same file (no ghost owner)', async () => {
    const { io, sent } = createIo()
    let resolveAuth: (v: unknown) => void = () => {}
    mockFetchFileDocAccess.mockReturnValueOnce(new Promise((resolve) => (resolveAuth = resolve)))
    const s = setup('socket-a', io)

    // Join file-1 is awaiting authorization when the client leaves file-1 (fast open→close).
    const pending = s.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    s.handlers[FILE_DOC_EVENTS.LEAVE]({ fileId: 'file-1' })
    resolveAuth({ allowed: true, status: 200, workspacePermission: 'write' })
    await pending

    // The stale join must not register: no success, no room join, and no presence broadcast that
    // would leave a ghost collaborator until disconnect.
    expect(s.socket.join).not.toHaveBeenCalled()
    expect(joinSuccessFileId(s.socket)).toBeUndefined()
    expect(sent.some((m) => m.event === FILE_DOC_EVENTS.PRESENCE)).toBe(false)
  })

  it('fully evicts a reclaimed prior socket so it can no longer write to the doc', async () => {
    const { io, sent, left } = createIo()
    const a = setup('socket-a', io)
    await a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 7 })
    const b = setup('socket-b', io) // same default user-1
    await b.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 7 }) // reclaims client id 7

    // The stale prior socket is forced out of the Socket.IO room...
    expect(left).toContainEqual({ socketId: 'socket-a', room: ROOM_NAME })

    // ...and its room mapping is cleared, so a later document (SYNC) frame from it is dropped
    // (handleMessage's SYNC path gates on socketToRoomName): nothing is applied or relayed.
    sent.length = 0
    const doc = new Y.Doc()
    doc.getText('t').insert(0, 'x')
    const updateFrame = frame(FILE_DOC_MESSAGE_TYPE.SYNC, (e) =>
      syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(doc))
    )
    await a.handlers[FILE_DOC_EVENTS.MESSAGE](updateFrame)
    expect(sent.some((m) => m.event === FILE_DOC_EVENTS.MESSAGE)).toBe(false)
  })

  it('delivers a roster change that arrived while the last presence read was failing', async () => {
    vi.useFakeTimers()
    try {
      let reads = 0
      const { io, sent } = createIo(undefined, async () => {
        reads += 1
        if (reads === 3) await b.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 2 })
        if (reads <= 3) throw new Error('Redis publish failed')
        return [...testSockets.values()]
      })
      const a = setup('socket-a', io, { userId: 'user-a' })
      const b = setup('socket-b', io, { userId: 'user-b' })

      await a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
      await vi.advanceTimersByTimeAsync(1_000)

      const roster = sent.filter((m) => m.event === FILE_DOC_EVENTS.PRESENCE).at(-1)?.payload as
        | { users: Array<{ socketId: string }> }
        | undefined
      expect(roster?.users.map((user) => user.socketId).sort()).toEqual(['socket-a', 'socket-b'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads the roster when membership changes during a successful presence read', async () => {
    let reads = 0
    const { io, sent } = createIo(undefined, async () => {
      reads += 1
      const snapshot = [...testSockets.values()]
      if (reads === 1) await b.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 2 })
      return snapshot
    })
    const a = setup('socket-a', io, { userId: 'user-a' })
    const b = setup('socket-b', io, { userId: 'user-b' })

    await a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await vi.waitFor(() => expect(reads).toBe(2))

    const roster = sent.filter((m) => m.event === FILE_DOC_EVENTS.PRESENCE).at(-1)?.payload as
      | { users: Array<{ socketId: string }> }
      | undefined
    expect(roster?.users.map((user) => user.socketId).sort()).toEqual(['socket-a', 'socket-b'])
  })

  it('does not retry a presence read the adapter timed out', async () => {
    vi.useFakeTimers()
    try {
      let reads = 0
      const { io, sent } = createIo(undefined, async () => {
        reads += 1
        throw new Error('timeout reached while waiting for fetchSockets response')
      })
      const a = setup('socket-a', io, { userId: 'user-a' })

      await a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
      await vi.advanceTimersByTimeAsync(1_000)

      expect(reads).toBe(1)
      expect(sent.some((m) => m.event === FILE_DOC_EVENTS.PRESENCE)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('broadcasts a server-authenticated presence roster on join, one entry per session', async () => {
    const { io, sent } = createIo()
    const a = setup('socket-a', io, { userId: 'user-a', userName: 'Ada', userImage: 'ada.png' })
    const b = setup('socket-b', io, { userId: 'user-b', userName: 'Bob', userImage: 'bob.png' })

    await a.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 1 })
    await b.handlers[FILE_DOC_EVENTS.JOIN]({ fileId: 'file-1', clientId: 2 })

    const roster = sent.filter((m) => m.event === FILE_DOC_EVENTS.PRESENCE).at(-1)?.payload as {
      fileId: string
      users: Array<{ socketId: string; userId: string; userName: string; avatarUrl: string | null }>
    }
    expect(roster.fileId).toBe('file-1')
    // Identity is each socket's authenticated session — not any client-supplied value.
    expect([...roster.users].sort((x, y) => x.userId.localeCompare(y.userId))).toEqual([
      { socketId: 'socket-a', userId: 'user-a', userName: 'Ada', avatarUrl: 'ada.png' },
      { socketId: 'socket-b', userId: 'user-b', userName: 'Bob', avatarUrl: 'bob.png' },
    ])
  })
})
