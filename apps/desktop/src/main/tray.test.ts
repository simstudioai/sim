import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { nativeImage, session } from 'electron'
import { installTray, parseRecentChats, type RecentChat, type TrayDeps } from '@/main/tray'
// Same module instance the vi.mock factory returns, with mock-typed statics.
import { Menu, Tray } from '@/test/electron-mock'

function makeDeps(overrides: Partial<TrayDeps> = {}): TrayDeps {
  return {
    partition: () => 'persist:sim',
    appOrigin: () => 'https://sim.ai',
    lastRoute: () => '/workspace/ws1/home',
    openMainWindow: vi.fn(),
    openQuickChat: vi.fn(),
    platform: 'darwin',
    ...overrides,
  }
}

function _chat(id: number): RecentChat {
  return { id: `c${id}`, title: `Chat ${id}`, workspaceId: 'ws1', status: 'none' }
}

describe('parseRecentChats', () => {
  it('derives the sidebar status semantics: active > unread > none', () => {
    const payload = {
      chats: [
        // Streaming right now → active, regardless of seen state.
        {
          id: 'c1',
          title: 'Streaming',
          workspaceId: 'ws1',
          activeStreamId: 's1',
          updatedAt: '2026-07-19T10:00:00Z',
          lastSeenAt: '2026-07-19T11:00:00Z',
        },
        // Finished after last seen → unread.
        {
          id: 'c2',
          title: 'Fresh reply',
          workspaceId: 'ws1',
          activeStreamId: null,
          updatedAt: '2026-07-19T10:00:00Z',
          lastSeenAt: '2026-07-19T09:00:00Z',
        },
        // Never opened → unread.
        {
          id: 'c3',
          title: 'Never seen',
          workspaceId: 'ws1',
          activeStreamId: null,
          updatedAt: '2026-07-19T10:00:00Z',
          lastSeenAt: null,
        },
        // Seen since the last update → no dot.
        {
          id: 'c4',
          title: 'Caught up',
          workspaceId: 'ws1',
          activeStreamId: null,
          updatedAt: '2026-07-19T10:00:00Z',
          lastSeenAt: '2026-07-19T11:00:00Z',
        },
        // Legacy row without the status fields → no dot.
        { id: 'c5', title: 'Legacy', workspaceId: 'ws1' },
      ],
    }
    expect(parseRecentChats(payload).map((chat) => chat.status)).toEqual([
      'active',
      'unread',
      'unread',
      'none',
      'none',
    ])
  })
})

describe('installTray', () => {
  beforeEach(() => {
    Tray.instances.length = 0
    vi.mocked(nativeImage.createFromBitmap).mockClear()
    Menu.buildFromTemplate.mockClear()
  })

  it('drops the previous user’s chats when the server says signed out', async () => {
    // A 401 is an answer ("no user, no chats"), not a transport failure. If it
    // were treated as a failure the menu would keep listing the signed-out
    // user's chat titles to whoever picks the machine up next.
    let signedIn = true
    const fetchMock = vi.fn(async () =>
      signedIn
        ? {
            ok: true,
            status: 200,
            json: async () => ({ chats: [{ id: 'c1', title: 'Secret', workspaceId: 'ws1' }] }),
          }
        : { ok: false, status: 401, json: async () => ({}) }
    )
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      const tray = Tray.instances[0]
      await vi.advanceTimersByTimeAsync(0)
      const lastMenu = () => JSON.stringify(tray.setContextMenu.mock.calls.at(-1)?.[0])
      expect(lastMenu()).toContain('Secret')

      signedIn = false
      await vi.advanceTimersByTimeAsync(60_000)
      expect(lastMenu()).not.toContain('Secret')
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('stops refreshing once Sim says signed out, until a sign-in resumes it', async () => {
    let signedIn = false
    const fetchMock = vi.fn(async () =>
      signedIn
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              chats: [{ id: 'c1', title: 'Welcome back', workspaceId: 'ws1' }],
            }),
          }
        : { ok: false, status: 401, json: async () => ({}) }
    )
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      signedIn = true
      handle?.resumeRecentChats()
      await vi.advanceTimersByTimeAsync(0)
      const tray = Tray.instances[0]
      expect(JSON.stringify(tray.setContextMenu.mock.calls.at(-1)?.[0])).toContain('Welcome back')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetchMock).toHaveBeenCalledTimes(3)
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('stops refreshing at sign-out even while Sim is unreachable, until a sign-in', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      // Past the launch warm-up's retries.
      await vi.advanceTimersByTimeAsync(60_000)
      handle?.clearRecentChats()
      const callsAtSignOut = fetchMock.mock.calls.length
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fetchMock).toHaveBeenCalledTimes(callsAtSignOut)

      handle?.resumeRecentChats()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetchMock).toHaveBeenCalledTimes(callsAtSignOut + 2)
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('cancels the launch retries at sign-out while Sim is unreachable, until a sign-in', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      // The launch read and its first retry have failed; three retries are still to come.
      await vi.advanceTimersByTimeAsync(2_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      handle?.clearRecentChats()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)

      handle?.resumeRecentChats()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetchMock).toHaveBeenCalledTimes(4)
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('schedules no launch retry for a read that fails after sign-out', async () => {
    let failLaunchRead: () => void = () => {}
    const fetchMock = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          failLaunchRead = () => reject(new TypeError('fetch failed'))
        })
    )
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      handle?.clearRecentChats()
      failLaunchRead()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('drops the re-read a sign-in queued when a sign-out follows before it runs', async () => {
    let answerLaunchRead: () => void = () => {}
    const secretChats = {
      ok: true,
      status: 200,
      json: async () => ({ chats: [{ id: 'c1', title: 'Secret', workspaceId: 'ws1' }] }),
    }
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerLaunchRead = () => resolve(secretChats)
          })
      )
      .mockImplementation(async () => secretChats)
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      handle?.resumeRecentChats()
      handle?.clearRecentChats()
      answerLaunchRead()
      await vi.advanceTimersByTimeAsync(5 * 60_000)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const tray = Tray.instances[0]
      expect(JSON.stringify(tray.setContextMenu.mock.calls.at(-1)?.[0])).not.toContain('Secret')
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('neither retries nor re-reads after the tray is destroyed', async () => {
    let failLaunchRead: () => void = () => {}
    const fetchMock = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          failLaunchRead = () => reject(new TypeError('fetch failed'))
        })
    )
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      handle?.resumeRecentChats()
      handle?.destroy()
      failLaunchRead()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps refreshing through a refusal that is not a sign-out', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) }))
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('keeps refreshing after a sign-in when a request from before it answers signed out', async () => {
    let answerSignedOut: () => void = () => {}
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerSignedOut = () => resolve({ ok: false, status: 401, json: async () => ({}) })
          })
      )
      .mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ chats: [] }),
      }))
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)
    vi.useFakeTimers()

    const handle = installTray(makeDeps())
    try {
      handle?.resumeRecentChats()
      answerSignedOut()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetchMock).toHaveBeenCalledTimes(3)
    } finally {
      handle?.destroy()
      vi.useRealTimers()
    }
  })

  it('clearRecentChats empties the menu immediately and voids an in-flight fetch', async () => {
    // Sign-out teardown calls this so the attached native menu cannot retain
    // the previous user's titles while an older request is still in flight.
    let release: (value: unknown) => void = () => {}
    const inFlight = new Promise((resolve) => {
      release = resolve
    })
    const fetchMock = vi.fn(async () => {
      await inFlight
      return {
        ok: true,
        status: 200,
        json: async () => ({ chats: [{ id: 'c1', title: 'Secret', workspaceId: 'ws1' }] }),
      }
    })
    vi.mocked(session.fromPartition).mockReturnValue({ fetch: fetchMock } as never)

    const handle = installTray(makeDeps())
    handle?.clearRecentChats()
    release(undefined)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())

    const tray = Tray.instances[0]
    expect(JSON.stringify(tray.setContextMenu.mock.calls.at(-1)?.[0])).not.toContain('Secret')
  })

  it('opens Sim on a left-click of the Windows notification-area icon', () => {
    // Windows shows the attached menu only on right-click, so without this a
    // left-click on the icon does nothing at all.
    const resized = {
      addRepresentation: vi.fn(),
      toPNG: vi.fn(() => Buffer.alloc(0)),
      setTemplateImage: vi.fn(),
    }
    vi.mocked(nativeImage.createFromPath).mockReturnValueOnce({
      isEmpty: () => false,
      crop: () => ({ resize: () => resized }),
    } as never)
    vi.mocked(session.fromPartition).mockReturnValue({
      fetch: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ chats: [] }) })),
    } as never)
    const openMainWindow = vi.fn()

    const handle = installTray(makeDeps({ platform: 'win32', openMainWindow }))
    try {
      const tray = Tray.instances[0]
      const onClick = tray.on.mock.calls.find(([event]) => event === 'click')?.[1]
      onClick?.()
      expect(openMainWindow).toHaveBeenCalledWith()
      expect(resized.setTemplateImage).not.toHaveBeenCalled()
    } finally {
      handle?.destroy()
    }
  })
})
