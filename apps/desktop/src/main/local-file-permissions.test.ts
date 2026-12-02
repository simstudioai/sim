import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))
vi.mock('@/main/dialogs', () => ({
  showShellDialog: vi.fn(async () => ({ response: 1 })),
}))

import { captureAccountDataGeneration } from '@/main/account-data-generation'
import { showShellDialog } from '@/main/dialogs'
import { LocalFilePermissions } from '@/main/local-file-permissions'
import { LocalFilesystemService } from '@/main/local-filesystem'

let root: string
beforeEach(async () => {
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
      {
        parent: async () => null,
        origin: 'https://sim.test',
        generation: captureAccountDataGeneration(),
        signal: new AbortController().signal,
        isCurrent: () => true,
        revalidate: async () => true,
      }
    )
  ).rejects.toThrow('did not allow')
  expect(vi.mocked(showShellDialog)).toHaveBeenCalledWith(
    expect.objectContaining({ message: `${root}/Q"uote \\u202etxt\\u200b.exe\\u000a` })
  )
})
