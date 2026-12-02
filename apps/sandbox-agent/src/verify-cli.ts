import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdtemp, open, readlink, rename, rm, stat, symlink } from 'node:fs/promises'
import path from 'node:path'
import {
  type SandboxAgentCliVerification,
  sandboxAgentCliVerificationSchema,
} from '@sim/sandbox-agent-protocol'
import type { ProcessIdentity } from '@/accounts'
import { AGENT_MODE_ENV, AGENT_MODES, selfCommand } from '@/self'

/** Exit status for a mismatched, missing, or non-regular artifact (the same as the app's check). */
const STALE_EXIT_CODE = 10
const VERIFY_TIMEOUT_MS = 30_000

async function artifactMatches(artifact: string, expected: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(artifact, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return false
  }
  try {
    if (!(await handle.stat()).isFile()) return false
    const digest = createHash('sha256')
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk)
    return digest.digest('hex') === expected
  } finally {
    await handle.close()
  }
}

/**
 * The verifier itself, run in a child as the sandbox user. Mirrors the app's
 * `SESSION_CLI_CHECK_SCRIPT`: every artifact must be a regular, non-symlink file with the
 * expected digest; then the CLI is made executable and its `sim` launcher symlink repaired.
 * Exits 0 when verified, 10 when stale, and 1 on any other failure.
 */
export async function runCliVerifier(input: string): Promise<number> {
  const verification = sandboxAgentCliVerificationSchema.parse(JSON.parse(input))
  for (const [artifact, expected] of Object.entries(verification.artifacts)) {
    if (!(await artifactMatches(artifact, expected))) return STALE_EXIT_CODE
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
  return 0
}

/**
 * Checks `verifyCli` as the sandbox user, in a child re-executed from `/proc/self/exe`. Running it
 * unprivileged is what keeps a user-planted symlink from steering a root `chmod` or launcher
 * write elsewhere.
 *
 * This is a staleness check, not a security control: it answers whether the CLI a session
 * installed still matches this release, so a deploy never runs a command against an old CLI. The
 * artifacts live in a directory the sandbox user owns, so code in the session can change them at
 * any moment after the check passes.
 */
export function verifyCliAsUser(
  verification: SandboxAgentCliVerification,
  identity: ProcessIdentity,
  baseEnvironment: Record<string, string>
): Promise<'verified' | 'stale' | 'failed'> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      const self = selfCommand()
      child = spawn(self.file, self.args, {
        cwd: '/',
        env: { ...baseEnvironment, HOME: identity.home, [AGENT_MODE_ENV]: AGENT_MODES.verifyCli },
        stdio: ['pipe', 'ignore', 'ignore'],
        ...(identity.uid !== undefined ? { uid: identity.uid, gid: identity.gid } : {}),
      })
    } catch {
      resolve('failed')
      return
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), VERIFY_TIMEOUT_MS)
    child.on('error', () => {
      clearTimeout(timer)
      resolve('failed')
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? 'verified' : code === STALE_EXIT_CODE ? 'stale' : 'failed')
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify(verification))
  })
}
