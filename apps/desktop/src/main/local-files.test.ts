import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import {
  executeLocalFileRequest as executeApprovedLocalFileRequest,
  type LocalFileAuthorization,
} from '@/main/local-files'
import { openNativeFile } from '@/main/native-directory'

/** Parser and import invariants run with explicit fixture access; consent is covered through Electron. */
function executeLocalFileRequest(request: unknown, authorization: LocalFileAuthorization) {
  return executeApprovedLocalFileRequest(request, authorization, {
    path: String(authorization.args.path),
    resolve: realpath,
    open: async (path, directory = false) =>
      openNativeFile(root, relative(root, path), await stat(root, { bigint: true }), directory),
  })
}

let root: string
beforeEach(async () => {
  vi.mocked(app.getAppPath).mockReturnValue(fileURLToPath(new URL('../..', import.meta.url)))
  root = await realpath(await mkdtemp(join(tmpdir(), 'sim-native-files-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('rejects missing paths and directory cycles with explicit errors before uploading', async () => {
  expect(
    await executeLocalFileRequest(
      { operation: 'read' },
      { toolName: 'read_local_file', args: { path: join(root, 'missing') } }
    )
  ).toMatchObject({ ok: false })
  await symlink(root, join(root, 'cycle'))
  expect(
    await executeLocalFileRequest(
      { operation: 'manifest' },
      { toolName: 'import_local_files', args: { path: root, targetWorkspaceId: 'target' } }
    )
  ).toMatchObject({ ok: false, error: expect.stringContaining('cycle') })
})

it('refuses oversized import files before any workspace mutation or bulk allocation', async () => {
  const path = join(root, 'large.bin')
  await writeFile(path, '')
  await truncate(path, 64 * 1024 * 1024 + 1)
  expect(
    await executeLocalFileRequest(
      { operation: 'manifest' },
      { toolName: 'import_local_files', args: { path, targetWorkspaceId: 'workspace' } }
    )
  ).toMatchObject({ ok: false, error: expect.stringContaining('64 MB') })
})

it.each(['file', 'directory'] as const)(
  'rejects %s symlinks outside the import source during manifest and chunk reads',
  async (kind) => {
    const source = join(root, 'selected')
    const outside = join(root, 'selected-other')
    await mkdir(source)
    await mkdir(outside)
    await writeFile(join(outside, 'private.txt'), 'outside content')
    const target = kind === 'file' ? join(outside, 'private.txt') : outside
    await symlink(target, join(source, 'link'))
    const authorization = {
      toolName: 'import_local_files',
      args: { path: source, targetWorkspaceId: 'target' },
    }
    const sourceManifest = await executeLocalFileRequest({ operation: 'manifest' }, authorization)
    expect(sourceManifest).toMatchObject({ ok: true, data: { skipped: 1 } })
    if (!sourceManifest.ok || sourceManifest.data.kind !== 'manifest')
      throw new Error('Expected manifest')
    expect(sourceManifest.data.entries.map((item) => item.relativePath)).toEqual([''])
    const outsideManifest = await executeLocalFileRequest(
      { operation: 'manifest' },
      { toolName: 'import_local_files', args: { path: target, targetWorkspaceId: 'target' } }
    )
    if (!outsideManifest.ok || outsideManifest.data.kind !== 'manifest')
      throw new Error('Expected manifest')
    const entry = outsideManifest.data.entries.find((item) => item.kind === 'file')!
    expect(
      await executeLocalFileRequest(
        {
          operation: 'chunk',
          relativePath: kind === 'file' ? 'link' : 'link/private.txt',
          revision: entry.revision,
          offset: 0,
        },
        authorization
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('outside this import source') })
  }
)

it('supports internal symlinks and an explicitly selected symlink root, but rejects a retargeted child', async () => {
  const source = join(root, 'selected')
  await mkdir(source)
  await writeFile(join(source, 'notes.txt'), 'inside')
  await symlink(join(source, 'notes.txt'), join(source, 'alias.txt'))
  const selectedAlias = join(root, 'selected-alias')
  await symlink(source, selectedAlias)
  const authorization = {
    toolName: 'import_local_files',
    args: { path: selectedAlias, targetWorkspaceId: 'target' },
  }
  const manifest = await executeLocalFileRequest({ operation: 'manifest' }, authorization)
  if (!manifest.ok || manifest.data.kind !== 'manifest') throw new Error('Expected manifest')
  const entry = manifest.data.entries.find((item) => item.relativePath === 'alias.txt')!
  const request = {
    operation: 'chunk',
    relativePath: 'alias.txt',
    revision: entry.revision,
    offset: 0,
  }
  expect(await executeLocalFileRequest(request, authorization)).toEqual({
    ok: true,
    data: { kind: 'chunk', bytes: new Uint8Array(Buffer.from('inside')), eof: true },
  })
  await writeFile(join(root, 'outside.txt'), 'outside')
  await rm(join(source, 'alias.txt'))
  await symlink(join(root, 'outside.txt'), join(source, 'alias.txt'))
  expect(await executeLocalFileRequest(request, authorization)).toMatchObject({
    ok: false,
    error: expect.stringContaining('outside this import source'),
  })
})

it('preserves a UTF-8 BOM and rejects split offsets and limits that cannot fit a character', async () => {
  const path = join(root, 'unicode.txt')
  await writeFile(path, '\uFEFF😀end')
  expect(
    await executeLocalFileRequest(
      { operation: 'read' },
      {
        toolName: 'read_local_file',
        args: { path, limit: 4 },
      }
    )
  ).toMatchObject({ ok: true, data: { text: '\uFEFF', nextOffset: 3, truncated: true } })
  expect(
    await executeLocalFileRequest(
      { operation: 'read' },
      {
        toolName: 'read_local_file',
        args: { path, offset: 4 },
      }
    )
  ).toMatchObject({ ok: false, error: expect.stringContaining('UTF-8') })
  expect(
    await executeLocalFileRequest(
      { operation: 'read' },
      {
        toolName: 'read_local_file',
        args: { path, offset: 3, limit: 1 },
      }
    )
  ).toMatchObject({ ok: false, error: expect.stringContaining('limit') })
})

it('decodes non-UTF-8 text as Windows-1252 and says so, keeping byte offsets exact', async () => {
  const path = join(root, 'export.csv')
  await writeFile(path, Buffer.from([...Buffer.from('name,caf'), 0xe9, ...Buffer.from(',x\n')]))
  const read = await executeLocalFileRequest(
    { operation: 'read' },
    { toolName: 'read_local_file', args: { path, offset: 5 } }
  )
  expect(read).toMatchObject({
    ok: true,
    data: {
      representation: 'text',
      text: 'café,x\n',
      nextOffset: 12,
      truncated: false,
      note: expect.stringContaining('Windows-1252'),
    },
  })
})

it('reads UTF-16 text marked by a byte-order mark instead of calling it binary', async () => {
  const path = join(root, 'unicode-text.txt')
  await writeFile(path, Buffer.from('\uFEFFname,café\n', 'utf16le'))
  expect(
    await executeLocalFileRequest(
      { operation: 'read' },
      { toolName: 'read_local_file', args: { path, offset: 2, limit: 8 } }
    )
  ).toMatchObject({
    ok: true,
    data: { representation: 'text', text: 'name', nextOffset: 10, truncated: true },
  })
  expect(
    await executeLocalFileRequest(
      { operation: 'read' },
      { toolName: 'read_local_file', args: { path, offset: 3 } }
    )
  ).toMatchObject({ ok: false, error: expect.stringContaining('UTF-16') })
})

it('imports a folder without OS metadata, .git, node_modules, Finder aliases, or outside links', async () => {
  const source = join(root, 'project')
  const outside = join(root, 'outside')
  await mkdir(join(source, '.git'), { recursive: true })
  await mkdir(join(source, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(outside)
  await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main')
  await writeFile(join(source, 'node_modules', 'pkg', 'index.js'), '')
  await writeFile(join(source, 'notes.txt'), 'keep')
  for (const name of ['.DS_Store', '._notes.txt', 'Thumbs.db', 'desktop.ini'])
    await writeFile(join(source, name), 'metadata')
  await writeFile(join(source, 'Report alias'), Buffer.from('book\0\0\0\0mark\0\0\0\0', 'latin1'))
  await writeFile(join(outside, 'private.txt'), 'outside')
  await symlink(join(outside, 'private.txt'), join(source, 'private-link.txt'))

  const result = await executeLocalFileRequest(
    { operation: 'manifest' },
    { toolName: 'import_local_files', args: { path: source, targetWorkspaceId: 'target' } }
  )
  if (!result.ok || result.data.kind !== 'manifest') throw new Error('Expected manifest')
  expect(result.data.entries.map((entry) => entry.relativePath)).toEqual(['', 'notes.txt'])
  expect(result.data.skipped).toBe(8)
})

it('does not count skipped entries toward the 1,000-entry import limit', async () => {
  const source = join(root, 'full')
  // The folder, `a`, and 998 files fill the limit exactly; `node_modules` sorts after `a`.
  await mkdir(join(source, 'a'), { recursive: true })
  await mkdir(join(source, 'node_modules'))
  for (let index = 0; index < 998; index++) await writeFile(join(source, 'a', `${index}.txt`), '')

  const result = await executeLocalFileRequest(
    { operation: 'manifest' },
    { toolName: 'import_local_files', args: { path: source, targetWorkspaceId: 'target' } }
  )
  if (!result.ok || result.data.kind !== 'manifest') throw new Error('Expected manifest')
  expect(result.data.entries).toHaveLength(1000)
  expect(result.data.skipped).toBe(1)
})

it.skipIf(process.getuid?.() === 0)(
  'explains a file-permission refusal without the raw error, path, or a privacy hint',
  async () => {
    const path = join(root, 'locked.txt')
    await writeFile(path, 'secret')
    await chmod(path, 0o000)
    expect(
      await executeLocalFileRequest(
        { operation: 'read' },
        { toolName: 'read_local_file', args: { path } }
      )
    ).toEqual({ ok: false, error: "You don't have permission to open this file or folder." })
  }
)

it('decodes every page of a file with the encoding its opening bytes show', async () => {
  const read = async (path: string, offset: number, limit: number) => {
    const result = await executeLocalFileRequest(
      { operation: 'read' },
      { toolName: 'read_local_file', args: { path, offset, limit } }
    )
    if (!result.ok || result.data.kind !== 'read') throw new Error('Expected a read')
    return result.data
  }
  const utf8 = join(root, 'notes.txt')
  await writeFile(
    utf8,
    Buffer.concat([Buffer.from('café '), Buffer.from([0xff]), Buffer.from(' é')])
  )
  expect(await read(utf8, 0, 64)).toMatchObject({ text: 'café \uFFFD é', nextOffset: 10 })
  expect(await read(utf8, 6, 64)).not.toHaveProperty('note')
  expect(await read(utf8, 6, 64)).toMatchObject({ text: '\uFFFD é', nextOffset: 10 })

  const legacy = join(root, 'export.csv')
  await writeFile(legacy, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0xc3, 0xa9]))
  expect(await read(legacy, 0, 4)).toMatchObject({ text: 'café', nextOffset: 4 })
  expect(await read(legacy, 4, 64)).toMatchObject({
    text: ' Ã©',
    nextOffset: 7,
    note: expect.stringContaining('Windows-1252'),
  })
})

it('keeps UTF-8 with a literal replacement character, at any file size, and reads malformed bytes', async () => {
  const read = async (path: string, offset = 0) => {
    const result = await executeLocalFileRequest(
      { operation: 'read' },
      { toolName: 'read_local_file', args: { path, offset } }
    )
    if (!result.ok || result.data.kind !== 'read') throw new Error('Expected a read')
    return result.data
  }
  const replaced = join(root, 'log.txt')
  await writeFile(replaced, 'error: \uFFFD\n')
  expect(await read(replaced)).toMatchObject({ text: 'error: \uFFFD\n' })
  expect(await read(replaced)).not.toHaveProperty('note')

  const sampleSized = join(root, 'sample-sized.csv')
  await writeFile(
    sampleSized,
    Buffer.concat([Buffer.alloc(64 * 1024 - 1, 'a'), Buffer.from([0xe9])])
  )
  expect(await read(sampleSized, 64 * 1024 - 3)).toMatchObject({
    text: 'aaé',
    note: expect.stringContaining('Windows-1252'),
  })

  const malformed = join(root, 'malformed.txt')
  await writeFile(malformed, Buffer.from([0xc3, 0xa9, 0xc3, 0xa9, 0xe2, 0x80, 0x41]))
  expect(await read(malformed, 5)).toMatchObject({ text: '\uFFFDA', nextOffset: 7 })
})
