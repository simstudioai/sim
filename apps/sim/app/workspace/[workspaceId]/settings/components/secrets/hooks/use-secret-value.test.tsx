/** @vitest-environment jsdom */

import { act } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { authClientMock } from '@sim/testing/mocks/auth-client.mock'
import { emcnMock } from '@sim/testing/mocks/emcn.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@sim/emcn', () => emcnMock)

import { useSecretValue } from '@/app/workspace/[workspaceId]/settings/components/secrets/hooks/use-secret-value'
import type { WorkspaceCredential } from '@/hooks/queries/credentials'
import { environmentKeys } from '@/hooks/queries/environment'

const WORKSPACE_ID = 'ws-1'
const NAME = 'RESERVED_KEY'
const credential: WorkspaceCredential = {
  id: 'credential-1',
  workspaceId: WORKSPACE_ID,
  type: 'env_workspace',
  displayName: NAME,
  description: null,
  unredacted: false,
  providerId: null,
  accountId: null,
  envKey: NAME,
  envOwnerUserId: null,
  createdBy: 'user-1',
  createdAt: '2026-12-18T00:00:00.000Z',
  updatedAt: '2026-12-18T00:00:00.000Z',
  role: 'admin',
}

let stored: Record<string, string>
let queryClient: QueryClient
let root: Root
let field: ReturnType<typeof useSecretValue>

/** Answers like the settings API, refusing a save that expects a stored name to be empty. */
async function serve(url: string, init?: RequestInit): Promise<Response> {
  if (!url.includes('/api/workspaces/')) return jsonResponse({ data: {} })
  if (init?.method !== 'PUT') return jsonResponse({ data: { workspace: stored } })
  const body = JSON.parse(String(init.body)) as {
    variables: Record<string, string>
    expectUnset?: string[]
  }
  const alreadySet = (body.expectUnset ?? []).filter((name) => Object.hasOwn(stored, name))
  if (alreadySet.length > 0) return jsonResponse({ error: 'refused', alreadySet }, 409)
  stored = { ...stored, ...body.variables }
  return jsonResponse({ success: true })
}

function Probe() {
  field = useSecretValue({ workspaceId: WORKSPACE_ID, credential })
  return null
}

/** React Query tells the hook about a finished request in a later macrotask, so wait for it. */
function settled<T>(request: () => Promise<T>): Promise<T> {
  return act(async () => {
    const result = await request()
    await flushMacrotask()
    return result
  })
}
const refresh = () =>
  settled(() => queryClient.refetchQueries({ queryKey: environmentKeys.workspace(WORKSPACE_ID) }))
const save = () => settled(() => field.save())

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(serve))
  stored = {}
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(document.createElement('div'))
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>
    )
  )
  await refresh()
})

afterEach(() => {
  act(() => root.unmount())
  queryClient.clear()
})

describe('filling a secret that had no value when its page loaded', () => {
  it.each(['not refreshed since', 'refreshed while typing'])(
    'keeps a value someone else saved until a second Save: %s',
    async (page) => {
      act(() => field.setValue('mine'))
      stored = { [NAME]: 'theirs' }
      if (page === 'refreshed while typing') await refresh()

      expect(await save()).toBe(false)
      expect(stored).toEqual({ [NAME]: 'theirs' })
      expect(field.value).toBe('mine')

      expect(await save()).toBe(true)
      expect(stored).toEqual({ [NAME]: 'mine' })
    }
  )

  it('still refuses to replace the value after a Save that failed for another reason', async () => {
    act(() => field.setValue('mine'))
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: 'unavailable' }, 500))
    expect(await save()).toBe(false)
    stored = { [NAME]: 'theirs' }

    expect(await save()).toBe(false)

    expect(stored).toEqual({ [NAME]: 'theirs' })
  })

  it('saves what was typed while the first value was being saved', async () => {
    const release = createDeferred<void>()
    vi.mocked(fetch).mockImplementationOnce(async (url, init) => {
      const response = await serve(String(url), init)
      await release.promise
      return response
    })
    act(() => field.setValue('first'))
    let first: Promise<boolean> | undefined
    act(() => {
      first = field.save()
    })
    act(() => field.setValue('second'))
    release.resolve()
    await settled(async () => first)
    expect(stored).toEqual({ [NAME]: 'first' })

    expect(await save()).toBe(true)

    expect(stored).toEqual({ [NAME]: 'second' })
  })

  it('replaces a value the page showed on the first Save', async () => {
    stored = { [NAME]: 'shown' }
    await refresh()
    act(() => field.setValue('rotated'))

    expect(await save()).toBe(true)

    expect(stored).toEqual({ [NAME]: 'rotated' })
  })
})
