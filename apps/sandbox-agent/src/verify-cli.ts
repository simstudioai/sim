import { createHash } from 'node:crypto'
import { type BigIntStats, constants } from 'node:fs'
import { chmod, lstat, mkdtemp, open, readlink, rename, rm, stat, symlink } from 'node:fs/promises'
import path from 'node:path'
import type { SandboxAgentCliVerification } from '@sim/sandbox-agent-protocol'

/** Outcome of a launch's CLI check: `stale` refuses the command, `failed` could not decide. */
export type CliVerdict = 'verified' | 'stale' | 'failed'

/** Artifacts remembered before the memo starts over; a session names a handful. */
const MAX_REMEMBERED_ARTIFACTS = 256

/**
 * A file changed this recently is never remembered. Timestamps are coarse (a kernel tick, or a
 * whole second on some filesystems), so a same-size rewrite landing in the tick just read could
 * otherwise keep its identity; git refuses to trust "racily clean" files for the same reason.
 */
const RACY_WINDOW_NS = 2_000_000_000n

/**
 * The digest last computed for each artifact path, keyed to the identity of the file it was read
 * from. Any write, truncation, chmod, or replacement changes the inode's ctime (which no
 * unprivileged process can set) or the inode itself, so an unchanged identity means unchanged
 * bytes and the hash is not repeated for every command. It lives in the long-lived file worker.
 */
const knownDigests = new Map<string, { identity: string; digest: string }>()

function identityOf(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

/**
 * True when `artifact` is a regular, non-symlink file with the expected digest. A path that
 * cannot be opened is a mismatch; a failure while reading it throws.
 */
async function artifactMatches(artifact: string, expected: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(artifact, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return false
  }
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) return false
    const identity = identityOf(info)
    const known = knownDigests.get(artifact)
    if (known?.identity === identity) return known.digest === expected
    const hash = createHash('sha256')
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
    const digest = hash.digest('hex')
    if (BigInt(Date.now()) * 1_000_000n - info.ctimeNs > RACY_WINDOW_NS) {
      if (knownDigests.size >= MAX_REMEMBERED_ARTIFACTS) knownDigests.clear()
      knownDigests.set(artifact, { identity, digest })
    }
    return digest === expected
  } finally {
    await handle.close()
  }
}

/**
 * Checks `verifyCli` in the file worker, so as the sandbox user: running it unprivileged is what
 * keeps a user-planted symlink from steering a root `chmod` or launcher write elsewhere. Mirrors
 * the app's `SESSION_CLI_CHECK_SCRIPT`: every artifact must be a regular, non-symlink file with
 * the expected digest; then the CLI is made executable and its `sim` launcher symlink repaired.
 *
 * This is a staleness check, not a security control: it answers whether the CLI a session
 * installed still matches this release, so a deploy never runs a command against an old CLI. The
 * artifacts live in a directory the sandbox user owns, so code in the session can change them at
 * any moment after the check passes.
 */
export async function verifyCli(verification: SandboxAgentCliVerification): Promise<CliVerdict> {
  try {
    for (const [artifact, expected] of Object.entries(verification.artifacts)) {
      if (!(await artifactMatches(artifact, expected))) return 'stale'
    }
    if (((await stat(verification.path)).mode & 0o7777) !== 0o755) {
      await chmod(verification.path, 0o755)
    }
    const directory = path.dirname(verification.path)
    const target = path.basename(verification.path)
    const launcher = path.join(directory, 'sim')
    const current = await lstat(launcher).catch(() => null)
    if (!current?.isSymbolicLink() || (await readlink(launcher)) !== target) {
      const staging = await mkdtemp(path.join(directory, '.sim-link-'))
      try {
        await symlink(target, path.join(staging, 'sim'))
        await rename(path.join(staging, 'sim'), launcher)
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    }
    return 'verified'
  } catch {
    return 'failed'
  }
}
