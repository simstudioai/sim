/** @vitest-environment jsdom */
import { act } from 'react'
import { flushMicrotasks } from '@sim/testing/helpers/async'
import { jsonResponse } from '@sim/testing/helpers/http'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'
import { AuditLogs } from '@/ee/audit-logs/components/audit-logs'

vi.mock(
  'next/navigation',
  async () => (await import('@sim/testing/mocks/next-navigation.mock')).nextNavigationMock
)

const FAR = { id: 'ws-far', name: 'Zebra research' }

let workspaceRequests: URLSearchParams[]
let feedRequests: URLSearchParams[]
let root: Root
let container: HTMLDivElement

function respond(input: RequestInfo | URL) {
  const url = new URL(String(input), 'http://localhost')
  if (url.pathname === '/api/organizations/org-a/workspaces') {
    workspaceRequests.push(url.searchParams)
    const ids = url.searchParams.getAll('ids')
    return jsonResponse({ workspaces: [FAR].filter((ws) => ids.includes(ws.id)) })
  }
  if (url.pathname === '/api/audit-logs') {
    feedRequests.push(url.searchParams)
    return jsonResponse({ success: true, data: [], nextCursor: undefined })
  }
  return jsonResponse({ error: 'Not found' }, 404)
}

async function renderAt(searchParams: string) {
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <NuqsTestingAdapter searchParams={searchParams}>
          <SettingsHeaderProvider>
            <SettingsHeaderShell>
              <AuditLogs organizationId='org-a' />
            </SettingsHeaderShell>
          </SettingsHeaderProvider>
        </NuqsTestingAdapter>
      </QueryClientProvider>
    )
  })
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(10)
    })
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  workspaceRequests = []
  feedRequests = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => Promise.resolve(respond(input)))
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('audit log workspace scope', () => {
  it('resolves a deep-linked workspace by its id alone and scopes the feed to it', async () => {
    await renderAt(`?workspace=${FAR.id}`)
    expect(workspaceRequests.map((query) => query.getAll('ids'))).toEqual([[FAR.id]])
    expect(container.textContent).toContain(`Workspace: ${FAR.name}`)
    expect(feedRequests.length).toBeGreaterThan(0)
    for (const query of feedRequests) expect(query.get('workspaceId')).toBe(FAR.id)
  })

  it('keeps the feed closed for a workspace the organization does not have', async () => {
    await renderAt('?workspace=ws-gone')
    expect(workspaceRequests.map((query) => query.getAll('ids'))).toEqual([['ws-gone']])
    expect(container.textContent).toContain('Workspace: not found')
    expect(feedRequests).toEqual([])
  })

  it('reads no workspaces without a deep-linked scope', async () => {
    await renderAt('')
    expect(workspaceRequests).toEqual([])
    expect(feedRequests.length).toBeGreaterThan(0)
    for (const query of feedRequests) expect(query.has('workspaceId')).toBe(false)
  })
})
