import {
  FILE_DOC_EVENTS,
  FILE_DOC_MESSAGE_TYPE,
  FILE_DOC_SCHEMA_VERSION,
  FILE_DOC_SEED,
  type FileDocUpdateAck,
  type FileDocUpdatePayload,
  type JoinFileDocPayload,
} from '@sim/realtime-protocol/file-doc'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import type { Socket } from 'socket.io-client'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'

export const RELAY_OWNER = { entityType: 'meeting', entityId: 'meeting-1' } as const

/** The relay's side of one shared document, which outlives every page that opens it. */
export function createRelay(initial: Y.Doc) {
  const relay = {
    doc: initial,
    canWrite: true,
    isSyncing: true,
    updates: [] as FileDocUpdatePayload[],
  }
  const docId = () => relay.doc.getMap(FILE_DOC_SEED.configMap).get(FILE_DOC_SEED.docIdKey)

  /** One page's connection. */
  function connect() {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
    const fire = (event: string, payload?: unknown) => {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload)
    }
    const send = (write: (encoder: encoding.Encoder) => void) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, FILE_DOC_MESSAGE_TYPE.SYNC)
      write(encoder)
      fire(FILE_DOC_EVENTS.MESSAGE, encoding.toUint8Array(encoder))
    }
    const receive = (
      event: string,
      payload: unknown,
      answer?: (error: Error | null, ack: FileDocUpdateAck) => void
    ) => {
      if (!socket.connected) return
      if (event === FILE_DOC_EVENTS.JOIN) {
        fire(FILE_DOC_EVENTS.JOIN_SUCCESS, {
          fileId: 'notes',
          owner: RELAY_OWNER,
          clientId: (payload as JoinFileDocPayload).clientId,
          docId: docId(),
          schemaVersion: FILE_DOC_SCHEMA_VERSION,
          acknowledgedUpdates: true,
          canWrite: relay.canWrite,
        })
        send((encoder) => syncProtocol.writeSyncStep1(encoder, relay.doc))
      } else if (event === FILE_DOC_EVENTS.MESSAGE && payload instanceof Uint8Array) {
        if (!relay.isSyncing) return
        const decoder = decoding.createDecoder(payload)
        if (decoding.readVarUint(decoder) !== FILE_DOC_MESSAGE_TYPE.SYNC) return
        const reply = encoding.createEncoder()
        encoding.writeVarUint(reply, FILE_DOC_MESSAGE_TYPE.SYNC)
        syncProtocol.readSyncMessage(decoder, reply, relay.doc, null)
        if (encoding.length(reply) > 1) fire(FILE_DOC_EVENTS.MESSAGE, encoding.toUint8Array(reply))
      } else if (event === FILE_DOC_EVENTS.UPDATE) {
        const update = payload as FileDocUpdatePayload
        relay.updates.push(update)
        if (update.docId !== docId()) throw new Error('An update reached another document')
        Y.applyUpdate(relay.doc, update.update)
        answer?.(null, { status: 'accepted', updateId: update.updateId })
      }
    }
    const socket = {
      connected: true,
      /** Answered later, as a network would. */
      emit: (...args: Parameters<typeof receive>) => void setTimeout(() => receive(...args), 1),
      timeout: () => ({
        emit: (...args: Parameters<typeof receive>) => void setTimeout(() => receive(...args), 1),
      }),
      on(event: string, listener: (...args: unknown[]) => void) {
        listeners.set(event, (listeners.get(event) ?? new Set()).add(listener))
      },
      off: (event: string, listener: (...args: unknown[]) => void) =>
        listeners.get(event)?.delete(listener),
    }
    return {
      // double-cast-allowed: a provider uses only these members of a Socket.IO client.
      socket: socket as unknown as Socket,
      disconnect() {
        socket.connected = false
        fire('disconnect')
      },
      reconnect() {
        socket.connected = true
        fire('connect')
      },
    }
  }
  return Object.assign(relay, { connect })
}
