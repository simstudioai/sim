/** @vitest-environment jsdom */
import { act } from 'react'
import { flushMicrotasks } from '@sim/testing/helpers/async'
import { jsonResponse } from '@sim/testing/helpers/http'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { GroupMappings } from '@/ee/scim/components/group-mappings'

vi.mock(
  'next/navigation',
  async () => (await import('@sim/testing/mocks/next-navigation.mock')).nextNavigationMock
)

const WORKSPACES_PATH = '/api/organizations/org-a/workspaces'
const PAGE = Array.from({ length: 50 }, (_, index) => ({
  id: `ws-${index}`,
  name: `Workspace ${String(index).padStart(2, '0')}`,
}))
const FAR = { id: 'ws-far', name: 'Zebra research' }

/** Every request the page sent to the organization workspace list. */
let workspaceRequests: URLSearchParams[]
let root: Root
let container: HTMLDivElement

function respond(input: RequestInfo | URL) {
  const url = new URL(String(input), 'http://localhost')
  if (url.pathname === '/api/organizations/org-a/scim/mappings') {
    return jsonResponse({
      groups: [
        {
          id: 'group-a',
          displayName: 'Engineering',
          memberCount: 3,
          mappings: [
            {
              id: 'mapping-a',
              groupId: 'group-a',
              groupDisplayName: 'Engineering',
              targetKind: 'workspace',
              permissionGroupId: null,
              workspaceId: FAR.id,
              workspaceName: FAR.name,
              permissionType: 'write',
              role: null,
              source: 'manual',
            },
          ],
        },
      ],
    })
  }
  if (url.pathname === '/api/organizations/org-a/permission-groups') {
    return jsonResponse({ permissionGroups: [], unavailableFeatures: [] })
  }
  if (url.pathname === WORKSPACES_PATH) {
    workspaceRequests.push(url.searchParams)
    const search = url.searchParams.get('search')?.toLowerCase()
    const workspaces = search
      ? [FAR, ...PAGE].filter((ws) => ws.name.toLowerCase().includes(search))
      : PAGE
    return jsonResponse({ workspaces, nextCursor: search ? null : 'next-page' })
  }
  return jsonResponse({ error: 'Not found' }, 404)
}

async function settle(ms = 1) {
  await act(async () => {
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function trigger(label: string) {
  const node = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!node) throw new Error(`Missing ${label}`)
  return node
}

async function chooseTargetKind(label: string) {
  act(() =>
    trigger('Mapping target type').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
  )
  const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (node) => node.textContent?.trim() === label
  )
  if (!option) throw new Error(`Missing target kind ${label}`)
  act(() => option.click())
  await settle()
}

async function type(value: string) {
  const field = document.querySelector<HTMLInputElement>(
    'input[placeholder="Search workspaces..."]'
  )
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!field || !setter) throw new Error('Missing workspace search')
  act(() => {
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle(SEARCH_DEBOUNCE_MS + 1)
  await settle()
}

beforeEach(async () => {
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
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => Promise.resolve(respond(input)))
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <GroupMappings
          organizationId='org-a'
          active
          autoMapByName={false}
          onReconcile={async () => {}}
          reconciling={false}
        />
      </QueryClientProvider>
    )
  })
  await settle()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('SCIM group mappings workspace reads', () => {
  it('labels a mapped workspace from the mapping list without reading any workspaces', async () => {
    expect(container.textContent).toContain('Zebra research · Write')
    expect(workspaceRequests).toEqual([])
  })

  it('loads one bounded page when the picker opens and searches on the server', async () => {
    await chooseTargetKind('Workspace')
    expect(workspaceRequests).toEqual([])

    act(() => trigger('Workspace').click())
    await settle()
    expect(workspaceRequests.map((query) => query.get('search'))).toEqual([null])

    await type('zebra')
    expect(workspaceRequests.map((query) => query.get('search'))).toEqual([null, 'zebra'])
    for (const query of workspaceRequests) expect(query.has('limit')).toBe(true)
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options.map((node) => node.textContent?.trim())).toEqual([FAR.name])
  })
})
