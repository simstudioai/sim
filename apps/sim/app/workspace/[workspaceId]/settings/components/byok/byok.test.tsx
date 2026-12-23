/**
 * @vitest-environment jsdom
 */

import { act, type ReactNode } from 'react'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  scope: { current: 'workspace' as 'workspace' | 'organization' },
  setScope: vi.fn(),
  hostContext: {
    current: {
      hostOrganizationId: 'org-1' as string | null,
      viewer: { isHostOrganizationAdmin: true },
    },
  },
  canManageWorkspace: { current: true },
  organizationResult: {
    current: {
      data: {
        keys: [
          {
            id: 'org-key-id',
            providerId: 'openai',
            name: 'Sensitive organization key',
            maskedKey: 'sk-org-secret',
          },
        ],
        entitled: true,
      },
      isLoading: false,
      error: undefined as Error | undefined,
    },
  },
  inheritedStatusError: { current: false },
  useOrganizationBYOKKeys: vi.fn(),
  mutation: () => ({ isPending: false, mutateAsync: vi.fn() }),
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('nuqs', () => ({
  useQueryState: () => [
    mocks.scope.current,
    (scope: 'workspace' | 'organization') => {
      mocks.scope.current = scope
      mocks.setScope(scope)
    },
  ],
}))

vi.mock('@sim/emcn', () => ({
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  EmptyLine: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  ChipTabs: ({
    options,
    value,
    onChange,
  }: {
    options: ReadonlyArray<{ value: string; label: string }>
    value: string
    onChange: (value: string) => void
  }) => (
    <nav>
      {options.map((option) => (
        <button
          key={option.value}
          type='button'
          aria-current={option.value === value ? 'page' : undefined}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </nav>
  ),
}))

vi.mock('@/components/resource-states', () => ({
  QueryLoadError: ({ fallback }: { fallback: string }) => <p role='alert'>{fallback}</p>,
  ResourceLoadError: ({ message }: { message: string }) => <p role='alert'>{message}</p>,
}))

vi.mock('@/components/settings/navigation', () => ({
  canMutateWorkspaceSettingsSection: () => mocks.canManageWorkspace.current,
  workspaceRoleCapabilities: () => ({ canEdit: true, canAdmin: true }),
}))

/** Hosted-only scope switching; read through the deployment shape at render time. */
beforeAll(() => setEnvFlags({ isHosted: true }))
afterAll(resetEnvFlagsMock)

vi.mock('@/app/workspace/[workspaceId]/providers/workspace-host-provider', () => ({
  useWorkspaceHostContext: () => mocks.hostContext.current,
}))

vi.mock('@/app/workspace/[workspaceId]/providers/workspace-permissions-provider', () => ({
  useUserPermissionsContext: () => ({}),
}))

vi.mock('@/app/workspace/[workspaceId]/settings/components/use-settings-search', () => ({
  useSettingsSearch: () => ['', vi.fn()],
}))

vi.mock('@/components/settings/settings-panel', () => ({
  SettingsPanel: ({
    children,
    actions,
  }: {
    children: ReactNode
    actions?: Array<{
      id: string
      label: string
      active?: boolean
      disabled?: boolean
      onSelect: () => void
    }>
  }) => (
    <main>
      <header>
        {(actions ?? []).map((action) => (
          <button
            key={action.id}
            type='button'
            aria-pressed={action.active}
            disabled={action.disabled}
            onClick={action.onSelect}
          >
            {action.label}
          </button>
        ))}
      </header>
      {children}
    </main>
  ),
}))

vi.mock('@/app/workspace/[workspaceId]/settings/components/byok/byok-key-manager', () => ({
  BYOKKeyManager: ({
    providers,
    keysByProvider,
    capabilities,
    keyUsageDescription,
  }: {
    providers: Array<{ id: string; name: string; badge?: ReactNode }>
    keysByProvider: ReadonlyMap<
      string,
      Array<{ id: string; name: string | null; maskedKey: string }>
    >
    capabilities: { add: boolean; update: boolean; delete: boolean }
    keyUsageDescription?: string | ((providerId: string) => string | undefined)
  }) => (
    <section
      aria-label='BYOK manager'
      data-capabilities={`${capabilities.add}:${capabilities.update}:${capabilities.delete}`}
    >
      {keyUsageDescription && (
        <p>
          {typeof keyUsageDescription === 'function'
            ? keyUsageDescription('anthropic')
            : keyUsageDescription}
        </p>
      )}
      {providers.map((provider) => (
        <div key={provider.id}>
          {provider.name}
          {provider.badge}
        </div>
      ))}
      {[...keysByProvider.values()].flat().map((key) => (
        <div key={key.id}>{`${key.name ?? 'Unnamed key'} ${key.maskedKey}`}</div>
      ))}
    </section>
  ),
}))

vi.mock('@/hooks/queries/access-requests', () => ({
  useDiscoverAccessRequests: () => ({ data: undefined }),
}))
vi.mock('@/hooks/use-permission-config', () => ({
  usePermissionConfig: () => ({ isModelProviderAllowed: () => true, isLoading: false }),
}))
vi.mock('@/hooks/queries/byok-keys', () => ({
  useBYOKKeys: () => ({
    data: {
      keys: [
        {
          id: 'workspace-key-id',
          providerId: 'openai',
          name: 'Workspace key',
          maskedKey: 'sk-workspace',
        },
      ],
    },
    isLoading: false,
  }),
  useOrganizationBYOKKeys: (...args: unknown[]) => {
    mocks.useOrganizationBYOKKeys(...args)
    return mocks.organizationResult.current
  },
  useInheritedBYOKStatus: () => ({
    data: { inheritedProviderIds: ['anthropic'] },
    isError: mocks.inheritedStatusError.current,
    error: mocks.inheritedStatusError.current
      ? new ApiClientError({ status: 403, message: 'Forbidden', body: null })
      : null,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useUpsertBYOKKey: mocks.mutation,
  useDeleteBYOKKey: mocks.mutation,
  useUpsertOrganizationBYOKKey: mocks.mutation,
  useDeleteOrganizationBYOKKey: mocks.mutation,
}))

import { ApiClientError } from '@/lib/api/client/errors'
import { BYOK } from '@/app/workspace/[workspaceId]/settings/components/byok/byok'

nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'workspace-1' })

describe('BYOK scope access', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.scope.current = 'workspace'
    mocks.hostContext.current.hostOrganizationId = 'org-1'
    mocks.hostContext.current.viewer.isHostOrganizationAdmin = true
    mocks.canManageWorkspace.current = true
    mocks.organizationResult.current.data.entitled = true
    mocks.organizationResult.current.error = undefined
    mocks.inheritedStatusError.current = false

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<BYOK />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('switches an organization admin safely and falls back without rendering cached org metadata', () => {
    expect(container.textContent).toContain('Workspace key sk-workspace')
    expect(container.textContent).toContain('Inherited from organization')
    expect(mocks.useOrganizationBYOKKeys).toHaveBeenLastCalledWith(undefined, {
      enabled: false,
    })

    const organizationAction = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Organization'
    )
    expect(organizationAction).toBeDefined()

    act(() => {
      organizationAction?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      root.render(<BYOK />)
    })

    expect(mocks.setScope).toHaveBeenCalledWith('organization')
    expect(mocks.useOrganizationBYOKKeys).toHaveBeenLastCalledWith('org-1', { enabled: true })
    expect(container.textContent).toContain('Sensitive organization key sk-org-secret')
    expect(container.querySelector('[aria-label="BYOK manager"]')).toHaveAttribute(
      'data-capabilities',
      'true:true:true'
    )

    mocks.organizationResult.current.data.entitled = false
    act(() => root.render(<BYOK />))
    expect(container.querySelector('[aria-label="BYOK manager"]')).toHaveAttribute(
      'data-capabilities',
      'false:false:true'
    )

    mocks.hostContext.current.viewer.isHostOrganizationAdmin = false
    act(() => root.render(<BYOK />))

    expect(mocks.scope.current).toBe('organization')
    expect(mocks.useOrganizationBYOKKeys).toHaveBeenLastCalledWith(undefined, {
      enabled: false,
    })
    expect(container.textContent).not.toContain('Sensitive organization key')
    expect(container.textContent).not.toContain('sk-org-secret')
    expect(container.textContent).toContain('Workspace key sk-workspace')
    expect(container.textContent).toContain('Inherited from organization')
    expect(container.querySelector('[aria-label="BYOK manager"]')).toHaveAttribute(
      'data-capabilities',
      'true:true:true'
    )
    expect([...container.querySelectorAll('button')]).toHaveLength(0)

    mocks.inheritedStatusError.current = true
    act(() => root.render(<BYOK />))

    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Inherited from organization')
    expect(container.querySelector('[aria-label="BYOK manager"]')).toHaveAttribute(
      'data-capabilities',
      'true:true:true'
    )
  })
})
