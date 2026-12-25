/** @vitest-environment jsdom */

import { act, type ReactNode } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { authClientMock } from '@sim/testing/mocks/auth-client.mock'
import { setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { providersModelsMock } from '@sim/testing/mocks/providers-models.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingsAction } from '@/components/settings/settings-header'
import type { PermissionGroup } from '@/lib/api/contracts/permission-groups'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { FeatureFlagsProvider } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { AccessControl } from '@/ee/access-control/components/access-control'
import { GroupDetail } from '@/ee/access-control/components/group-detail'
import { allowedProvidersKeys } from '@/hooks/queries/allowed-providers'
import { permissionGroupKeys } from '@/hooks/queries/utils/permission-group-keys'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/providers/models', () => providersModelsMock)
vi.mock('@/providers/utils', () => providersUtilsMock)
vi.mock('@/app/workspace/[workspaceId]/settings/components/settings-panel', () => ({
  SettingsPanel: ({
    children,
    actions = [],
  }: {
    children: ReactNode
    actions?: SettingsAction[]
  }) => (
    <>
      {actions.map(({ text, onSelect }) => (
        <button key={text} type='button' onClick={onSelect}>
          {text}
        </button>
      ))}
      {children}
    </>
  ),
}))

const group: PermissionGroup = {
  id: 'group-1',
  name: 'Engineering',
  description: null,
  config: { ...DEFAULT_PERMISSION_GROUP_CONFIG },
  createdBy: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  creatorName: null,
  creatorEmail: null,
  isDefault: false,
  workspaces: [],
}

let root: Root
let container: HTMLDivElement
let client: QueryClient

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  providersUtilsMockFns.mockGetAllProviderIds.mockReturnValue(['openai', 'anthropic'])
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  client.clear()
  container.remove()
  providersUtilsMockFns.mockGetAllProviderIds.mockReset()
  vi.useRealTimers()
})

function render(currentGroup = group, unavailableFeatures: string[] = [], tab = 'providers') {
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <NuqsTestingAdapter hasMemory searchParams={`?group-tab=${tab}`}>
          <FeatureFlagsProvider
            flags={{
              dashboards: false,
              'workflow-tests': false,
              changelog: false,
              'mothership-plan-mode': false,
            }}
          >
            <GroupDetail
              group={currentGroup}
              unavailableFeatures={unavailableFeatures}
              hasDefaultGroup
              claimedBy={new Map()}
              organizationId='org-1'
              onBack={() => {}}
              onDeleted={() => {}}
            />
          </FeatureFlagsProvider>
        </NuqsTestingAdapter>
      </QueryClientProvider>
    )
  )
}

function providerControl(provider: string) {
  return container.querySelector<HTMLButtonElement>(`button[aria-label^="${provider}: "]`)
}

function setProviderState(provider: string, state: 'Allowed' | 'Can request' | 'Unavailable') {
  const trigger = providerControl(provider)
  if (!trigger) throw new Error(`Missing ${provider} access control`)
  act(() => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const option = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (node) => node.textContent?.trim() === state
  )
  if (!option) throw new Error(`Missing ${state} option`)
  act(() => option.click())
}

function expectNoProviderControls() {
  for (const provider of ['openai', 'anthropic', 'google'])
    expect(providerControl(provider)).toBeNull()
  expect(container.querySelector('input[placeholder="Search providers..."]')).toBeNull()
  expect(container.querySelector('button[aria-label="Set shown permissions to"]')).toBeNull()
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
}

describe('permission group settings availability', () => {
  it.each([{}, { workspaceId: 'workspace-1' }])(
    'edits groups without reading billing and retains the draft through a failed refresh (%j)',
    async (params) => {
      setEnvFlags({ isHosted: true, isBillingEnabled: true, isAccessControlEnabled: false })
      nextNavigationMockFns.mockUseParams.mockReturnValue(params)
      client.setQueryData(permissionGroupKeys.list('org-1'), {
        groups: [group],
        unavailableFeatures: [],
      })
      client.setQueryData(allowedProvidersKeys.blacklisted(), { blacklistedProviders: [] })
      const requests: string[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          requests.push(url)
          return jsonResponse({ error: 'Service temporarily unavailable' }, 503)
        })
      )
      act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <NuqsTestingAdapter hasMemory searchParams='?group-id=group-1&group-tab=providers'>
              <AccessControl organizationId='org-1' isOrganizationAdmin requestsHref='/requests' />
            </NuqsTestingAdapter>
          </QueryClientProvider>
        )
      )
      await settle()
      setProviderState('openai', 'Can request')
      let left = false
      act(() =>
        useSettingsDirtyStore.getState().requestLeave(() => {
          left = true
        })
      )
      expect(left).toBe(false)
      await act(async () => {
        await client.invalidateQueries({ queryKey: permissionGroupKeys.list('org-1') })
      })
      await settle()
      expect(providerControl('openai')?.getAttribute('aria-label')).toBe('openai: Can request')
      left = false
      act(() =>
        useSettingsDirtyStore.getState().requestLeave(() => {
          left = true
        })
      )
      expect(left).toBe(false)
      expect(requests.some((url) => url.startsWith('/api/billing'))).toBe(false)
    }
  )
})

describe('saving a group another admin changed meanwhile', () => {
  it('sends only the edited settings, so a stale page never reopens a restricted Search source', async () => {
    client.setQueryData(allowedProvidersKeys.blacklisted(), { blacklistedProviders: [] })
    let stored = { ...group.config, allowedSearchSources: ['jira'] }
    const sent: Record<string, unknown>[] = []
    const bases: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== 'PUT') return jsonResponse({ error: 'Not stubbed' }, 503)
        const { config, configBase } = JSON.parse(String(init.body))
        sent.push(config)
        bases.push(configBase)
        stored = { ...stored, ...config }
        const { workspaces, creatorName, creatorEmail, ...row } = group
        return jsonResponse({
          permissionGroup: { ...row, organizationId: 'org-1', config: stored, workspaceIds: [] },
        })
      })
    )
    const save = async () => {
      const button = [...container.querySelectorAll('button')].find(
        (node) => node.textContent === 'Save'
      )
      if (!button) throw new Error('Missing Save')
      act(() => button.click())
      await settle()
    }
    render()
    setProviderState('openai', 'Can request')
    await save()
    setProviderState('openai', 'Allowed')
    await save()
    expect(sent).toHaveLength(2)
    /** Each save names what its edits started from, so the server can refuse a stale one. */
    expect(bases[0]).toEqual({ allowedModelProviders: group.config.allowedModelProviders })
    expect(bases[1]).toEqual(sent[0])
    expect(stored.allowedSearchSources).toEqual(['jira'])
  })
})

describe('provider permission policy availability', () => {
  it('stops warning after restoring the same provider membership in a different order', async () => {
    providersUtilsMockFns.mockGetAllProviderIds.mockReturnValue(['openai', 'anthropic', 'google'])
    client.setQueryData(allowedProvidersKeys.blacklisted(), { blacklistedProviders: [] })
    render({
      ...group,
      config: { ...group.config, allowedModelProviders: ['openai', 'anthropic'] },
    })
    setProviderState('openai', 'Can request')
    let left = false
    act(() =>
      useSettingsDirtyStore.getState().requestLeave(() => {
        left = true
      })
    )
    expect(left).toBe(false)
    setProviderState('openai', 'Allowed')
    act(() =>
      useSettingsDirtyStore.getState().requestLeave(() => {
        left = true
      })
    )
    expect(left).toBe(true)
  })

  it('withholds provider edits until the server policy is known', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => createDeferred<Response>().promise)
    )
    render()
    expectNoProviderControls()
  })

  it.each([
    { status: 503, body: { error: 'Policy temporarily unavailable' }, blacklist: ['openai'] },
    { status: 401, body: { error: 'Session expired' }, blacklist: [] },
    { status: 200, body: { blacklistedProviders: 'invalid' }, blacklist: ['openai'] },
  ])(
    'withholds edits after a $status response and recovers through retry',
    async ({ status, body, blacklist }) => {
      const retry = createDeferred<Response>()
      let requests = 0
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (url !== '/api/settings/allowed-providers')
            throw new Error(`Unexpected request: ${url}`)
          requests++
          return requests === 1 ? Promise.resolve(jsonResponse(body, status)) : retry.promise
        })
      )
      render()
      await settle()
      expect(container.querySelector('[role="alert"]')).not.toBeNull()
      expectNoProviderControls()
      const retryButton = [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Try again'
      )
      expect(retryButton).toBeDefined()
      act(() => retryButton!.click())
      await settle()
      expect(requests).toBe(2)
      expectNoProviderControls()
      await act(async () => {
        retry.resolve(jsonResponse({ blacklistedProviders: blacklist }))
      })
      await settle()
      expect(container.querySelector('[role="alert"]')).toBeNull()
      expect(providerControl('anthropic')?.getAttribute('aria-label')).toBe('anthropic: Allowed')
      expect(Boolean(providerControl('openai'))).toBe(!blacklist.includes('openai'))
      setProviderState('anthropic', 'Can request')
      expect(providerControl('anthropic')?.getAttribute('aria-label')).toBe(
        'anthropic: Can request'
      )
    }
  )
})

describe('features an organization is not offered', () => {
  it('are neither shown nor changed by a bulk edit', async () => {
    const saved: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') saved.push(JSON.parse(String(init.body)).config)
        return createDeferred<Response>().promise
      })
    )
    client.setQueryData(allowedProvidersKeys.blacklisted(), { blacklistedProviders: [] })
    render(
      {
        ...group,
        isDefault: true,
        config: { ...group.config, hideTablesTab: true, disableMeetingRecording: true },
      },
      ['disableMeetingRecording'],
      'platform'
    )
    const press = (selector: string, label: string) => {
      const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
        (node) => node.textContent?.trim() === label || node.ariaLabel === label
      )
      if (!found) throw new Error(`Missing ${label}`)
      act(() => {
        found.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        found.click()
      })
    }
    expect(container.querySelector('[aria-label^="Tables: "]')).not.toBeNull()
    expect(container.querySelector('[aria-label^="Meeting Notes: "]')).toBeNull()

    press('button', 'Set shown permissions to')
    press('[role="menuitem"]', 'Allowed')
    press('button', 'Save')
    await settle()
    expect(saved).toEqual([{ hideTablesTab: false }])
  })
})
