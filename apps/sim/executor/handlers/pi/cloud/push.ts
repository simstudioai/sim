/**
 * The token-bearing push shared by every Pi mode that writes to GitHub.
 *
 * The agent has root in its sandbox, so nothing there can be trusted with a credential once it has
 * run: repository config can redirect the push, binaries can be replaced, and a process it left
 * behind can read another command's environment. The push therefore happens in a second sandbox the
 * agent never touched, which receives only a git bundle of the agent's commits. The repository is
 * bare there, so those commits are never checked out and nothing in them runs.
 */

import { truncate } from '@sim/utils/string'
import { type PiSandboxRunner, withPiSandbox } from '@/lib/execution/remote-sandbox'
import {
  FINALIZE_TIMEOUT_MS,
  PUSH_ERROR_MAX,
  raceAbort,
  REPO_DIR,
  scrubGitSecrets,
} from '@/executor/handlers/pi/cloud/shared'
import type { PiRunContext } from '@/executor/handlers/pi/core/backend'

const BUNDLE_PATH = '/workspace/pi-push.bundle'
const PUSH_REPO_DIR = '/workspace/push.git'

/** Runs in the agent's sandbox, so it never receives the token. */
const EXPORT_COMMITS_SCRIPT = `set -e
cd ${REPO_DIR}
git bundle create -q ${BUNDLE_PATH} "$BASE_SHA..HEAD"`

/**
 * Fetches the base by SHA, so the push still works when its branch has since moved, and without
 * file contents, which a push of the bundled commits does not need. `push.negotiate` keeps that
 * true once no remote branch points at the base: without it git re-sends the whole history,
 * downloading every skipped file first. The refspec names the commit the host was told about
 * rather than whatever the bundle calls `HEAD`.
 */
const PUSH_COMMITS_SCRIPT = `set -e
git init -q --bare ${PUSH_REPO_DIR}
cd ${PUSH_REPO_DIR}
git remote add origin "https://x-access-token:$GITHUB_TOKEN@github.com/$REPO_OWNER/$REPO_NAME.git"
git fetch -q --no-tags --filter=blob:none origin "$BASE_SHA"
git fetch -q --no-tags ${BUNDLE_PATH} HEAD
if [ "$(git rev-parse FETCH_HEAD)" != "$NEW_SHA" ]; then
  echo "The exported commit is not the one Sim checked" >&2
  exit 1
fi
if [ -n "$REQUIRE_SINGLE_COMMIT" ] && [ "$(git rev-list --parents -n 1 "$NEW_SHA")" != "$NEW_SHA $BASE_SHA" ]; then
  echo "Expected exactly one new commit" >&2
  exit 1
fi
if [ -n "$PROTECTED_PATH" ] && ! git diff --quiet --no-renames "$BASE_SHA" "$NEW_SHA" -- "$PROTECTED_PATH"; then
  echo "Changes under $PROTECTED_PATH are not allowed" >&2
  exit 1
fi
git -c push.negotiate=true push -q origin "$NEW_SHA:refs/heads/$BRANCH"`

interface PushAgentCommitsParams {
  owner: string
  repo: string
  githubToken: string
  branch: string
  /** Commit the agent started from; it must already exist on GitHub. */
  baseSha: string
  newSha: string
  /** Refuses the push unless `newSha` is exactly one commit on top of `baseSha`. */
  requireSingleCommit?: boolean
  /** Refuses the push when the commits change anything at or under this path. */
  protectedPath?: string
}

/** The push sandbox refused the commits or GitHub did. The message carries no credential. */
export class PiPushError extends Error {
  constructor(output: string, githubToken: string) {
    const reason = scrubGitSecrets(output.trim() || 'unknown error', githubToken)
    super(`git push failed: ${truncate(reason, PUSH_ERROR_MAX)}`)
    this.name = 'PiPushError'
  }
}

/**
 * Pushes the agent's commits from a sandbox the agent never controlled.
 *
 * The export and the push share one {@link FINALIZE_TIMEOUT_MS}, the single phase callers reserve
 * for them. `lifetimeMs` is the run's own remaining budget: `signal` may be a derived one that
 * carries no deadline, so the caller resolves it.
 */
export async function pushAgentCommits(
  agentRunner: PiSandboxRunner,
  params: PushAgentCommitsParams,
  {
    signal,
    sandboxCost,
    lifetimeMs,
  }: Pick<PiRunContext, 'signal' | 'sandboxCost'> & { lifetimeMs: number }
): Promise<void> {
  const startedAt = Date.now()
  const exported = await raceAbort(
    agentRunner.run(EXPORT_COMMITS_SCRIPT, {
      envs: { BASE_SHA: params.baseSha, GIT_NO_REPLACE_OBJECTS: '1' },
      timeoutMs: FINALIZE_TIMEOUT_MS,
    }),
    signal
  )
  if (exported.exitCode !== 0) {
    const reason = (exported.stderr || exported.stdout).trim() || 'unknown error'
    throw new Error(`Could not export the commits to push: ${truncate(reason, PUSH_ERROR_MAX)}`)
  }
  const bundle = await agentRunner.readFileBytes(BUNDLE_PATH)
  throwIfAborted(signal)

  const elapsedMs = Date.now() - startedAt
  const budgetMs = Math.max(1, Math.min(lifetimeMs, FINALIZE_TIMEOUT_MS) - elapsedMs)
  await withPiSandbox({ lifetimeMs: budgetMs, cost: sandboxCost }, async (runner) => {
    await runner.writeFile(BUNDLE_PATH, bundle)
    throwIfAborted(signal)
    const push = await raceAbort(
      runner.run(PUSH_COMMITS_SCRIPT, {
        envs: {
          GITHUB_TOKEN: params.githubToken,
          REPO_OWNER: params.owner,
          REPO_NAME: params.repo,
          BRANCH: params.branch,
          BASE_SHA: params.baseSha,
          NEW_SHA: params.newSha,
          REQUIRE_SINGLE_COMMIT: params.requireSingleCommit ? '1' : '',
          PROTECTED_PATH: params.protectedPath ?? '',
        },
        timeoutMs: budgetMs,
      }),
      signal
    )
    if (push.exitCode !== 0) {
      throw new PiPushError(push.stderr || push.stdout, params.githubToken)
    }
  })
}

/** `raceAbort` starts its command before it looks at the signal, so a push checks first. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('Pi run aborted')
}
