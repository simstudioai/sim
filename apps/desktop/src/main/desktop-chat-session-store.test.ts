import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import {
  type BrowserSessionSnapshot,
  type DesktopChatSessionEncryptionProvider,
  DesktopChatSessionStore,
  type TerminalSessionSnapshot,
} from '@/main/desktop-chat-session-store'

function encryption(available = true): DesktopChatSessionEncryptionProvider {
  return {
    isEncryptionAvailable: vi.fn(() => available),
    encryptString: vi.fn((value: string) => Buffer.from(`sealed:${value}`, 'utf8')),
    decryptString: vi.fn((value: Buffer) => {
      const encoded = value.toString('utf8')
      if (!encoded.startsWith('sealed:')) throw new Error('not encrypted by this provider')
      return encoded.slice('sealed:'.length)
    }),
  }
}

const ORIGIN = 'https://www.sim.ai'
const BROWSER: BrowserSessionSnapshot = {
  v: 1,
  tabs: [{ url: 'https://example.com/inbox' }, { url: 'about:blank' }],
  activeIndex: 1,
  downloads: [
    {
      id: 'download-1',
      filename: 'report.csv',
      state: 'completed',
      receivedBytes: 2_048,
      totalBytes: 2_048,
      startedAt: '2026-07-31T12:00:00.000Z',
      savePath: '/Users/ada/Downloads/report.csv',
      accountData: true,
    },
    {
      id: 'download-2',
      filename: 'invoice.pdf',
      state: 'completed',
      receivedBytes: 1_024,
      totalBytes: 1_024,
      startedAt: '2026-07-31T11:00:00.000Z',
      savePath: '/Users/ada/Downloads/invoice.pdf',
      accountData: false,
    },
  ],
}
const TERMINAL: TerminalSessionSnapshot = {
  v: 1,
  tabs: [{ cwd: '/Users/ada/code' }, { cwd: '/tmp/build' }],
  activeIndex: 0,
}

let directory: string
let filePath: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'sim-desktop-chat-sessions-'))
  filePath = join(directory, 'desktop-chat-sessions.json')
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

function open(
  provider: DesktopChatSessionEncryptionProvider = encryption(),
  now: () => number = Date.now
): DesktopChatSessionStore {
  const store = new DesktopChatSessionStore(filePath, {
    encryption: provider,
    now,
    writeDelayMs: 60_000,
  })
  store.initialize()
  return store
}

function writeEncryptedPayload(
  provider: DesktopChatSessionEncryptionProvider,
  payload: unknown
): void {
  writeFileSync(
    filePath,
    JSON.stringify({
      v: 1,
      ciphertext: provider.encryptString(JSON.stringify(payload)).toString('base64'),
    })
  )
}

describe('DesktopChatSessionStore', () => {
  it('round-trips browser and terminal descriptors across app restarts', () => {
    const provider = encryption()
    const first = open(provider)

    expect(first.setBrowser(ORIGIN, 'chat-a', BROWSER)).toBe(true)
    expect(first.setTerminal(ORIGIN, 'chat-a', TERMINAL)).toBe(true)
    expect(first.flush()).toBe(true)

    const restarted = open(provider)
    expect(restarted.initialize()).toBe(true)
    expect(restarted.getBrowser(ORIGIN, 'chat-a')).toEqual(BROWSER)
    expect(restarted.getTerminal(ORIGIN, 'chat-a')).toEqual(TERMINAL)
  })

  it('keeps the browser tabs an expired session leaves for their owner, and drops them for someone else', () => {
    const provider = encryption()
    const first = open(provider)
    first.setBrowser(ORIGIN, 'chat-a', BROWSER)
    first.setTerminal(ORIGIN, 'chat-a', TERMINAL)
    first.setTerminal(ORIGIN, 'chat-b', TERMINAL)
    expect(first.flush()).toBe(true)

    // Teardown and crash recovery both run before the store is otherwise read.
    const expired = new DesktopChatSessionStore(filePath, { encryption: provider })
    expired.clearComponent('terminal')
    const owner = open(provider)
    expect(owner.getBrowser(ORIGIN, 'chat-a')).toEqual(BROWSER)
    expect(owner.getTerminal(ORIGIN, 'chat-a')).toBeNull()
    expect(owner.getTerminal(ORIGIN, 'chat-b')).toBeNull()

    owner.setTerminal(ORIGIN, 'chat-c', TERMINAL)
    owner.clearComponent('browser')
    const someoneElse = open(provider)
    expect(someoneElse.getBrowser(ORIGIN, 'chat-a')).toBeNull()
    expect(someoneElse.getTerminal(ORIGIN, 'chat-c')).toEqual(TERMINAL)
  })

  it('encrypts the complete descriptor payload and writes it owner-only', () => {
    const provider = encryption()
    const store = open(provider)
    store.setBrowser(ORIGIN, 'chat-secret', BROWSER)
    store.setTerminal(ORIGIN, 'chat-secret', TERMINAL)

    expect(store.flush()).toBe(true)

    const onDisk = readFileSync(filePath, 'utf8')
    expect(onDisk).not.toContain('chat-secret')
    expect(onDisk).not.toContain('example.com')
    expect(onDisk).not.toContain('/Users/ada/code')
    expect(onDisk).not.toContain('report.csv')
    expect(JSON.parse(onDisk)).toEqual({ v: 1, ciphertext: expect.any(String) })
    expect(provider.encryptString).toHaveBeenCalledOnce()
    // POSIX mode bits; on Windows the per-user %APPDATA% ACL keeps the file private.
    if (process.platform !== 'win32') expect(statSync(filePath).mode & 0o077).toBe(0)
  })

  it('does not replace the durable store with an oversized encrypted envelope', () => {
    const provider = encryption()
    const store = open(provider)
    store.setTerminal(ORIGIN, 'chat-existing', TERMINAL)
    expect(store.flush()).toBe(true)
    const existing = readFileSync(filePath, 'utf8')

    vi.mocked(provider.encryptString).mockReturnValueOnce(Buffer.alloc(8 * 1024 * 1024))
    store.setTerminal(ORIGIN, 'chat-new', TERMINAL)

    expect(store.flush()).toBe(false)
    expect(readFileSync(filePath, 'utf8')).toBe(existing)

    expect(store.flush()).toBe(true)
    expect(readFileSync(filePath, 'utf8')).not.toBe(existing)
  })

  it('migrates browser and terminal descriptors independently into one durable chat', () => {
    const provider = encryption()
    const store = open(provider)
    store.setBrowser(ORIGIN, 'pending:workspace-a', BROWSER)
    store.setTerminal(ORIGIN, 'pending:workspace-a', TERMINAL)

    expect(store.migrateBrowser(ORIGIN, 'pending:workspace-a', 'chat-resolved')).toBe(true)
    expect(store.getBrowser(ORIGIN, 'chat-resolved')).toEqual(BROWSER)
    expect(store.getTerminal(ORIGIN, 'chat-resolved')).toBeNull()
    expect(store.getBrowser(ORIGIN, 'pending:workspace-a')).toBeNull()
    expect(store.getTerminal(ORIGIN, 'pending:workspace-a')).toEqual(TERMINAL)

    expect(store.migrateTerminal(ORIGIN, 'pending:workspace-a', 'chat-resolved')).toBe(true)
    expect(store.getBrowser(ORIGIN, 'chat-resolved')).toEqual(BROWSER)
    expect(store.getTerminal(ORIGIN, 'chat-resolved')).toEqual(TERMINAL)
    expect(store.getBrowser(ORIGIN, 'pending:workspace-a')).toBeNull()
    expect(store.getTerminal(ORIGIN, 'pending:workspace-a')).toBeNull()

    expect(store.flush()).toBe(true)
    const restarted = open(provider)
    expect(restarted.getBrowser(ORIGIN, 'chat-resolved')).toEqual(BROWSER)
    expect(restarted.getTerminal(ORIGIN, 'chat-resolved')).toEqual(TERMINAL)
  })

  it('keeps identical chat ids isolated across server origins', () => {
    const store = open()
    store.setBrowser(ORIGIN, 'chat-a', BROWSER)
    store.setBrowser('https://self-hosted.example/path', 'chat-a', {
      v: 1,
      tabs: [{ url: 'https://other.example/' }],
      activeIndex: 0,
      downloads: [],
    })

    expect(store.getBrowser(ORIGIN, 'chat-a')?.tabs[0].url).toBe('https://example.com/inbox')
    expect(store.getBrowser('https://self-hosted.example', 'chat-a')?.tabs[0].url).toBe(
      'https://other.example/'
    )
  })

  it('filters unsafe or malformed values while loading an encrypted payload', () => {
    const provider = encryption()
    writeEncryptedPayload(provider, {
      v: 1,
      entries: [
        {
          origin: ORIGIN,
          scope: 'chat-valid',
          lastAccessedAt: 3,
          browser: {
            v: 1,
            tabs: [
              { url: 'https://user:password@example.com/private' },
              { url: 'file:///Users/ada/.ssh/id_ed25519' },
              { url: 'javascript:alert(1)' },
              { url: 'about:blank' },
              { url: 'http://localhost:3000/path' },
              { url: `https://example.com/${'x'.repeat(8_200)}` },
            ],
            activeIndex: 20,
            downloads: [],
          },
          terminal: {
            v: 1,
            tabs: [
              { cwd: '' },
              { cwd: '   ' },
              { cwd: '/tmp\0hidden' },
              { cwd: 'x'.repeat(4_097) },
              { cwd: '/Users/ada/code' },
            ],
            activeIndex: 50,
          },
        },
        {
          origin: ORIGIN,
          scope: 'pending:must-not-load',
          lastAccessedAt: 4,
          browser: BROWSER,
        },
        {
          origin: 'https://user:secret@sim.ai',
          scope: 'chat-bad-origin',
          lastAccessedAt: 5,
          browser: BROWSER,
        },
      ],
    })

    const store = open(provider)
    expect(store.initialize()).toBe(true)
    expect(store.getBrowser(ORIGIN, 'chat-valid')).toEqual({
      v: 1,
      tabs: [{ url: 'about:blank' }, { url: 'http://localhost:3000/path' }],
      activeIndex: 1,
      downloads: [],
    })
    expect(store.getTerminal(ORIGIN, 'chat-valid')).toEqual({
      v: 1,
      tabs: [{ cwd: '/Users/ada/code' }],
      activeIndex: 0,
    })
    expect(store.getBrowser(ORIGIN, 'pending:must-not-load')).toBeNull()
    expect(store.getBrowser(ORIGIN, 'chat-bad-origin')).toBeNull()
  })

  it('keeps only the 100 most recently used durable chat entries', () => {
    let timestamp = 1
    const provider = encryption()
    const store = open(provider, () => timestamp++)
    const snapshot: TerminalSessionSnapshot = {
      v: 1,
      tabs: [{ cwd: '/tmp' }],
      activeIndex: 0,
    }

    for (let index = 0; index < 100; index += 1) {
      store.setTerminal(ORIGIN, `chat-${index}`, snapshot)
    }
    expect(store.getTerminal(ORIGIN, 'chat-0')).toEqual(snapshot)
    store.setTerminal(ORIGIN, 'chat-100', snapshot)
    store.flush()

    const restarted = open(provider, () => timestamp++)
    restarted.initialize()
    expect(restarted.getTerminal(ORIGIN, 'chat-0')).toEqual(snapshot)
    expect(restarted.getTerminal(ORIGIN, 'chat-1')).toBeNull()
    expect(restarted.getTerminal(ORIGIN, 'chat-100')).toEqual(snapshot)
  })

  it('stays memory-only with no plaintext fallback when OS encryption is unavailable', () => {
    const provider = encryption(false)
    const store = open(provider)

    expect(store.initialize()).toBe(false)
    expect(store.setBrowser(ORIGIN, 'chat-a', BROWSER)).toBe(true)
    expect(store.getBrowser(ORIGIN, 'chat-a')).toEqual(BROWSER)
    expect(store.flush()).toBe(false)
    expect(provider.encryptString).not.toHaveBeenCalled()
    expect(existsSync(filePath)).toBe(false)
  })

  it('stays memory-only rather than overwriting corrupt or undecryptable files', () => {
    writeFileSync(filePath, '{not json')
    const corrupt = open()
    expect(corrupt.initialize()).toBe(false)
    expect(corrupt.getBrowser(ORIGIN, 'chat-a')).toBeNull()
    corrupt.setBrowser(ORIGIN, 'chat-new', BROWSER)
    expect(corrupt.flush()).toBe(false)
    expect(readFileSync(filePath, 'utf8')).toBe('{not json')

    const provider = encryption()
    writeFileSync(filePath, JSON.stringify({ v: 1, ciphertext: 'aW52YWxpZA==' }))
    const undecryptable = open(provider)
    expect(undecryptable.initialize()).toBe(false)
    expect(undecryptable.getTerminal(ORIGIN, 'chat-a')).toBeNull()
  })
})
