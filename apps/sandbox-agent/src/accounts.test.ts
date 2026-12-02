import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureSandboxUserEntry } from '@/accounts'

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
})
