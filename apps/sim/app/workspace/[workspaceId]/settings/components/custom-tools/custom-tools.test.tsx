/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from 'react'
import { emcnIconsMock } from '@sim/testing/mocks/emcn-icons.mock'
import { emcnMock } from '@sim/testing/mocks/emcn.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'

const { mockUseCustomTools } = vi.hoisted(() => ({ mockUseCustomTools: vi.fn() }))

vi.mock('@sim/emcn', () => ({
  ...emcnMock,
  ActivityRow: () => <li data-testid='tool-row' />,
  EmptyLine: () => <p data-testid='empty-line' />,
}))
vi.mock('@sim/emcn/icons', () => emcnIconsMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/hooks/queries/custom-tools', () => ({ useCustomTools: mockUseCustomTools }))
vi.mock('@/components/settings/navigation', () => ({
  canMutateWorkspaceSettingsSection: () => true,
}))
vi.mock('@/app/workspace/[workspaceId]/providers/workspace-permissions-provider', () => ({
  useUserPermissionsContext: () => ({}),
}))
vi.mock('@/components/settings/use-settings-subview', () => ({
  useSettingsSubview: () => ({ id: null, creating: false }),
}))
vi.mock('@/app/workspace/[workspaceId]/settings/components/use-settings-search', () => ({
  useSettingsSearch: () => ['', () => {}],
}))
vi.mock('@/components/settings/settings-panel', () => ({
  SettingsPanel: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/app/workspace/[workspaceId]/settings/components/settings-list', () => ({
  SettingsList: ({ children }: { children?: ReactNode }) => <ul>{children}</ul>,
}))
vi.mock('@/app/workspace/[workspaceId]/settings/components/settings-query-error', () => ({
  SettingsQueryErrorState: () => <div data-testid='load-notice' />,
}))

import { CustomTools } from '@/app/workspace/[workspaceId]/settings/components/custom-tools/custom-tools'

const TOOLS = [{ id: 'tool-1', title: 'Lookup', schema: { function: { name: 'lookup' } } }]

/** A refetch that failed after the tools had loaded once. */
function failedRefetch(status: number) {
  return {
    data: TOOLS,
    error: new ApiClientError({ status, message: 'Request failed', body: null }),
    isError: true,
    isPending: false,
    isPlaceholderData: false,
    isFetching: false,
    refetch: vi.fn(),
  }
}

let container: HTMLDivElement
let root: Root

function render() {
  act(() => root.render(<CustomTools />))
  return {
    rows: container.querySelectorAll('[data-testid="tool-row"]').length,
    notices: container.querySelectorAll('[data-testid="load-notice"]').length,
  }
}

beforeEach(() => {
  nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'ws-1' })
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
})

describe('CustomTools after a failed refetch', () => {
  it('clears the cached tools when the server refuses the read', () => {
    mockUseCustomTools.mockReturnValue(failedRefetch(403))

    expect(render()).toEqual({ rows: 0, notices: 1 })
  })

  it('keeps the cached tools and raises the notice when the refetch fails for another reason', () => {
    mockUseCustomTools.mockReturnValue(failedRefetch(500))

    expect(render()).toEqual({ rows: 1, notices: 1 })
  })
})
