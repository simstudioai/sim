import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))
vi.mock('@/main/dialogs', () => ({
  showShellDialog: vi.fn(async () => ({ response: 1 })),
}))

import { app } from 'electron'
import { captureAccountDataGeneration } from '@/main/account-data-generation'
import { showShellDialog } from '@/main/dialogs'
import { LocalFilePermissions, nativePath } from '@/main/local-file-permissions'
import { LocalFilesystemService } from '@/main/local-filesystem'
import type {
  LocalFilesystemGrantStore,
  PersistedLocalFilesystemGrant,
} from '@/main/local-filesystem-grant-store'

function permissionContext() {
  return {
    parent: async () => null,
    origin: 'https://sim.test',
    generation: captureAccountDataGeneration(),
    signal: new AbortController().signal,
    isCurrent: () => true,
    revalidate: async () => true,
  }
}

const HOME = 'C:\\Users\\me'
const windowsPath = (value: string) => nativePath(value, 'win32', () => HOME)

describe('native paths on Windows', () => {
  it.each([
    ['a UNC share, which would authenticate to the host', '\\\\attacker\\share\\file.txt'],
    ['a UNC share with forward slashes', '//attacker/share/file.txt'],
    ['a \\\\?\\ verbatim path', '\\\\?\\C:\\Users\\me\\file.txt'],
    ['a \\\\.\\ device path', '\\\\.\\pipe\\secret'],
    ['a rooted path without a drive', '\\Users\\me\\file.txt'],
    ['a POSIX-style rooted path', '/Users/me/file.txt'],
    ['a drive-relative path', 'C:Users\\me'],
    ['a UNC path after the home prefix', '~\\\\attacker\\share'],
    ['a reserved device name', 'C:\\Users\\me\\CON'],
    ['a reserved device name with an extension', 'C:\\Users\\me\\nul.txt'],
    ['a numbered reserved device', 'C:\\Users\\me\\com1'],
    ['an alternate data stream', 'C:\\Users\\me\\file.txt:hidden'],
    ['a segment with a trailing dot', 'C:\\Users\\me\\file.'],
    ['a segment with a trailing space', 'C:\\Users\\me\\folder \\file.txt'],
    ['a wildcard', 'C:\\Users\\me\\*.txt'],
    ['a NUL byte', 'C:\\Users\\me\\a\0b'],
  ])('refuses %s', (_label, value) => {
    expect(() => windowsPath(value)).toThrow()
  })

  it('resolves a drive-absolute path', () => {
    expect(windowsPath('C:\\Users\\me\\notes\\..\\todo.txt')).toBe('C:\\Users\\me\\todo.txt')
    expect(windowsPath('d:/Projects/sim')).toBe('d:\\Projects\\sim')
  })

  it('resolves ~ paths under the home directory', () => {
    expect(windowsPath('~')).toBe(HOME)
    expect(windowsPath('~\\Documents\\a.txt')).toBe('C:\\Users\\me\\Documents\\a.txt')
    expect(windowsPath('~/Documents/a.txt')).toBe('C:\\Users\\me\\Documents\\a.txt')
  })

  it('cannot be walked off the drive with ..', () => {
    expect(windowsPath('C:\\..\\..\\Windows')).toBe('C:\\Windows')
  })
})

let root: string
beforeEach(async () => {
  vi.mocked(app.getAppPath).mockReturnValue(fileURLToPath(new URL('../..', import.meta.url)))
  root = await realpath(await mkdtemp(join(tmpdir(), 'sim-folder-consent-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'shows the folder path as typed, with only control and format characters escaped',
  async () => {
    const folder = join(
      root,
      `Q"uote ${String.fromCodePoint(0x202e)}txt${String.fromCodePoint(0x200b)}.exe${String.fromCodePoint(0x0a)}`
    )
    await mkdir(folder)
    const permissions = new LocalFilePermissions(new LocalFilesystemService())

    await expect(
      permissions.authorize(
        { toolName: 'read_local_file', args: { path: folder } },
        permissionContext()
      )
    ).rejects.toThrow('did not allow')
    expect(vi.mocked(showShellDialog)).toHaveBeenCalledWith(
      expect.objectContaining({ message: `${root}/Q"uote \\u202etxt\\u200b.exe\\u000a` })
    )
  }
)

it('asks again for a remembered folder now on a different device, then keeps its grant', async () => {
  const reports = join(root, 'Reports')
  await mkdir(join(reports, 'Q3'), { recursive: true })
  await writeFile(join(reports, 'Q3', 'totals.csv'), 'a,b\n')
  let grants: PersistedLocalFilesystemGrant[] = []
  const grantStore: LocalFilesystemGrantStore = {
    load: async () => structuredClone(grants),
    save: async (next) => {
      grants = structuredClone(next)
      return true
    },
    clear: async () => {
      grants = []
    },
  }
  await new LocalFilesystemService({ chooseDirectory: async () => reports, grantStore }).handle({
    operation: 'mount_directory',
  })
  const [original] = grants
  grants = [{ ...original, dev: (BigInt(String(original.dev)) + 1n).toString() }]
  const filesystem = new LocalFilesystemService({ grantStore })
  await filesystem.initialize()
  vi.mocked(showShellDialog).mockResolvedValueOnce({ response: 0, checkboxChecked: false })

  await new LocalFilePermissions(filesystem).authorize(
    { toolName: 'read_local_file', args: { path: join(reports, 'Q3', 'totals.csv') } },
    permissionContext()
  )
  expect(vi.mocked(showShellDialog)).toHaveBeenCalledWith(
    expect.objectContaining({ message: reports })
  )
  expect(grants).toEqual([original])
})
