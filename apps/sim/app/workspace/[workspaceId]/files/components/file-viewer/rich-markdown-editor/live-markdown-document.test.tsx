/** @vitest-environment jsdom */

import { act } from 'react'
import { FILE_DOC_SEED, FILE_DOC_TIMEOUTS } from '@sim/realtime-protocol/file-doc'
import { idbKeyvalMock, idbKeyvalMockFns } from '@sim/testing/mocks/idb-keyval.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import type { Socket } from 'socket.io-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markdownToYDoc } from '@/lib/collab-doc/converter'
import {
  createRelay,
  RELAY_OWNER,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/relay.test-helpers'

const connection = vi.hoisted(() => ({ socket: null as Socket | null }))
vi.mock('@/app/workspace/providers/socket-provider', () => ({ useSocket: () => connection }))
vi.mock('idb-keyval', () => idbKeyvalMock)

import { LiveMarkdownDocument } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/live-markdown-document'

let root: Root
let container: HTMLDivElement
let page: ReturnType<ReturnType<typeof createRelay>['connect']>
let relay: ReturnType<typeof createRelay>

const draw = () =>
  act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <LiveMarkdownDocument
          owner={RELAY_OWNER}
          documentId='notes'
          user={{ id: 'owner', name: 'Owner' }}
          savedMarkdown='Agenda'
          label='My notes'
          placeholder='Write'
          maxSize={1_000}
          maxBytes={1_000}
          readOnlyView={null}
        />
      </QueryClientProvider>
    )
  )
const canWrite = () => container.querySelector('[contenteditable="true"]') !== null
const settled = (writable: boolean) =>
  vi.waitFor(async () => {
    await act(async () => {})
    expect(canWrite()).toBe(writable)
  })
const notice = () => container.querySelector('[role="status"]')?.textContent

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const doc = markdownToYDoc('Agenda')
  doc.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.flag, true)
  doc.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.docIdKey, 'doc-1')
  relay = createRelay(doc)
  page = relay.connect()
  connection.socket = page.socket
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('a live document whose connection drops', () => {
  it('goes on taking writing, and says that it is kept', async () => {
    await draw()
    await settled(true)
    await act(async () => page.disconnect())
    expect(canWrite()).toBe(true)
    expect(notice()).toContain('Your changes are kept and will be saved.')
    await act(async () => page.reconnect())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(notice()).toBeUndefined()
    })
    expect(canWrite()).toBe(true)
  })

  it('takes none before it was ever in step with the shared one', async () => {
    vi.useFakeTimers()
    try {
      relay.isSyncing = false
      await draw()
      await act(() => vi.advanceTimersByTimeAsync(FILE_DOC_TIMEOUTS.readinessDeadlineMs + 100))
      expect(notice()).toBe('Reconnecting...')
      expect(canWrite()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes none while nothing is there to keep it', async () => {
    await draw()
    await settled(true)
    connection.socket = null
    await draw()
    await settled(false)
  })

  it('stops taking it once writing is no longer allowed', async () => {
    await draw()
    await settled(true)
    await act(async () => page.disconnect())
    relay.canWrite = false
    await act(async () => page.reconnect())
    await settled(false)
    expect(notice()).toBeUndefined()
  })
})
