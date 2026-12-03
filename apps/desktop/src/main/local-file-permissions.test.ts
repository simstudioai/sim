import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))
vi.mock('@/main/dialogs', () => ({
  showShellDialog: vi.fn(async () => ({ response: 1 })),
}))

import { app } from 'electron'
import { captureAccountDataGeneration } from '@/main/account-data-generation'
import { showShellDialog } from '@/main/dialogs'
import { LocalFilePermissions } from '@/main/local-file-permissions'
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

let root: string
beforeEach(async () => {
  vi.mocked(app.getAppPath).mockReturnValue(fileURLToPath(new URL('../..', import.meta.url)))
  root = await realpath(await mkdtemp(join(tmpdir(), 'sim-folder-consent-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('shows the folder path as typed, with only control and format characters escaped', async () => {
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
})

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
