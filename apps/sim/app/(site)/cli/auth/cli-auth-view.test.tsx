/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { stubResizeObserver } from '@sim/testing/mocks/browser-apis.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockApprove, mockUseWorkspaces } = vi.hoisted(() => ({
  mockApprove: vi.fn(),
  mockUseWorkspaces: vi.fn(),
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('nuqs', () => ({
  useQueryStates: () => [
    {
      request: 'a'.repeat(43),
      challenge: 'b'.repeat(43),
      pairing: 'ABCD-2345',
      scope: 'platform',
      workspace: null,
      access: null,
      expires: null,
    },
  ],
}))

vi.mock('@/hooks/queries/cli-auth', () => ({
  useApproveCliAuth: () => ({
    mutate: mockApprove,
    isPending: false,
    isSuccess: false,
    isError: false,
    error: null,
  }),
}))

vi.mock('@/hooks/queries/workspace', () => ({
  useWorkspacesWithMetadata: mockUseWorkspaces,
}))

import { CliAuthView } from '@/app/(site)/cli/auth/cli-auth-view'

let container: HTMLDivElement
let root: Root

function render() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root.render(<CliAuthView />)
  })
}

/** The primary CTA is the only button whose label mentions connecting. */
function connectButton(): HTMLButtonElement {
  const buttons = [...container.querySelectorAll('button')] as HTMLButtonElement[]
  const button = buttons.find((b) => /connect/i.test(b.textContent ?? ''))
  if (!button) throw new Error('Connect button not found')
  return button
}

const LOADED = {
  isPending: false,
  isError: false,
  data: {
    workspaces: [
      { id: 'ws_admin', name: 'Acme', permissions: 'admin' },
      { id: 'ws_member', name: 'Other', permissions: 'write' },
    ],
    lastActiveWorkspaceId: 'ws_admin',
  },
}

describe('CliAuthView workspace loading', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    stubResizeObserver()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('issues a personal key even when the approver is a workspace admin', () => {
    mockUseWorkspaces.mockReturnValue(LOADED)
    render()
    act(() => {
      connectButton().click()
    })

    expect(mockApprove).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'platform',
        workspaceId: 'ws_admin',
        bindKeyToWorkspace: false,
      }),
      expect.anything()
    )
  })
})
