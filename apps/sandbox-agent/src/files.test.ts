import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  directoryEntrySchema,
  SANDBOX_AGENT_FILE_SIZE_HEADER,
  SANDBOX_AGENT_MAX_LIST_ENTRIES,
  SANDBOX_AGENT_ROUTES,
  sandboxAgentProcessSignalPath,
} from '@sim/sandbox-agent-protocol'
import { readEvents, startTestAgent, type TestAgent } from '@sim/sandbox-agent-protocol/testing'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const AGENT_ENTRY = path.resolve(__dirname, 'main.ts')

let agent: TestAgent

beforeAll(async () => {
  agent = await startTestAgent(AGENT_ENTRY)
})

afterAll(async () => {
  await agent.stop()
})

const fileRoute = (route: string, query: Record<string, string>) =>
  `${route}?${new URLSearchParams(query).toString()}`

describe('path validation', () => {
  it.each([
    ['a NUL byte', '/tmp/a\0b'],
    ['a relative NUL byte', 'a\0b'],
    ['an absolute parent segment', '/tmp/../etc/passwd'],
  ])('refuses %s', async (_, target) => {
    const response = await agent.request(fileRoute(SANDBOX_AGENT_ROUTES.fileStat, { path: target }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_path' } })
  })

  it("resolves a relative path against the sandbox user's home, as envd does", async () => {
    const name = `relative-${generateId()}`
    const written = await agent.request(
      fileRoute(SANDBOX_AGENT_ROUTES.files, { path: `sub/../${name}` }),
      { method: 'PUT', body: 'home-relative' }
    )
    expect(written.status).toBe(204)
    expect(readFileSync(path.join(agent.root, name), 'utf8')).toBe('home-relative')
    const read = await agent.request(fileRoute(SANDBOX_AGENT_ROUTES.files, { path: name }))
    expect(await read.text()).toBe('home-relative')
  })
})

describe('file reads', () => {
  it('refuses a file larger than maxBytes before sending any byte', async () => {
    const target = path.join(agent.root, `big-${generateId()}`)
    writeFileSync(target, 'x'.repeat(100))
    const response = await agent.request(
      fileRoute(SANDBOX_AGENT_ROUTES.files, { path: target, maxBytes: '10' })
    )
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({
      error: { code: 'too_large', observedBytes: 100 },
    })
  })

  it('never sends more than the size at open while the file keeps growing', async () => {
    const target = path.join(agent.root, `growing-${generateId()}`)
    const maxBytes = 64 * 1024 * 1024
    writeFileSync(target, Buffer.alloc(32 * 1024 * 1024, 'a'))
    const writerKey = generateId()
    const writer = await agent.startProcess({
      processKey: writerKey,
      shell: `while true; do head -c 1048576 /dev/zero >> ${target}; done`,
      user: 'root',
      timeoutMs: 20_000,
    })
    try {
      const response = await agent.request(
        fileRoute(SANDBOX_AGENT_ROUTES.files, { path: target, maxBytes: String(maxBytes) })
      )
      expect(response.status).toBe(200)
      const declared = Number(response.headers.get(SANDBOX_AGENT_FILE_SIZE_HEADER))
      const body = Buffer.from(await response.arrayBuffer())
      expect(body.byteLength).toBe(declared)
      expect(body.byteLength).toBeLessThanOrEqual(maxBytes)
      expect(statSync(target).size).toBeGreaterThan(body.byteLength)
    } finally {
      await agent.request(sandboxAgentProcessSignalPath(writerKey), {
        method: 'POST',
        body: JSON.stringify({ signal: 'SIGKILL' }),
      })
      await readEvents(writer)
    }
  })

  it('refuses to read a directory as a file', async () => {
    const response = await agent.request(
      fileRoute(SANDBOX_AGENT_ROUTES.files, { path: agent.root })
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'not_a_file' } })
  })
})

describe('file writes', () => {
  it('creates parents and replaces the file whole, leaving no staging file behind', async () => {
    const directory = path.join(agent.root, `nested-${generateId()}`, 'a', 'b')
    const target = path.join(directory, 'file.txt')
    for (const content of ['first version', 'second']) {
      const response = await agent.request(
        fileRoute(SANDBOX_AGENT_ROUTES.files, { path: target }),
        {
          method: 'PUT',
          body: content,
        }
      )
      expect(response.status).toBe(204)
    }
    expect(readFileSync(target, 'utf8')).toBe('second')
    expect(statSync(target).mode & 0o777).toBe(0o644)
    expect(readdirSync(directory)).toEqual(['file.txt'])
  })

  it('writes a file whose name is as long as the filesystem allows', async () => {
    const target = path.join(agent.root, 'n'.repeat(250))
    const response = await agent.request(fileRoute(SANDBOX_AGENT_ROUTES.files, { path: target }), {
      method: 'PUT',
      body: 'long name',
    })
    expect(response.status).toBe(204)
    expect(readFileSync(target, 'utf8')).toBe('long name')
  })

  it('deletes a file and reports a missing one as not found', async () => {
    const target = path.join(agent.root, `doomed-${generateId()}`)
    writeFileSync(target, 'x')
    const route = fileRoute(SANDBOX_AGENT_ROUTES.files, { path: target })
    expect((await agent.request(route, { method: 'DELETE' })).status).toBe(204)
    const again = await agent.request(route, { method: 'DELETE' })
    expect(again.status).toBe(404)
  })
})

describe('directory listing', () => {
  it('counts skipped names against the entry cap', async () => {
    const listed = path.join(agent.root, `dangling-${generateId()}`)
    mkdirSync(listed)
    for (let index = 0; index <= SANDBOX_AGENT_MAX_LIST_ENTRIES; index++) {
      symlinkSync(path.join(listed, 'missing'), path.join(listed, `link-${index}`))
    }
    const response = await agent.request(fileRoute(SANDBOX_AGENT_ROUTES.fileList, { path: listed }))
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: { code: 'too_large' } })
  })

  it('follows symlinks, includes directories, and skips dangling links', async () => {
    const listed = path.join(agent.root, `listed-${generateId()}`)
    const outside = path.join(agent.root, `outside-${generateId()}`)
    mkdirSync(path.join(listed, 'sub'), { recursive: true })
    mkdirSync(outside)
    writeFileSync(path.join(listed, 'sub', 'deep.txt'), 'deep')
    writeFileSync(path.join(outside, 'target.txt'), 'linked bytes')
    symlinkSync(path.join(outside, 'target.txt'), path.join(listed, 'file-link'))
    symlinkSync(outside, path.join(listed, 'dir-link'))
    symlinkSync(path.join(outside, 'missing'), path.join(listed, 'dangling'))

    const response = await agent.request(
      fileRoute(SANDBOX_AGENT_ROUTES.fileList, { path: listed, depth: '2' })
    )
    const { entries } = (await response.json()) as { entries: unknown[] }
    const parsed = entries.map((entry) => directoryEntrySchema.parse(entry))
    const byPath = new Map(parsed.map((entry) => [path.relative(listed, entry.path), entry]))
    expect([...byPath.keys()].sort()).toEqual(
      ['dir-link', 'dir-link/target.txt', 'file-link', 'sub', 'sub/deep.txt'].sort()
    )
    expect(byPath.get('file-link')).toMatchObject({ kind: 'file', size: 'linked bytes'.length })
    expect(byPath.get('dir-link')).toMatchObject({ kind: 'directory' })
  })

  it('stops at the requested depth while still reporting the directory at the limit', async () => {
    const listed = path.join(agent.root, `shallow-${generateId()}`)
    mkdirSync(path.join(listed, 'a', 'b'), { recursive: true })
    writeFileSync(path.join(listed, 'a', 'b', 'leaf.txt'), 'x')
    const response = await agent.request(
      fileRoute(SANDBOX_AGENT_ROUTES.fileList, { path: listed, depth: '1' })
    )
    const { entries } = (await response.json()) as { entries: Array<{ path: string }> }
    expect(entries.map((entry) => path.relative(listed, entry.path))).toEqual(['a'])
  })
})

describe('file identity', () => {
  const uid = process.getuid?.()
  const isRoot = uid === 0

  it.skipIf(!isRoot)(
    `refuses a user write steered through a symlinked parent into a root-owned directory${isRoot ? '' : ` [skipped: needs root to run the file worker as uid 1000; this run is uid ${uid}]`}`,
    async () => {
      const protectedDir = path.join(agent.root, `protected-${generateId()}`)
      mkdirSync(protectedDir, { mode: 0o755 })
      writeFileSync(path.join(protectedDir, 'passwd'), 'original')
      const link = path.join(agent.root, `inputs-${generateId()}`)
      symlinkSync(protectedDir, link)

      const response = await agent.request(
        fileRoute(SANDBOX_AGENT_ROUTES.files, { path: path.join(link, 'passwd') }),
        { method: 'PUT', body: 'replaced' }
      )
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: { code: 'permission_denied' } })
      expect(readFileSync(path.join(protectedDir, 'passwd'), 'utf8')).toBe('original')
      expect(statSync(path.join(protectedDir, 'passwd')).uid).toBe(0)
    }
  )
})
