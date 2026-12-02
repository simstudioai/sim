import { appendFileSync, chownSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import path from 'node:path'
import { createLogger } from '@sim/logger'
import { SANDBOX_AGENT_USER } from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'

const logger = createLogger('SandboxAgentAccounts')

/** Who a child runs as. `uid`/`gid` are present only when the agent switches identity. */
export interface ProcessIdentity {
  name: string
  home: string
  uid?: number
  gid?: number
}

/** Maps a request's `user` to the identity its process runs as. */
export interface Accounts {
  /** True when the agent is root and so can run `user` processes as the sandbox user. */
  readonly privileged: boolean
  identityFor(user: 'root' | 'user'): ProcessIdentity
}

interface SandboxUserEntry {
  uid: number
  gid: number
  home: string
}

/** The image gives the sandbox user root's uid or gid, so user code would run as root. */
export class RootSandboxUserError extends Error {
  constructor() {
    super(`The image's "${SANDBOX_AGENT_USER.name}" account has uid or gid 0; refusing to start`)
    this.name = 'RootSandboxUserError'
  }
}

function findPasswdEntry(passwd: string, name: string): SandboxUserEntry | null {
  for (const line of passwd.split('\n')) {
    const fields = line.split(':')
    if (fields[0] !== name || fields.length < 7) continue
    const uid = Number(fields[2])
    const gid = Number(fields[3])
    if (!Number.isInteger(uid) || !Number.isInteger(gid)) continue
    if (uid === 0 || gid === 0) throw new RootSandboxUserError()
    return { uid, gid, home: fields[5] || SANDBOX_AGENT_USER.home }
  }
  return null
}

/**
 * Creates the sandbox user's home when it is missing and sits directly under `homeRoot`, handing
 * it to the user, and creates `homeRoot` itself (left to root) for an image that has none. An
 * existing home is left as the image (or volume) made it, and a home elsewhere
 * is never created: chowning a path an image chose could give the user a system directory.
 */
export function prepareSandboxHome(entry: SandboxUserEntry, homeRoot = '/home'): void {
  if (existsSync(entry.home)) return
  if (path.dirname(entry.home) !== homeRoot) {
    logger.warn('Sandbox user home is missing and outside the home root; not creating it', {
      home: entry.home,
    })
    return
  }
  mkdirSync(homeRoot, { recursive: true })
  try {
    mkdirSync(entry.home)
  } catch (error) {
    // Created by someone else in the meantime: not ours to hand over.
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return
    throw error
  }
  chownSync(entry.home, entry.uid, entry.gid)
}

function hasEntry(contents: string, name: string): boolean {
  return contents.split('\n').some((line) => line.split(':')[0] === name)
}

function appendLine(file: string, line: string): void {
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`)
}

/**
 * Makes sure the account database under `rootDir` names the sandbox user, adding it (uid/gid
 * 1000, home `/home/user`, as in E2B's images) when absent. Idempotent: an existing `user` entry
 * is used as it is, unless it has uid or gid 0 ({@link RootSandboxUserError}). Writes the files
 * directly rather than running `useradd`, which arbitrary images need not ship.
 */
export function ensureSandboxUserEntry(rootDir: string): SandboxUserEntry {
  const etc = path.join(rootDir, 'etc')
  const passwdFile = path.join(etc, 'passwd')
  const existing = existsSync(passwdFile)
    ? findPasswdEntry(readFileSync(passwdFile, 'utf8'), SANDBOX_AGENT_USER.name)
    : null
  if (existing) return existing

  const { name, uid, gid, home } = SANDBOX_AGENT_USER
  mkdirSync(etc, { recursive: true })
  appendLine(passwdFile, `${name}:x:${uid}:${gid}::${home}:/bin/bash`)
  const groupFile = path.join(etc, 'group')
  if (!existsSync(groupFile) || !hasEntry(readFileSync(groupFile, 'utf8'), name)) {
    appendLine(groupFile, `${name}:x:${gid}:`)
  }
  const shadowFile = path.join(etc, 'shadow')
  if (existsSync(shadowFile) && !hasEntry(readFileSync(shadowFile, 'utf8'), name)) {
    appendLine(shadowFile, `${name}:!:1::::::`)
  }
  return { uid, gid, home }
}

/**
 * Resolves the identities processes run as.
 *
 * As root (production), `user` is the sandbox user: its account entry is created if missing (an
 * image entry with uid or gid 0 stops the agent), its home is created only under `/home`, and
 * the agent drops its own supplementary groups so a child switched to uid 1000 cannot keep
 * root's groups. Bun's spawn clears them too when it switches uid; dropping them here keeps that
 * true whatever the runtime does. A read-only `/etc` is tolerated: the switch is by numeric id
 * and `HOME` is set explicitly, so the entry is a convenience for tools like `whoami`.
 *
 * Unprivileged, the agent cannot switch identity, so both `root` and `user` run as the agent
 * itself with its own home. That is never more privilege than requested: it is how the agent runs
 * on a developer machine or in CI.
 */
export function resolveAccounts(): Accounts {
  if (process.getuid?.() !== 0) {
    const self: ProcessIdentity = {
      name: userInfo().username,
      home: process.env.HOME || homedir(),
    }
    logger.warn('Sandbox agent is unprivileged; every process runs as the agent user')
    return { privileged: false, identityFor: () => self }
  }

  let entry: SandboxUserEntry = {
    uid: SANDBOX_AGENT_USER.uid,
    gid: SANDBOX_AGENT_USER.gid,
    home: SANDBOX_AGENT_USER.home,
  }
  try {
    entry = ensureSandboxUserEntry('/')
  } catch (error) {
    if (error instanceof RootSandboxUserError) throw error
    logger.warn('Could not record the sandbox user in /etc', { error: getErrorMessage(error) })
  }
  prepareSandboxHome(entry)
  if (!process.setgroups) throw new Error('Cannot drop the agent supplementary groups')
  process.setgroups([])

  const root: ProcessIdentity = { name: 'root', home: '/root' }
  const user: ProcessIdentity = {
    name: SANDBOX_AGENT_USER.name,
    home: entry.home,
    uid: entry.uid,
    gid: entry.gid,
  }
  return { privileged: true, identityFor: (requested) => (requested === 'root' ? root : user) }
}
