/** @vitest-environment jsdom */

import { act } from 'react'
import { ToastProvider } from '@sim/emcn'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock(
  'next/navigation',
  async () => (await import('@sim/testing/mocks/next-navigation.mock')).nextNavigationMock
)

import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'
import { SecretsManager } from '@/app/workspace/[workspaceId]/settings/components/secrets/components/secrets-manager/secrets-manager'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

type Secrets = Record<string, string>

/** What the settings API stores. Every name ever used keeps its record, so it shows as unset. */
let workspace: Secrets
let personal: Secrets
let names: Set<string>
/** Requests to fail once, as `METHOD scope`. */
let failing: Set<string>
/** Holds the next workspace PUT open after it is stored. */
let heldSave: Promise<void> | undefined
let root: Root
let container: HTMLDivElement

/** Answers like the settings API, refusing a save that expects a stored name to be empty. */
async function serve(url: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET'
  if (url.includes('/permissions')) {
    const viewer = { userId: 'user-1', isAdmin: true, permissionType: 'admin' }
    return jsonResponse({ users: [], total: 0, viewer })
  }
  if (url.startsWith('/api/credentials')) return jsonResponse({ credentials: [] })
  const scope = url.startsWith('/api/workspaces/') ? 'workspace' : 'personal'
  if (failing.delete(`${method} ${scope}`)) return jsonResponse({ error: 'unavailable' }, 500)
  if (method === 'GET') {
    if (scope === 'workspace') {
      const unsetWorkspace = [...names].filter((name) => !Object.hasOwn(workspace, name))
      return jsonResponse({ data: { workspace, unsetWorkspace } })
    }
    const entries = Object.entries(personal).map(([key, value]) => [key, { key, value }])
    return jsonResponse({ data: Object.fromEntries(entries) })
  }
  const body = JSON.parse(String(init?.body)) as {
    variables: Secrets
    expectUnset?: string[]
    keys: string[]
  }
  if (scope === 'personal') personal = body.variables
  else if (method === 'DELETE') {
    workspace = Object.fromEntries(
      Object.entries(workspace).filter(([name]) => !body.keys.includes(name))
    )
  } else {
    const alreadySet = (body.expectUnset ?? []).filter(
      (name) => Object.hasOwn(workspace, name) && workspace[name] !== body.variables[name]
    )
    if (alreadySet.length > 0) return jsonResponse({ error: 'refused', alreadySet }, 409)
    workspace = { ...workspace, ...body.variables }
    await heldSave
  }
  return jsonResponse({ success: true })
}

/** Lets the requests that `work` starts, and the renders and requests they cause, finish. */
async function settle(work: () => unknown) {
  await act(async () => work())
  for (let turn = 0; turn < 5; turn++) await act(flushMacrotask)
}

function field(selector: string, index = 0) {
  const found = container.querySelectorAll<HTMLInputElement>(`input[name^="${selector}"]`)[index]
  if (!found) throw new Error(`Missing ${selector}`)
  return found
}
async function type(selector: string, value: string, index?: number) {
  await act(async () => {
    const input = field(selector, index)
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function rename(name: string, next: string) {
  await type(`workspace_env_key_${name}_`, next)
  await act(async () => field(`workspace_env_key_${name}_`).blur())
}
function click(label: string) {
  const button = [...document.querySelectorAll('button')].find((node) => node.textContent === label)
  if (!button) throw new Error(`Missing ${label}`)
  button.click()
}
const save = () => settle(() => click('Save'))
function canLeave() {
  let left = false
  act(() =>
    useSettingsDirtyStore.getState().requestLeave(() => {
      left = true
    })
  )
  return left
}

async function open(stored: { workspace?: Secrets; unset?: string[]; personal?: Secrets }) {
  workspace = stored.workspace ?? {}
  personal = stored.personal ?? {}
  names = new Set(stored.unset)
  await settle(() =>
    root.render(
      <NuqsTestingAdapter hasMemory>
        <QueryClientProvider
          client={
            new QueryClient({
              defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
            })
          }
        >
          <ToastProvider>
            <SettingsHeaderProvider>
              <SettingsHeaderShell>
                <SecretsManager />
              </SettingsHeaderShell>
            </SettingsHeaderProvider>
          </ToastProvider>
        </QueryClientProvider>
      </NuqsTestingAdapter>
    )
  )
}

beforeEach(() => {
  failing = new Set()
  heldSave = undefined
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(serve))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'ws-1' })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('saving secrets another person may have filled', () => {
  it.each(['its row', 'a new row', 'a renamed row'])(
    'keeps a value the page has not shown until a second Save of what was typed during another save in %s',
    async (entry) => {
      await open({
        workspace: { TOKEN: 'original' },
        unset: entry === 'its row' ? ['FIRST', 'SECOND'] : ['FIRST'],
      })
      await type('workspace_env_value_FIRST_', 'mine')
      workspace = { ...workspace, FIRST: 'theirs', SECOND: 'theirs' }
      await save()
      expect(workspace.FIRST).toBe('theirs')

      const release = createDeferred<void>()
      heldSave = release.promise
      await save()
      if (entry === 'its row') await type('workspace_env_value_SECOND_', 'mine')
      else if (entry === 'a new row') {
        await type('new_workspace_key_', 'SECOND')
        await type('new_workspace_value_', 'mine')
      } else await rename('TOKEN', 'SECOND')
      await settle(() => release.resolve())
      await save()

      expect(workspace).toEqual({ TOKEN: 'original', FIRST: 'mine', SECOND: 'theirs' })

      await save()
      expect(workspace).toEqual(
        entry === 'a renamed row'
          ? { FIRST: 'mine', SECOND: 'original' }
          : { TOKEN: 'original', FIRST: 'mine', SECOND: 'mine' }
      )
    }
  )

  it('builds on what this page saved while its personal half failed', async () => {
    await open({ workspace: { TOKEN: 'original' }, unset: ['K'], personal: { P: 'a' } })
    await type('workspace_env_value_K_', 'v1')
    await rename('TOKEN', 'RENAMED')
    await type('env_variable_value_', 'b')
    failing.add('POST personal')
    await save()
    expect(workspace).toEqual({ RENAMED: 'original', K: 'v1' })

    workspace = { ...workspace, TOKEN: 'theirs' }
    await type('workspace_env_value_K_', 'v2')
    await save()

    expect({ workspace, personal }).toEqual({
      workspace: { RENAMED: 'original', K: 'v2', TOKEN: 'theirs' },
      personal: { P: 'b' },
    })
    expect(canLeave()).toBe(true)
  })

  it('changes a value saved by a rename that could not delete the old name', async () => {
    await open({ workspace: { TOKEN: 'original' } })
    await rename('TOKEN', 'RENAMED')
    failing.add('DELETE workspace')
    await save()
    expect(workspace).toEqual({ TOKEN: 'original', RENAMED: 'original' })

    await type('workspace_env_value_RENAMED_', 'changed')
    await save()

    expect(workspace).toEqual({ RENAMED: 'changed' })
    expect(canLeave()).toBe(true)
  })

  it('stores undoing a personal change that was saved while the workspace half was refused', async () => {
    await open({ unset: ['K'], personal: { P: 'a' } })
    await type('workspace_env_value_K_', 'mine')
    await type('env_variable_value_', 'b')
    workspace = { K: 'theirs' }
    await save()
    expect({ workspace, personal }).toEqual({ workspace: { K: 'theirs' }, personal: { P: 'b' } })

    await type('env_variable_value_', 'a')
    await save()

    expect({ workspace, personal }).toEqual({ workspace: { K: 'mine' }, personal: { P: 'a' } })
    expect(canLeave()).toBe(true)
  })

  it('keeps a stored personal value when reading it back failed', async () => {
    await open({ unset: ['K'], personal: { P0: 'old', P1: 'a' } })
    await type('workspace_env_value_K_', 'mine')
    await type('env_variable_value_', 'new')
    workspace = { K: 'theirs' }
    failing.add('GET personal')
    await save()
    expect(personal).toEqual({ P0: 'new', P1: 'a' })

    await type('env_variable_value_', 'b', 1)
    await save()

    expect(personal).toEqual({ P0: 'new', P1: 'b' })
  })

  it('changes a value it stored when reading the secrets back keeps failing', async () => {
    await open({ workspace: { TOKEN: 'original' }, unset: ['K'] })
    await type('workspace_env_value_K_', 'v1')
    failing.add('GET workspace')
    await save()
    await type('workspace_env_value_TOKEN_', 'edited')
    failing.add('GET workspace')
    await save()
    expect(workspace).toEqual({ TOKEN: 'edited', K: 'v1' })

    await type('workspace_env_value_K_', 'v2')
    await save()

    expect(workspace).toEqual({ TOKEN: 'edited', K: 'v2' })
  })

  it('reports a refusal when the personal half fails too, so the next Save replaces the value', async () => {
    await open({ unset: ['K'], personal: { P: 'a' } })
    await type('workspace_env_value_K_', 'mine')
    await type('env_variable_value_', 'b')
    workspace = { K: 'theirs' }
    failing.add('POST personal')
    await save()
    expect({ workspace, personal }).toEqual({ workspace: { K: 'theirs' }, personal: { P: 'a' } })

    await save()

    expect({ workspace, personal }).toEqual({ workspace: { K: 'mine' }, personal: { P: 'b' } })
  })
})
