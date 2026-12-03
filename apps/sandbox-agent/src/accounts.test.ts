import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ensureSandboxUserEntry,
  planUserDirectories,
  prepareSandboxHome,
  prepareUserDirectories,
  RootSandboxUserError,
} from '@/accounts'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'sim-sandbox-accounts-'))
  mkdirSync(path.join(root, 'etc'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('ensureSandboxUserEntry', () => {
  it('adds the sandbox user once, however many times the agent starts', () => {
    writeFileSync(path.join(root, 'etc/passwd'), 'root:x:0:0:root:/root:/bin/bash')
    writeFileSync(path.join(root, 'etc/group'), 'root:x:0:\n')
    writeFileSync(path.join(root, 'etc/shadow'), 'root:*:1::::::\n')

    expect(ensureSandboxUserEntry(root)).toEqual({ uid: 1000, gid: 1000, home: '/home/user' })
    ensureSandboxUserEntry(root)

    const passwd = readFileSync(path.join(root, 'etc/passwd'), 'utf8')
    expect(passwd).toBe('root:x:0:0:root:/root:/bin/bash\nuser:x:1000:1000::/home/user:/bin/bash\n')
    expect(readFileSync(path.join(root, 'etc/group'), 'utf8')).toBe('root:x:0:\nuser:x:1000:\n')
    expect(readFileSync(path.join(root, 'etc/shadow'), 'utf8').split('\n')).toContain(
      'user:!:1::::::'
    )
  })

  it('keeps an existing sandbox user as the image defines it', () => {
    const passwd = 'user:x:1001:1002::/srv/user:/bin/sh\n'
    writeFileSync(path.join(root, 'etc/passwd'), passwd)
    expect(ensureSandboxUserEntry(root)).toEqual({ uid: 1001, gid: 1002, home: '/srv/user' })
    expect(readFileSync(path.join(root, 'etc/passwd'), 'utf8')).toBe(passwd)
  })

  it.each([
    ['uid', 'user:x:0:1000::/home/user:/bin/sh\n'],
    ['gid', 'user:x:1000:0::/home/user:/bin/sh\n'],
  ])('refuses an image sandbox user with root %s', (_, passwd) => {
    writeFileSync(path.join(root, 'etc/passwd'), passwd)
    expect(() => ensureSandboxUserEntry(root)).toThrow(RootSandboxUserError)
  })
})

describe('prepareSandboxHome', () => {
  const uid = process.getuid?.() ?? 0
  const gid = process.getgid?.() ?? 0

  it('creates and hands over a missing home directly under the home root', () => {
    const home = path.join(root, 'user')
    prepareSandboxHome({ uid, gid, home }, root)
    expect(statSync(home).isDirectory()).toBe(true)
  })

  it('creates a missing home root for an image that has none', () => {
    const homeRoot = path.join(root, 'home')
    const home = path.join(homeRoot, 'user')
    prepareSandboxHome({ uid, gid, home }, homeRoot)
    expect(statSync(home).isDirectory()).toBe(true)
  })

  it('leaves an existing home with its owner', () => {
    const home = path.join(root, 'existing')
    mkdirSync(home)
    const owner = statSync(home).uid
    expect(() => prepareSandboxHome({ uid: 4242, gid: 4242, home }, root)).not.toThrow()
    expect(statSync(home).uid).toBe(owner)
  })

  it('never creates a home outside the home root', () => {
    const home = path.join(root, 'etc', 'elsewhere')
    prepareSandboxHome({ uid, gid, home }, root)
    expect(existsSync(home)).toBe(false)
  })
})

describe('planUserDirectories', () => {
  const existing = (...paths: string[]) => {
    const present = new Set(paths)
    return (directory: string) => present.has(directory)
  }

  it('creates missing ancestors before their descendants, each once', () => {
    expect(planUserDirectories(['/tmp/sim/inputs', '/tmp/sim/outputs'], existing('/tmp'))).toEqual([
      '/tmp/sim',
      '/tmp/sim/inputs',
      '/tmp/sim/outputs',
    ])
  })

  it('plans nothing for directories that already exist, so their owners are never changed', () => {
    expect(
      planUserDirectories(['/tmp/sim/inputs'], existing('/tmp', '/tmp/sim', '/tmp/sim/inputs'))
    ).toEqual([])
  })

  it('stops at the first existing ancestor instead of claiming it', () => {
    expect(planUserDirectories(['/srv/a/b'], existing('/srv'))).toEqual(['/srv/a', '/srv/a/b'])
  })

  it('never plans the filesystem root', () => {
    expect(planUserDirectories(['/', '/x'], existing())).toEqual(['/x'])
  })
})

describe('prepareUserDirectories', () => {
  const uid = process.getuid?.()
  const isRoot = uid === 0
  const sandboxUser = { uid: 1000, gid: 1000, home: '/home/user' }

  it.skipIf(!isRoot)(
    `hands only the directories it creates to the sandbox user${isRoot ? '' : ` [skipped: needs root to chown to uid 1000; this run is uid ${uid}]`}`,
    () => {
      const existing = path.join(root, 'existing')
      mkdirSync(existing, { mode: 0o755 })
      const inputs = path.join(root, 'sim', 'inputs')
      const outputs = path.join(root, 'sim', 'outputs')

      prepareUserDirectories(sandboxUser, [inputs, outputs, existing])

      for (const created of [path.join(root, 'sim'), inputs, outputs]) {
        expect(statSync(created)).toMatchObject({ uid: 1000, gid: 1000 })
      }
      expect(statSync(existing)).toMatchObject({ uid: 0, gid: 0 })
      expect(statSync(root).uid).toBe(0)
    }
  )
})
