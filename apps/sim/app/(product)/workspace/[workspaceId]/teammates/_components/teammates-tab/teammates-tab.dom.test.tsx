/**
 * @vitest-environment jsdom
 *
 * The Teammates tab: removing a teammate and revoking an invite are destructive. Failure mode:
 * either action firing from the row menu with no confirmation.
 */
import { act, type ReactNode } from 'react'
import { stubDialog, stubResizeObserver } from '@sim/testing/mocks/browser-apis.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => nextNavigationMock)

const seam = vi.hoisted(() => ({
  removeMember: vi.fn(async () => undefined),
  cancelInvitation: vi.fn(async () => undefined),
}))

vi.mock('@/app/(product)/_lib/surface-scope', () => ({
  useSurfaceScope: () => ({ routePrefix: '/o/org' }),
}))
vi.mock('@/app/(product)/_components/workspace/workspace-page/workspace-page', () => ({
  LiveWorkspacePage: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/hooks/queries/workspace-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaceHostContextQuery: () => ({
    data: { viewer: { permission: 'admin' } },
    isPending: false,
  }),
}))
vi.mock('@/app/(product)/_lib/data/teammates', async (importOriginal) => {
  const idle = { mutateAsync: vi.fn(), isPending: false }
  return {
    ...(await importOriginal<object>()),
    useCancelWorkspaceInvitation: () => ({ ...idle, mutateAsync: seam.cancelInvitation }),
    useDeploymentShape: () => ({ billingEnabled: false }),
    useRemoveWorkspaceMember: () => ({ ...idle, mutateAsync: seam.removeMember }),
    useResendWorkspaceInvitation: () => idle,
    useSession: () => ({ data: { user: { id: 'viewer' } } }),
    useTeammateList: () => ({
      status: 'success',
      retrying: false,
      retry: () => undefined,
      term: '',
      search: '',
      setSearch: () => undefined,
      loadMore: { hasMore: false },
      teammates: [
        {
          kind: 'member',
          userId: 'viewer',
          email: 'viewer@sim.test',
          name: 'Viewer',
          image: null,
          permissionType: 'admin',
          joinedAt: '2026-01-01T00:00:00.000Z',
          isExternal: false,
          roleSource: 'explicit',
          isOrgAdmin: false,
          isBilledAccount: false,
        },
        {
          kind: 'member',
          userId: 'ada',
          email: 'ada@sim.test',
          name: 'Ada',
          image: null,
          permissionType: 'write',
          joinedAt: '2026-01-01T00:00:00.000Z',
          isExternal: false,
          roleSource: 'explicit',
          isOrgAdmin: false,
          isBilledAccount: false,
        },
        {
          kind: 'invitation',
          invitationId: 'inv-1',
          email: 'grace@sim.test',
          permissionType: 'read',
          isExternal: false,
          token: 't',
        },
      ],
    }),
    useUpdateWorkspacePermissions: () => idle,
    useWorkspaceInvitePolicy: () => ({ inviteDisabledReason: null, isInvitationsDisabled: false }),
    useWorkspacesQuery: () => ({ data: [{ id: 'ws', name: 'Workspace', organizationId: null }] }),
    workspaceRoleLockReason: () => null,
  }
})

import { TeammatesTab } from '@/app/(product)/workspace/[workspaceId]/teammates/_components/teammates-tab/teammates-tab'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  stubResizeObserver()
  stubDialog()
  // jsdom lays nothing out, and the rows' scroller mounts only the rows its height reaches.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(960)
  seam.removeMember.mockClear()
  seam.cancelInvitation.mockClear()
  container = document.createElement('div')
  container.setAttribute('data-emcn', '')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function view() {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}
    >
      <TeammatesTab workspaceId='ws' />
    </QueryClientProvider>
  )
}

async function choose(row: string, item: string) {
  const trigger = [...container.querySelectorAll<HTMLTableRowElement>('tr')]
    .find((candidate) => candidate.textContent?.includes(row))
    ?.querySelector<HTMLButtonElement>('button[aria-label="Teammate actions"]')
  await act(async () => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
      trigger?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
  })
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (candidate) => candidate.textContent === item
  )
  await act(async () => entry?.click())
}

async function confirm(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(
    (candidate) => candidate.textContent === label
  )
  await act(async () => button?.click())
}

it('removes a teammate only once the viewer confirms', async () => {
  act(() => root.render(view()))
  await choose('Ada', 'Remove')
  expect(seam.removeMember).not.toHaveBeenCalled()
  await confirm('Remove')
  expect(seam.removeMember).toHaveBeenCalledWith({ userId: 'ada', workspaceId: 'ws' })
})

it('revokes an invite only once the viewer confirms', async () => {
  act(() => root.render(view()))
  await choose('grace@sim.test', 'Revoke invite')
  expect(seam.cancelInvitation).not.toHaveBeenCalled()
  await confirm('Revoke')
  expect(seam.cancelInvitation).toHaveBeenCalledWith({ invitationId: 'inv-1', workspaceId: 'ws' })
})
