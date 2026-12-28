import {
  chmod,
  type FileHandle,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    realpath: vi.fn(actual.realpath),
    readFile: vi.fn(actual.readFile),
    stat: vi.fn(actual.stat),
  }
})

/** Two look-alike drives: same name, layout, device number, and inodes, different serial. */
const DRIVE_A = '5C7BA5AA-1DC5-32AC-B374-9F6F8C7BBF04'
const DRIVE_B = '07D688A4-AF9B-3A27-AD3C-A6C6D46FE0E3'
vi.mock('@/main/native-directory', () => ({ readVolumeId: vi.fn(async () => DRIVE_A) }))

import type { LocalFilesystemMount, LocalFilesystemResponse } from '@sim/desktop-bridge'
import { accessDeniedMessage, LocalFilesystemService } from '@/main/local-filesystem'
import type {
  LocalFilesystemGrantStore,
  PersistedLocalFilesystemGrant,
} from '@/main/local-filesystem-grant-store'
import { readVolumeId } from '@/main/native-directory'

class MemoryGrantStore implements LocalFilesystemGrantStore {
  grants: PersistedLocalFilesystemGrant[] = []

  async load(): Promise<PersistedLocalFilesystemGrant[]> {
    return structuredClone(this.grants)
  }

  async save(grants: PersistedLocalFilesystemGrant[]): Promise<boolean> {
    this.grants = structuredClone(grants)
    return true
  }

  async clear(): Promise<void> {
    this.grants = []
  }
}

function dataOf(response: LocalFilesystemResponse) {
  expect(response.ok).toBe(true)
  if (!response.ok) throw new Error(response.error)
  return response.data
}

async function mount(service: LocalFilesystemService): Promise<LocalFilesystemMount> {
  const data = dataOf(await service.handle({ operation: 'mount_directory' }))
  if (!('mount' in data) || !data.mount) throw new Error('Expected a mounted directory')
  return data.mount
}

describe('LocalFilesystemService', () => {
  let root: string
  let service: LocalFilesystemService

  beforeEach(async () => {
    vi.mocked(readVolumeId).mockResolvedValue(DRIVE_A)
    root = await mkdtemp(join(tmpdir(), 'sim-localfs-'))
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'README.md'), 'hello world\nsecond line\n')
    await writeFile(join(root, 'src', 'index.ts'), 'export const answer = 42\n')
    service = new LocalFilesystemService({
      chooseDirectory: async () => root,
    })
  })

  it('returns opaque mount metadata without exposing the host path', async () => {
    const granted = await mount(service)
    expect(granted.uri).toMatch(/^localfs:\/\/[^/]+\/$/)
    expect(granted).not.toHaveProperty('path')

    const listData = dataOf(await service.handle({ operation: 'list_mounts' }))
    expect(listData).toEqual({ mounts: [granted] })
  })

  it('refuses glob patterns that would be ruinously expensive to evaluate', async () => {
    const granted = await mount(service)
    // Micromatch backtracking is exponential in wildcard count. Measured
    // against a single 46-character path, the 10-wildcard pattern below took
    // 2.7s and a 12-wildcard one 43s — per scanned entry, in one synchronous
    // call that no abort check can interrupt, on the main process.
    const pathological = ['**/*a*a*a*a*a*b', '**/*a*a*a*a*a*a*a*b', '*'.repeat(40)]

    for (const pattern of pathological) {
      const response = await service.handle({ operation: 'glob', uri: granted.uri, pattern })
      expect(response.ok).toBe(false)
    }
  })

  it('rejects grep regexes with catastrophic-backtracking risk', async () => {
    const granted = await mount(service)
    await expect(
      service.handle({
        operation: 'grep',
        uri: granted.uri,
        pattern: '(a+)+$',
      })
    ).resolves.toMatchObject({
      ok: false,
      code: 'INVALID_REQUEST',
      error: expect.stringContaining('catastrophic backtracking'),
    })
  })

  it('trims long runs of slashes in grep and glob paths in linear time', async () => {
    const granted = await mount(service)
    /** The fastest of three runs, so a busy machine's pauses don't count as growth. */
    const fastestMs = async (length: number) => {
      const slashes = `${'/'.repeat(length)}x`
      const runs: number[] = []
      for (let run = 0; run < 3; run++) {
        const startedAt = performance.now()
        expect(
          service.isAuthorizedClientToolRequest(
            { operation: 'grep', uri: granted.uri, pattern: 'TODO', requestId: 'grep-tool' },
            { toolName: 'grep', args: { path: slashes, pattern: 'TODO' } }
          )
        ).toBe(false)
        await service.handle({
          operation: 'glob',
          uri: granted.uri,
          pattern: '**/*.ts',
          pathPrefix: slashes,
        })
        runs.push(performance.now() - startedAt)
      }
      return Math.min(...runs)
    }

    // Ten times the slashes cost about 10 times as much when linear and about 100 when quadratic.
    const growth = (await fastestMs(50_000)) / (await fastestMs(5_000))
    expect(growth).toBeLessThan(30)
  })

  it('binds privileged client reads and searches to server-persisted tool args', async () => {
    const granted = await mount(service)
    const vfsRoot = `user-local/${encodeURIComponent(granted.name)}--${granted.id}`

    expect(
      service.isAuthorizedClientToolRequest(
        {
          operation: 'read',
          uri: `${granted.uri}README.md`,
          startLine: 3,
          lineCount: 25,
          requestId: 'read-tool',
        },
        {
          toolName: 'read',
          args: { path: `${vfsRoot}/README.md`, offset: 2, limit: 25 },
        }
      )
    ).toBe(true)
    expect(
      service.isAuthorizedClientToolRequest(
        {
          operation: 'read',
          uri: `${granted.uri}src/index.ts`,
          startLine: 3,
          lineCount: 25,
          requestId: 'read-tool',
        },
        {
          toolName: 'read',
          args: { path: `${vfsRoot}/README.md`, offset: 2, limit: 25 },
        }
      )
    ).toBe(false)

    expect(
      service.isAuthorizedClientToolRequest(
        {
          operation: 'glob',
          uri: granted.uri,
          pattern: `${vfsRoot}/**/*.ts`,
          pathPrefix: vfsRoot,
          requestId: 'glob-tool',
        },
        { toolName: 'glob', args: { pattern: `${vfsRoot}/**/*.ts` } }
      )
    ).toBe(true)

    const grepAuthorization = {
      toolName: 'grep',
      args: {
        path: 'user-local',
        pattern: 'TODO',
        ignoreCase: true,
        output_mode: 'files_with_matches',
        maxResults: 20,
      },
    }
    expect(
      service.isAuthorizedClientToolRequest(
        {
          operation: 'grep',
          uri: granted.uri,
          pattern: 'TODO',
          caseSensitive: false,
          outputMode: 'files_with_matches',
          lineNumbers: true,
          context: 0,
          maxResults: 20,
          requestId: 'grep-tool',
        },
        grepAuthorization
      )
    ).toBe(true)
    expect(
      service.isAuthorizedClientToolRequest(
        {
          operation: 'grep',
          uri: granted.uri,
          pattern: 'PASSWORD',
          caseSensitive: false,
          outputMode: 'files_with_matches',
          lineNumbers: true,
          context: 0,
          maxResults: 20,
          requestId: 'grep-tool',
        },
        grepAuthorization
      )
    ).toBe(false)

    const authorizedGrepRequest = {
      operation: 'grep',
      uri: granted.uri,
      pattern: 'TODO',
      caseSensitive: false,
      outputMode: 'files_with_matches',
      lineNumbers: true,
      context: 0,
      maxResults: 20,
      requestId: 'grep-tool',
    }

    // A tool call whose args carry no pattern once made the comparison
    // `undefined !== undefined`, so the guard passed and grep fell back to
    // searching the renderer's own `query`.
    expect(
      service.isAuthorizedClientToolRequest(
        { ...authorizedGrepRequest, pattern: undefined, query: 'PASSWORD' },
        { toolName: 'grep', args: { ...grepAuthorization.args, pattern: undefined } }
      )
    ).toBe(false)

    // `query` and `include` are read by grep() but never sent by the authorized
    // path, so smuggling either widens or silently narrows the search.
    expect(
      service.isAuthorizedClientToolRequest(
        { ...authorizedGrepRequest, query: 'PASSWORD' },
        grepAuthorization
      )
    ).toBe(false)
    expect(
      service.isAuthorizedClientToolRequest(
        { ...authorizedGrepRequest, include: '**/nothing-here/**' },
        grepAuthorization
      )
    ).toBe(false)
  })

  it('reads UTF-16 by its byte-order mark, mostly-UTF-8 as UTF-8, and other text as Windows-1252', async () => {
    await writeFile(join(root, 'utf16.csv'), Buffer.from('\uFEFFname,café\n', 'utf16le'))
    await writeFile(join(root, 'legacy.csv'), Buffer.from([...Buffer.from('name,caf'), 0xe9]))
    await writeFile(
      join(root, 'notes.txt'),
      Buffer.concat([Buffer.from('café '), Buffer.from([0xff]), Buffer.from(' é')])
    )
    const granted = await mount(service)

    expect(
      dataOf(await service.handle({ operation: 'read', uri: `${granted.uri}utf16.csv` }))
    ).toMatchObject({ content: 'name,café\n' })
    expect(
      dataOf(await service.handle({ operation: 'read', uri: `${granted.uri}legacy.csv` }))
    ).toMatchObject({ content: 'name,café' })
    expect(
      dataOf(await service.handle({ operation: 'read', uri: `${granted.uri}notes.txt` }))
    ).toMatchObject({ content: 'café \uFFFD é' })
  })

  it('hands back nothing from a folder forgotten while the read ran', async () => {
    const granted = await mount(service)

    const reading = service.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    const searching = service.handle({ operation: 'grep', uri: granted.uri, pattern: 'hello' })
    await service.handle({ operation: 'forget_mount', uri: granted.uri })

    await expect(reading).resolves.toMatchObject({ ok: false, code: 'MOUNT_NOT_FOUND' })
    await expect(searching).resolves.toMatchObject({ ok: false, code: 'MOUNT_NOT_FOUND' })
  })

  it('keeps a read whose folder the user selected again while it ran', async () => {
    const granted = await mount(service)

    const reading = service.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    const again = await mount(service)

    expect(again.uri).toBe(granted.uri)
    await expect(reading).resolves.toMatchObject({ ok: true })
  })

  it('rejects unknown mounts and symlinks that escape the selected directory', async () => {
    const granted = await mount(service)
    const outside = await mkdtemp(join(tmpdir(), 'sim-localfs-outside-'))
    await writeFile(join(outside, 'secret.txt'), 'secret')
    await symlink(join(outside, 'secret.txt'), join(root, 'secret-link.txt'))

    const missingMount = await service.handle({
      operation: 'read',
      uri: 'localfs://not-granted/file.txt',
    })
    expect(missingMount).toMatchObject({ ok: false, code: 'MOUNT_NOT_FOUND' })

    const escaped = await service.handle({
      operation: 'read',
      uri: `${granted.uri}secret-link.txt`,
    })
    expect(escaped).toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
  })

  it('resolves a granted file for upload and refuses escapes, directories, and oversize files', async () => {
    const granted = await mount(service)
    const vfsRoot = `user-local/${encodeURIComponent(granted.name)}--${granted.id}`
    const outside = await mkdtemp(join(tmpdir(), 'sim-localfs-outside-'))
    await writeFile(join(outside, 'secret.txt'), 'secret')
    await symlink(join(outside, 'secret.txt'), join(root, 'secret-link.txt'))

    const file = await service.resolveGrantedFile(`${vfsRoot}/README.md`, 1024)
    try {
      expect(file).toMatchObject({ name: 'README.md', size: 24 })
      await expect(file.handle.readFile('utf8')).resolves.toBe('hello world\nsecond line\n')
    } finally {
      await file.handle.close()
    }
    await expect(
      service.resolveGrantedFile(`${vfsRoot}/secret-link.txt`, 1024)
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
    await expect(service.resolveGrantedFile(`${vfsRoot}/src`, 1024)).rejects.toMatchObject({
      code: 'NOT_A_FILE',
    })
    await expect(service.resolveGrantedFile(`${vfsRoot}/README.md`, 4)).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE',
    })
    await expect(
      service.resolveGrantedFile('user-local/Other--missing/README.md', 1024)
    ).rejects.toMatchObject({ code: 'MOUNT_NOT_FOUND' })
  })

  it.each(['..', '%2e%2e', 'src%2F..%2FREADME.md', 'README.md%00'])(
    'rejects unsafe upload path segment %s',
    async (segment) => {
      const granted = await mount(service)
      const vfsRoot = `user-local/${encodeURIComponent(granted.name)}--${granted.id}`

      await expect(service.resolveGrantedFile(`${vfsRoot}/${segment}`, 1024)).rejects.toMatchObject(
        {
          code: expect.stringMatching(/^(ACCESS_DENIED|INVALID_URI)$/),
        }
      )
    }
  )

  it.each([false, true])(
    'closes a file opened through a swapped ancestor (ancestor restored: %s)',
    async (restoreAncestor) => {
      const granted = await mount(service)
      const vfsRoot = `user-local/${encodeURIComponent(granted.name)}--${granted.id}`
      const outside = await mkdtemp(join(tmpdir(), 'sim-localfs-outside-'))
      await writeFile(join(outside, 'index.ts'), 'outside secret')
      const sourceDirectory = join(root, 'src')
      const originalDirectory = join(root, 'original-src')
      const openFile = vi.mocked(open).getMockImplementation()
      if (!openFile) throw new Error('Expected the original file-open implementation')
      let opened: FileHandle | undefined
      const openSpy = vi
        .mocked(open)
        .mockClear()
        .mockImplementationOnce(async (...args) => {
          await rename(sourceDirectory, originalDirectory)
          await symlink(outside, sourceDirectory)
          opened = await openFile(...args)
          if (restoreAncestor) {
            await rm(sourceDirectory)
            await rename(originalDirectory, sourceDirectory)
          }
          return opened
        })

      try {
        await expect(
          service.resolveGrantedFile(`${vfsRoot}/src/index.ts`, 1024)
        ).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
        expect(openSpy).toHaveBeenCalledTimes(1)
        expect(opened?.fd).toBe(-1)
      } finally {
        openSpy.mockReset().mockImplementation(openFile)
        await opened?.close()
        await rm(outside, { recursive: true, force: true })
      }
    }
  )

  it.each(['resolution', 'read'] as const)(
    'returns no VFS contents when access is revoked during %s',
    async (stage) => {
      const granted = await mount(service)
      const revoke = () => service.handle({ operation: 'forget_mount', uri: granted.uri })
      if (stage === 'resolution') {
        const original = vi.mocked(realpath).getMockImplementation()
        if (!original) throw new Error('Missing real filesystem implementation')
        vi.mocked(realpath).mockImplementationOnce(async (...args) => {
          const result = await original(...args)
          await revoke()
          return result
        })
      } else {
        const original = vi.mocked(readFile).getMockImplementation()
        if (!original) throw new Error('Missing real filesystem implementation')
        vi.mocked(readFile).mockImplementationOnce(async (...args) => {
          const result = await original(...args)
          await revoke()
          return result
        })
      }
      expect(
        await service.handle({ operation: 'read', uri: `${granted.uri}README.md` })
      ).toMatchObject({ ok: false, code: 'MOUNT_NOT_FOUND' })
    }
  )

  it.each([
    ['an alternate data stream', 'README.md%3Ahidden'],
    ['a reserved device name', 'CON'],
    ['a reserved device name with an extension', 'src/nul.txt'],
    ['a trailing dot Windows would strip', 'README.md.'],
    ['a trailing space Windows would strip', 'README.md%20'],
    ['a wildcard', 'src/%2A.ts'],
    ['a pipe', 'a%7Cb'],
    ['a quote', 'a%22b'],
    ['an angle bracket', 'a%3Cb'],
  ])('refuses %s in a URI on Windows', async (_label, path) => {
    const windowsService = new LocalFilesystemService({
      chooseDirectory: async () => root,
      platform: 'win32',
    })
    const granted = await mount(windowsService)

    expect(
      await windowsService.handle({ operation: 'read', uri: `${granted.uri}${path}` })
    ).toMatchObject({ ok: false, code: 'INVALID_URI' })
  })

  it('rejects lexical traversal before URL normalization can reinterpret it', async () => {
    const granted = await mount(service)
    const traversal = await service.handle({
      operation: 'read',
      uri: `${granted.uri}../README.md`,
    })

    expect(traversal).toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
  })

  it('does not commit a directory chosen after account teardown starts', async () => {
    const grantStore = new MemoryGrantStore()
    let resolveSelection: ((selection: string) => void) | undefined
    const selection = new Promise<string>((resolve) => {
      resolveSelection = resolve
    })
    const pendingService = new LocalFilesystemService({
      chooseDirectory: () => selection,
      grantStore,
    })

    const pendingMount = pendingService.handle({ operation: 'mount_directory' })
    await pendingService.forgetAll()
    resolveSelection?.(root)

    await expect(pendingMount).resolves.toMatchObject({ ok: false, code: 'CANCELLED' })
    expect(grantStore.grants).toEqual([])
    expect(dataOf(await pendingService.handle({ operation: 'list_mounts' }))).toEqual({
      mounts: [],
    })
  })

  it('restores an encrypted grant with the same opaque URI after restart', async () => {
    const grantStore = new MemoryGrantStore()
    const firstStopAccessing = vi.fn()
    const firstService = new LocalFilesystemService({
      chooseDirectory: async () => ({ path: root, bookmark: 'bookmark' }),
      grantStore,
      startAccessingBookmark: () => firstStopAccessing,
    })

    const granted = await mount(firstService)
    const canonicalRoot = await realpath(root)
    expect(granted).toMatchObject({ remembered: true })
    expect(grantStore.grants).toMatchObject([
      { id: granted.id, rootPath: canonicalRoot, bookmark: 'bookmark' },
    ])

    firstService.close()
    expect(firstStopAccessing).toHaveBeenCalledOnce()

    const restoredStopAccessing = vi.fn()
    const restoredService = new LocalFilesystemService({
      grantStore,
      startAccessingBookmark: () => restoredStopAccessing,
    })
    await restoredService.initialize()

    const listData = dataOf(await restoredService.handle({ operation: 'list_mounts' }))
    expect(listData).toEqual({ mounts: [granted] })
    const statData = dataOf(
      await restoredService.handle({
        operation: 'stat',
        uri: `${granted.uri}README.md`,
      })
    )
    expect(statData).toMatchObject({ name: 'README.md', kind: 'file' })

    const forgotten = dataOf(
      await restoredService.handle({ operation: 'forget_mount', uri: granted.uri })
    )
    expect(forgotten).toEqual({ forgotten: true })
    expect(restoredStopAccessing).toHaveBeenCalledOnce()
    expect(grantStore.grants).toEqual([])

    const nextLaunch = new LocalFilesystemService({ grantStore })
    await nextLaunch.initialize()
    expect(dataOf(await nextLaunch.handle({ operation: 'list_mounts' }))).toEqual({ mounts: [] })
  })

  it('keeps a grant whose folder is missing at launch and restores it once the folder is back', async () => {
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    const canonicalRoot = await realpath(root)
    const unplugged = `${canonicalRoot}-unplugged`
    await rename(canonicalRoot, unplugged)

    const offline = new LocalFilesystemService({ grantStore })
    await offline.initialize()
    expect(dataOf(await offline.handle({ operation: 'list_mounts' }))).toMatchObject({
      mounts: [],
      unavailableMounts: [{ id: granted.id }],
    })
    await expect(
      offline.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    ).resolves.toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(grantStore.grants).toMatchObject([{ id: granted.id, rootPath: canonicalRoot }])

    await rename(unplugged, canonicalRoot)
    expect(dataOf(await offline.handle({ operation: 'list_mounts' }))).toEqual({
      mounts: [granted],
    })
    await expect(
      offline.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    ).resolves.toMatchObject({ ok: true })
  })

  it('deactivates a grant whose folder reappears on a different device mid-session, keeping it remembered', async () => {
    const grantStore = new MemoryGrantStore()
    const remembering = new LocalFilesystemService({
      chooseDirectory: async () => root,
      grantStore,
    })
    const granted = await mount(remembering)
    const canonicalRoot = await realpath(root)
    const realLstat = vi.mocked(lstat).getMockImplementation()
    const realStat = vi.mocked(stat).getMockImplementation()
    if (!realLstat || !realStat) throw new Error('Missing real filesystem')
    const remounted =
      (read: typeof realStat) => async (path: string, options?: { bigint?: boolean }) => {
        const metadata = await read(path, options as never)
        if (path === canonicalRoot && typeof metadata.dev === 'bigint') metadata.dev += 1n
        return metadata
      }
    vi.mocked(lstat).mockImplementation(remounted(realLstat) as never)
    vi.mocked(stat).mockImplementation(remounted(realStat) as never)

    try {
      await expect(
        remembering.handle({ operation: 'read', uri: `${granted.uri}README.md` })
      ).resolves.toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
      expect(dataOf(await remembering.handle({ operation: 'list_mounts' }))).toMatchObject({
        mounts: [],
        unavailableMounts: [{ id: granted.id }],
      })
      expect(grantStore.grants).toMatchObject([{ id: granted.id, rootPath: canonicalRoot }])
    } finally {
      vi.mocked(lstat).mockImplementation(realLstat)
      vi.mocked(stat).mockImplementation(realStat)
    }
  })

  it('answers reads from available folders while a remembered share stops responding', async () => {
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    const share = `${await realpath(root)}-share`
    grantStore.grants.push({
      id: 'stalled-share',
      name: 'Share',
      rootPath: share,
      dev: '1',
      ino: '2',
    })
    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()
    const realRealpath = vi.mocked(realpath).getMockImplementation()
    if (!realRealpath) throw new Error('Missing real filesystem')
    vi.mocked(realpath).mockImplementation(((path: string, options?: never) =>
      path === share ? new Promise(() => {}) : realRealpath(path, options)) as never)

    try {
      await expect(
        restarted.handle({ operation: 'read', uri: `${granted.uri}README.md` })
      ).resolves.toMatchObject({ ok: true })
      expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toMatchObject({
        mounts: [granted],
        unavailableMounts: [{ id: 'stalled-share' }],
      })
    } finally {
      vi.mocked(realpath).mockImplementation(realRealpath)
    }
  })

  it('lists a remembered folder it cannot open as unavailable, and forgets it on request', async () => {
    const grantStore = new MemoryGrantStore()
    grantStore.grants = [
      { id: 'unplugged', name: 'Drive', rootPath: '/Volumes/Missing/Drive', dev: '1', ino: '2' },
    ]
    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()

    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toEqual({
      mounts: [],
      unavailableMounts: [
        { id: 'unplugged', name: 'Drive', uri: 'localfs://unplugged/', remembered: true },
      ],
    })
    expect(
      dataOf(await restarted.handle({ operation: 'forget_mount', uri: 'localfs://unplugged/' }))
    ).toEqual({ forgotten: true })
    expect(grantStore.grants).toEqual([])
    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toEqual({ mounts: [] })
  })

  it('keeps a remembered unavailable folder when asked to forget a URL of another scheme', async () => {
    const grantStore = new MemoryGrantStore()
    const grant = {
      id: 'unplugged',
      name: 'Drive',
      rootPath: '/Volumes/Missing/Drive',
      dev: '1',
      ino: '2',
    }
    grantStore.grants = [grant]
    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()

    await expect(
      restarted.handle({ operation: 'forget_mount', uri: 'https://unplugged/' })
    ).resolves.toMatchObject({ ok: false, code: 'INVALID_URI' })
    expect(grantStore.grants).toEqual([grant])
  })

  it('checks remembered folders past one hung share, but never more than two shares at once', async () => {
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    const shares = ['first', 'second', 'third'].map((name) => `${root}-${name}-share`)
    const stalled = shares.map((rootPath, index) => ({
      id: `stalled-share-${index}`,
      name: 'Share',
      rootPath,
      dev: '1',
      ino: '2',
    }))
    grantStore.grants = [stalled[0], ...grantStore.grants, stalled[1], stalled[2]]
    const realRealpath = vi.mocked(realpath).getMockImplementation()
    const realLstat = vi.mocked(lstat).getMockImplementation()
    if (!realRealpath || !realLstat) throw new Error('Missing real filesystem')
    let checking = 0
    const hang = () => {
      checking++
      return new Promise(() => {})
    }
    vi.mocked(realpath).mockImplementation(((path: string, options?: never) =>
      shares.includes(path) ? hang() : realRealpath(path, options)) as never)
    // Windows walks each component with lstat before realpath, so a share hangs there first.
    vi.mocked(lstat).mockImplementation(((path: string, options?: never) =>
      shares.includes(path) ? hang() : realLstat(path, options)) as never)

    try {
      const restarted = new LocalFilesystemService({ grantStore })
      await restarted.initialize()
      expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toMatchObject({
        mounts: [granted],
        unavailableMounts: stalled.map(({ id }) => ({ id })),
      })
      await restarted.handle({ operation: 'list_mounts' })
      await restarted.handle({ operation: 'list_mounts' })
      expect(checking).toBe(2)
    } finally {
      vi.mocked(realpath).mockImplementation(realRealpath)
      vi.mocked(lstat).mockImplementation(realLstat)
    }
  })

  it('keeps the security-scoped bookmark of a grant the user selects again', async () => {
    const grantStore = new MemoryGrantStore()
    await mount(new LocalFilesystemService({ chooseDirectory: async () => root, grantStore }))
    const [stored] = grantStore.grants
    grantStore.grants = [
      { ...stored, dev: (BigInt(String(stored.dev)) + 1n).toString(), bookmark: 'bookmark' },
    ]
    const restarted = new LocalFilesystemService({
      chooseDirectory: async () => root,
      grantStore,
      startAccessingBookmark: () => () => {},
    })
    await restarted.initialize()
    await mount(restarted)
    expect(grantStore.grants).toEqual([{ ...stored, bookmark: 'bookmark' }])
  })

  // chmod cannot revoke read access on Windows, and root reads through it anyway.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports file permissions separately from a macOS privacy refusal',
    async () => {
      await writeFile(join(root, 'locked.txt'), 'secret')
      await chmod(join(root, 'locked.txt'), 0o000)
      const granted = await mount(service)
      await expect(
        service.handle({ operation: 'read', uri: `${granted.uri}locked.txt` })
      ).resolves.toMatchObject({
        ok: false,
        code: 'ACCESS_DENIED',
        error: expect.stringContaining("don't have permission"),
      })

      vi.mocked(readFile).mockRejectedValueOnce(
        Object.assign(new Error('Operation not permitted'), { code: 'EPERM' })
      )
      await expect(
        service.handle({ operation: 'read', uri: `${granted.uri}README.md` })
      ).resolves.toMatchObject({
        ok: false,
        code: 'ACCESS_DENIED',
        error: accessDeniedMessage({ code: 'EPERM' }),
      })
    }
  )

  it('starts without waiting on a remembered share that stops responding', async () => {
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    const share = `${await realpath(root)}-share`
    grantStore.grants.push({
      id: 'stalled-share',
      name: 'Share',
      rootPath: share,
      dev: '1',
      ino: '2',
    })
    const realRealpath = vi.mocked(realpath).getMockImplementation()
    if (!realRealpath) throw new Error('Missing real filesystem')
    vi.mocked(realpath).mockImplementation(((path: string, options?: never) =>
      path === share ? new Promise(() => {}) : realRealpath(path, options)) as never)

    try {
      const restarted = new LocalFilesystemService({ grantStore })
      await restarted.initialize()
      await expect(
        restarted.handle({ operation: 'read', uri: `${granted.uri}README.md` })
      ).resolves.toMatchObject({ ok: true })
    } finally {
      vi.mocked(realpath).mockImplementation(realRealpath)
    }
  })

  it('forgets a remembered grant whose folder was replaced on the same volume', async () => {
    const grantStore = new MemoryGrantStore()
    await mount(new LocalFilesystemService({ chooseDirectory: async () => root, grantStore }))
    // Created before the original is removed, so the filesystem cannot hand it the same inode.
    await mkdir(`${root}-replacement`)
    await rm(root, { recursive: true })
    await rename(`${root}-replacement`, root)

    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()
    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toEqual({
      mounts: [],
    })
    expect(grantStore.grants).toEqual([])
  })

  it.each([
    [
      'whose device changed',
      (stored: PersistedLocalFilesystemGrant) => ({
        ...stored,
        dev: (BigInt(String(stored.dev)) + 1n).toString(),
      }),
    ],
    [
      'saved without a device and inode',
      ({ dev, ino, volume, ...legacy }: PersistedLocalFilesystemGrant) => legacy,
    ],
  ])('keeps a grant %s inactive until the user selects the folder again', async (_, change) => {
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    const [stored] = grantStore.grants
    grantStore.grants = [change(stored)]

    const restarted = new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    await restarted.initialize()
    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toMatchObject({
      mounts: [],
      unavailableMounts: [{ id: granted.id }],
    })
    await expect(
      restarted.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    ).resolves.toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
    expect(grantStore.grants).toMatchObject([{ id: granted.id }])

    expect(await mount(restarted)).toEqual(granted)
    expect(grantStore.grants).toEqual([stored])
  })

  it('keeps a volume-root grant on a new device inactive, since every root shares its inode', async () => {
    const rootStat = await stat('/', { bigint: true })
    const grantStore = new MemoryGrantStore()
    grantStore.grants = [
      {
        id: 'volume-root',
        name: 'Volume',
        rootPath: '/',
        dev: (rootStat.dev + 1n).toString(),
        ino: rootStat.ino.toString(),
      },
    ]

    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()
    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toMatchObject({
      mounts: [],
      unavailableMounts: [{ id: 'volume-root' }],
    })
    expect(grantStore.grants).toMatchObject([{ id: 'volume-root' }])
  })

  it('keeps a remembered grant inactive on a look-alike drive and restores it when the original returns', async () => {
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    vi.mocked(readVolumeId).mockResolvedValue(DRIVE_B)

    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()
    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toMatchObject({
      mounts: [],
      unavailableMounts: [{ id: granted.id }],
    })
    await expect(
      restarted.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    ).resolves.toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
    expect(grantStore.grants).toMatchObject([{ id: granted.id, volume: DRIVE_A }])

    vi.mocked(readVolumeId).mockResolvedValue(DRIVE_A)
    await expect(
      restarted.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    ).resolves.toMatchObject({ ok: true })
  })

  it('deactivates an active grant when a look-alike drive replaces its volume mid-session', async () => {
    const grantStore = new MemoryGrantStore()
    const remembering = new LocalFilesystemService({
      chooseDirectory: async () => root,
      grantStore,
    })
    const granted = await mount(remembering)
    vi.mocked(readVolumeId).mockResolvedValue(DRIVE_B)

    await expect(
      remembering.handle({ operation: 'read', uri: `${granted.uri}README.md` })
    ).resolves.toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
    expect(dataOf(await remembering.handle({ operation: 'list_mounts' }))).toMatchObject({
      mounts: [],
      unavailableMounts: [{ id: granted.id }],
    })
    expect(grantStore.grants).toMatchObject([{ id: granted.id, volume: DRIVE_A }])
  })

  it('restores grants on a volume without a UUID by device and inode, including older grants', async () => {
    vi.mocked(readVolumeId).mockResolvedValue(null)
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    const [{ volume, ...legacy }] = grantStore.grants
    expect(volume).toBeNull()
    grantStore.grants = [legacy]

    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()
    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toEqual({
      mounts: [granted],
    })
  })

  it('restores a grant saved before volumes were recorded by device and inode, then records its volume', async () => {
    const grantStore = new MemoryGrantStore()
    const granted = await mount(
      new LocalFilesystemService({ chooseDirectory: async () => root, grantStore })
    )
    const [stored] = grantStore.grants
    const { volume, ...legacy } = stored
    grantStore.grants = [legacy]

    const restarted = new LocalFilesystemService({ grantStore })
    await restarted.initialize()
    expect(dataOf(await restarted.handle({ operation: 'list_mounts' }))).toEqual({
      mounts: [granted],
    })
    expect(grantStore.grants).toEqual([stored])

    vi.mocked(readVolumeId).mockResolvedValue(DRIVE_B)
    const lookAlike = new LocalFilesystemService({ grantStore })
    await lookAlike.initialize()
    expect(dataOf(await lookAlike.handle({ operation: 'list_mounts' }))).toMatchObject({
      mounts: [],
      unavailableMounts: [{ id: granted.id }],
    })
  })
})
