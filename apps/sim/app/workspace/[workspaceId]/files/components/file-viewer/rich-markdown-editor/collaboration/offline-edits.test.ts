/** What is written while the connection is down, between real documents and a relay that keeps one. */
import { FILE_DOC_SEED } from '@sim/realtime-protocol/file-doc'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { FileDocProvider } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/file-doc-provider'
import {
  createRelay,
  RELAY_OWNER,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/relay.test-helpers'

const journal = vi.hoisted(() => new Map<string, unknown>())
vi.mock('idb-keyval', () => ({
  get: async (key: string) => journal.get(key),
  update: async (key: string, updater: (value: unknown) => unknown) => {
    journal.set(key, updater(journal.get(key)))
  },
}))

/** Longer than a batch waits, its journal entry is written and its answer returns. */
const settle = () => vi.advanceTimersByTimeAsync(1_000)

const bodyOf = (doc: Y.Doc) => doc.getText('body')
function newDocument(docId: string, text: string) {
  const doc = new Y.Doc()
  const config = doc.getMap(FILE_DOC_SEED.configMap)
  config.set(FILE_DOC_SEED.flag, true)
  config.set(FILE_DOC_SEED.docIdKey, docId)
  bodyOf(doc).insert(0, text)
  return doc
}

const pages: { provider: FileDocProvider; awareness: Awareness; doc: Y.Doc }[] = []

function openPage(relay: ReturnType<typeof createRelay>) {
  const { socket, ...connection } = relay.connect()
  const doc = new Y.Doc()
  const awareness = new Awareness(doc)
  const provider = new FileDocProvider(socket, 'notes', doc, awareness, {
    owner: RELAY_OWNER,
    userId: 'owner',
  })
  pages.push({ provider, awareness, doc })
  return {
    ...connection,
    doc,
    provider,
    type: (text: string) => bodyOf(doc).insert(bodyOf(doc).length, text),
  }
}

beforeEach(() => {
  journal.clear()
  vi.useFakeTimers()
})
afterEach(() => {
  for (const { provider, awareness, doc } of pages.splice(0)) {
    provider.destroy()
    awareness.destroy()
    doc.destroy()
  }
  vi.useRealTimers()
})

/** A page that has been in step with the relay, and has just lost it. */
async function offlinePage(relay: ReturnType<typeof createRelay>) {
  const page = openPage(relay)
  await settle()
  expect(page.provider.synced).toBe(true)
  page.disconnect()
  return page
}

describe('writing while the connection is down', () => {
  it('reaches the shared document once when the connection returns', async () => {
    const relay = createRelay(newDocument('doc-1', 'Agenda'))
    const page = await offlinePage(relay)
    page.type(', budget')
    await settle()
    page.type(', hiring')
    await settle()
    expect(relay.updates).toHaveLength(0)

    page.reconnect()
    await settle()

    expect(bodyOf(relay.doc).toString()).toBe('Agenda, budget, hiring')
    expect(bodyOf(page.doc).toString()).toBe('Agenda, budget, hiring')
    page.disconnect()
    page.reconnect()
    await settle()
    expect(bodyOf(relay.doc).toString()).toBe('Agenda, budget, hiring')
  })

  it('joins what was written elsewhere meanwhile', async () => {
    const relay = createRelay(newDocument('doc-1', 'Agenda'))
    const page = await offlinePage(relay)
    page.type(', budget')
    await settle()
    bodyOf(relay.doc).insert(0, 'Weekly ')

    page.reconnect()
    await settle()

    expect(bodyOf(relay.doc).toString()).toBe('Weekly Agenda, budget')
    expect(bodyOf(page.doc).toString()).toBe('Weekly Agenda, budget')
  })

  it('is sent by the page that opens the document next, when this one closed first', async () => {
    const relay = createRelay(newDocument('doc-1', 'Agenda'))
    const page = await offlinePage(relay)
    page.type(', budget')
    await settle()
    page.provider.destroy()
    await settle()
    bodyOf(relay.doc).insert(0, 'Weekly ')

    const next = openPage(relay)
    await settle()
    expect(bodyOf(next.doc).toString()).toBe('Weekly Agenda, budget')
    expect(bodyOf(relay.doc).toString()).toBe('Weekly Agenda, budget')

    next.provider.destroy()
    const sent = relay.updates.length
    const last = openPage(relay)
    await settle()
    expect(bodyOf(last.doc).toString()).toBe('Weekly Agenda, budget')
    expect(relay.updates).toHaveLength(sent)
  })

  it.each(['this page returns', 'another page opens it'])(
    'never reaches a document that replaced this one before %s',
    async (how) => {
      const relay = createRelay(newDocument('doc-1', 'Agenda'))
      const page = await offlinePage(relay)
      page.type(', budget')
      await settle()
      relay.doc = newDocument('doc-2', 'Agenda')

      if (how === 'this page returns') {
        page.reconnect()
        await settle()
        expect(page.provider.joinError).toMatchObject({
          code: 'DOCUMENT_REPLACED',
          retryable: false,
        })
      } else {
        page.provider.destroy()
        const next = openPage(relay)
        await settle()
        expect(bodyOf(next.doc).toString()).toBe('Agenda')
      }

      expect(bodyOf(relay.doc).toString()).toBe('Agenda')
      expect(relay.updates).toHaveLength(0)
    }
  )

  it('is dropped when writing is no longer allowed on return', async () => {
    const relay = createRelay(newDocument('doc-1', 'Agenda'))
    const page = await offlinePage(relay)
    const lost = vi.fn()
    page.provider.on('write-access-lost', lost)
    page.type(', budget')
    await settle()
    relay.canWrite = false

    page.reconnect()
    await settle()

    expect(page.provider.canWrite).toBe(false)
    expect(lost).toHaveBeenCalledOnce()
    expect(bodyOf(relay.doc).toString()).toBe('Agenda')
    expect(relay.updates).toHaveLength(0)
  })
})
