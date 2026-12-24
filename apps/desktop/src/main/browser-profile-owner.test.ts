import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserProfileHasOwner,
  createBrowserProfileGate,
  disownBrowserProfile,
  followBrowserProfileOwner,
  holdBrowserProfileForOwner,
} from '@/main/browser-profile-owner'
import { type ConfigStore, createConfigStore } from '@/main/config'

let directory: string
let config: ConfigStore

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'sim-browser-owner-'))
  config = createConfigStore(join(directory, 'settings.json'), {})
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

/** The settings a relaunch reads, so an owner that was never written to disk does not count. */
const relaunched = () => createConfigStore(join(directory, 'settings.json'), {})

describe('built-in browser profile owner', () => {
  it('keeps the profile when the same person signs back in after their session ended', async () => {
    const clearProfile = vi.fn(async () => {})
    await followBrowserProfileOwner(config, 'user-a', clearProfile)
    expect(browserProfileHasOwner(relaunched())).toBe(true)

    await followBrowserProfileOwner(relaunched(), 'user-a', clearProfile)
    expect(clearProfile).not.toHaveBeenCalled()
  })

  it('wipes the profile before a different person uses it', async () => {
    const clearProfile = vi.fn(async () => {})
    await followBrowserProfileOwner(config, 'user-a', clearProfile)
    await followBrowserProfileOwner(config, 'user-b', clearProfile)
    expect(clearProfile).toHaveBeenCalledOnce()
    await followBrowserProfileOwner(relaunched(), 'user-b', clearProfile)
    expect(clearProfile).toHaveBeenCalledOnce()
  })

  it('keeps a held profile while whoever signed in cannot be read, and wipes it for someone else', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    holdBrowserProfileForOwner(config)
    const clearProfile = vi.fn(async () => {})
    const next = relaunched()
    await followBrowserProfileOwner(next, null, clearProfile)
    expect(clearProfile).not.toHaveBeenCalled()
    expect(next.get('browserProfileAwaitsOwner')).toBe(true)

    await followBrowserProfileOwner(next, 'user-b', clearProfile)
    expect(clearProfile).toHaveBeenCalledOnce()
    expect(browserProfileHasOwner(relaunched())).toBe(true)
  })

  it('wipes a profile signed out of even when whoever signed in cannot be read', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    disownBrowserProfile(config)
    const clearProfile = vi.fn(async () => {})
    await followBrowserProfileOwner(relaunched(), null, clearProfile)
    expect(clearProfile).toHaveBeenCalledOnce()
  })

  it('keeps a held profile once its owner is confirmed back', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    holdBrowserProfileForOwner(config)
    const clearProfile = vi.fn(async () => {})
    await followBrowserProfileOwner(relaunched(), 'user-a', clearProfile)
    await followBrowserProfileOwner(relaunched(), null, clearProfile)
    expect(clearProfile).not.toHaveBeenCalled()
  })

  it('leaves the profile disowned when the wipe fails, so the next sign-in wipes again', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    await expect(
      followBrowserProfileOwner(config, 'user-b', async () => {
        throw new Error('locked')
      })
    ).rejects.toThrow('locked')

    const clearProfile = vi.fn(async () => {})
    await followBrowserProfileOwner(relaunched(), 'user-b', clearProfile)
    expect(clearProfile).toHaveBeenCalledOnce()
  })

  it('repeats a sign-out wipe at the next sign-in, even by the same person', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    disownBrowserProfile(config)
    expect(browserProfileHasOwner(relaunched())).toBe(false)

    const clearProfile = vi.fn(async () => {})
    await followBrowserProfileOwner(relaunched(), 'user-a', clearProfile)
    expect(clearProfile).toHaveBeenCalledOnce()
  })

  it('lets the person signed in adopt a profile from before owners were recorded', async () => {
    const clearProfile = vi.fn(async () => {})
    expect(browserProfileHasOwner(config)).toBe(false)
    await followBrowserProfileOwner(config, 'user-a', clearProfile)
    expect(clearProfile).not.toHaveBeenCalled()
    expect(browserProfileHasOwner(config)).toBe(true)
  })

  it('shuts the browser while a new session is checked, wiping before a different account gets in', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    let finishWipe = () => {}
    const clearProfile = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishWipe = resolve
        })
    )
    // A sign-in that replaced user-a's session cookie without a sign-out first.
    const swap = createBrowserProfileGate({
      config,
      readUser: async () => 'user-b',
      signingOut: () => false,
      clearProfile,
      closeBrowser: vi.fn(),
    })
    void swap.follow()
    const ready = swap.ready()
    expect(ready).not.toBe(true)
    let opened: boolean | undefined
    void Promise.resolve(ready).then((value) => {
      opened = value
    })
    await vi.waitFor(() => expect(clearProfile).toHaveBeenCalledOnce())
    expect(opened).toBeUndefined()
    finishWipe()
    await vi.waitFor(() => expect(opened).toBe(true))
    expect(swap.ready()).toBe(true)
  })

  it('reads a new session again before holding the profile for its owner', async () => {
    vi.useFakeTimers()
    try {
      await followBrowserProfileOwner(config, 'user-a', async () => {})
      const clearProfile = vi.fn(async () => {})
      const reads: (string | null)[] = [null, 'user-a']
      const readUser = vi.fn(async () => reads.shift() ?? null)
      const gate = createBrowserProfileGate({
        config,
        readUser,
        signingOut: () => false,
        clearProfile,
        closeBrowser: vi.fn(),
      })
      void gate.follow()
      const ready = gate.ready()
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(ready).resolves.toBe(true)
      expect(readUser).toHaveBeenCalledTimes(2)
      expect(clearProfile).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the profile shut and intact while a new session cannot be read, then follows who it is', async () => {
    vi.useFakeTimers()
    try {
      await followBrowserProfileOwner(config, 'user-a', async () => {})
      const clearProfile = vi.fn(async () => {})
      const closeBrowser = vi.fn()
      let user: string | null = null
      const readUser = vi.fn(async () => user)
      const gate = createBrowserProfileGate({
        config,
        readUser,
        signingOut: () => false,
        clearProfile,
        closeBrowser,
      })
      void gate.follow()
      const ready = gate.ready()
      await vi.advanceTimersByTimeAsync(4_000)
      await expect(ready).resolves.toBe(false)
      expect(clearProfile).not.toHaveBeenCalled()
      expect(closeBrowser).toHaveBeenCalledOnce()
      expect(browserProfileHasOwner(relaunched())).toBe(true)

      // Using the browser reads the account again, but not while the last read is recent.
      const reads = readUser.mock.calls.length
      await expect(gate.ready()).resolves.toBe(false)
      expect(readUser).toHaveBeenCalledTimes(reads)
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(gate.ready()).resolves.toBe(false)
      expect(readUser).toHaveBeenCalledTimes(reads + 1)

      user = 'user-a'
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(gate.ready()).resolves.toBe(true)
      expect(clearProfile).not.toHaveBeenCalled()

      user = null
      void gate.follow()
      await vi.advanceTimersByTimeAsync(4_000)
      user = 'user-b'
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(gate.ready()).resolves.toBe(true)
      expect(clearProfile).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('finishes a new session check a quit interrupted before opening the profile at launch', async () => {
    vi.useFakeTimers()
    try {
      await followBrowserProfileOwner(config, 'user-a', async () => {})
      createBrowserProfileGate({
        config,
        readUser: () => new Promise(() => {}),
        signingOut: () => false,
        clearProfile: vi.fn(async () => {}),
        closeBrowser: vi.fn(),
      }).follow()

      // Relaunched with the new token already stored, so only the launch check runs.
      const clearProfile = vi.fn(async () => {})
      const launch = createBrowserProfileGate({
        config: relaunched(),
        readUser: async () => null,
        signingOut: () => false,
        clearProfile,
        closeBrowser: vi.fn(),
      })
      void launch.follow({ shut: false })
      const ready = launch.ready()
      expect(ready).not.toBe(true)
      await vi.advanceTimersByTimeAsync(4_000)
      await expect(ready).resolves.toBe(false)
      expect(clearProfile).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a profile with no recorded owner open and intact when a new session cannot be read', async () => {
    vi.useFakeTimers()
    try {
      const clearProfile = vi.fn(async () => {})
      const closeBrowser = vi.fn()
      let user: string | null = null
      const gate = createBrowserProfileGate({
        config,
        readUser: async () => user,
        signingOut: () => false,
        clearProfile,
        closeBrowser,
      })
      void gate.follow()
      const ready = gate.ready()
      await vi.advanceTimersByTimeAsync(4_000)
      await expect(ready).resolves.toBe(true)
      expect(clearProfile).not.toHaveBeenCalled()
      expect(closeBrowser).not.toHaveBeenCalled()
      expect(browserProfileHasOwner(relaunched())).toBe(false)

      user = 'user-a'
      await gate.follow({ shut: false })
      expect(clearProfile).not.toHaveBeenCalled()
      expect(browserProfileHasOwner(relaunched())).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stays shut for a newer session while an older check confirms the owner', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    let answerNewer: (userId: string) => void = () => {}
    const readUser = vi
      .fn<() => Promise<string | null | undefined>>()
      .mockResolvedValueOnce('user-a')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerNewer = resolve
          })
      )
    const clearProfile = vi.fn(async () => {})
    const gate = createBrowserProfileGate({
      config,
      readUser,
      signingOut: () => false,
      clearProfile,
      closeBrowser: vi.fn(),
    })
    void gate.follow()
    let early: boolean | undefined
    void Promise.resolve(gate.ready()).then((value) => {
      early = value
    })
    void gate.follow()
    await vi.waitFor(() => expect(readUser).toHaveBeenCalledTimes(2))
    let late: boolean | undefined
    void Promise.resolve(gate.ready()).then((value) => {
      late = value
    })
    await Promise.resolve()
    expect(early).toBeUndefined()
    expect(late).toBeUndefined()

    answerNewer('user-b')
    await vi.waitFor(() => expect(late).toBe(true))
    expect(early).toBe(true)
    expect(clearProfile).toHaveBeenCalledOnce()
  })

  it('keeps the browser shut after a sign-out whose wipe failed, and wipes at the next check', async () => {
    await followBrowserProfileOwner(config, 'user-a', async () => {})
    disownBrowserProfile(config)
    // The sign-out's wipe failed (or the app died first): nothing is erased yet.
    const clearProfile = vi.fn(async () => {})
    const gate = createBrowserProfileGate({
      config: relaunched(),
      readUser: async () => undefined,
      signingOut: () => false,
      clearProfile,
      closeBrowser: vi.fn(),
    })
    await gate.follow({ shut: false })
    await expect(gate.ready()).resolves.toBe(false)

    const signedIn = createBrowserProfileGate({
      config: relaunched(),
      readUser: async () => 'user-a',
      signingOut: () => false,
      clearProfile,
      closeBrowser: vi.fn(),
    })
    void signedIn.follow()
    await expect(signedIn.ready()).resolves.toBe(true)
    expect(clearProfile).toHaveBeenCalledOnce()
  })

  it('fails rather than carry on when the ownership markers do not reach disk', () => {
    const unwritable = {
      get: config.get.bind(config),
      set: config.set.bind(config),
      flush: () => false,
    }
    expect(() => disownBrowserProfile(unwritable)).toThrow(
      'Could not persist who the browser profile belongs to'
    )
    expect(() => holdBrowserProfileForOwner(unwritable)).toThrow(
      'Could not persist who the browser profile belongs to'
    )
  })

  it('leaves the browser open while the launch check reads the session', () => {
    const launch = createBrowserProfileGate({
      config,
      readUser: () => new Promise(() => {}),
      signingOut: () => false,
      clearProfile: vi.fn(async () => {}),
      closeBrowser: vi.fn(),
    })
    void launch.follow({ shut: false })
    expect(launch.ready()).toBe(true)
  })

  describe('gate', () => {
    function gate(
      readUser: () => Promise<string | null | undefined>,
      clearProfile = vi.fn(async () => {})
    ) {
      return {
        clearProfile,
        gate: createBrowserProfileGate({
          config,
          readUser,
          signingOut: () => false,
          clearProfile,
          closeBrowser: vi.fn(),
        }),
      }
    }

    beforeEach(async () => {
      // user-a's session ended by itself, leaving their profile held.
      await followBrowserProfileOwner(config, 'user-a', async () => {})
      holdBrowserProfileForOwner(config)
    })

    it('stays shut while nobody is signed in', async () => {
      const { gate: shut } = gate(async () => undefined)
      await expect(shut.ready()).resolves.toBe(false)
      await shut.follow()
      await expect(shut.ready()).resolves.toBe(false)
    })

    it('opens for someone else only once the wipe is done', async () => {
      let finishWipe = () => {}
      const clearProfile = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishWipe = resolve
          })
      )
      const { gate: check } = gate(async () => 'user-b', clearProfile)
      void check.follow()
      let opened: boolean | undefined
      void Promise.resolve(check.ready()).then((ready) => {
        opened = ready
      })
      await vi.waitFor(() => expect(clearProfile).toHaveBeenCalledOnce())
      expect(opened).toBeUndefined()
      finishWipe()
      await vi.waitFor(() => expect(opened).toBe(true))
      expect(check.ready()).toBe(true)
    })

    it('opens for the owner without a wipe, and stays shut when the wipe fails', async () => {
      const owner = gate(async () => 'user-a')
      void owner.gate.follow()
      await expect(owner.gate.ready()).resolves.toBe(true)
      expect(owner.clearProfile).not.toHaveBeenCalled()

      holdBrowserProfileForOwner(config)
      const failing = gate(
        async () => 'user-b',
        vi.fn(async () => {
          throw new Error('locked')
        })
      )
      void failing.gate.follow()
      await expect(failing.gate.ready()).resolves.toBe(false)
    })
  })
})
