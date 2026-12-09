/**
 * Reads the sandbox image list a Sim release runs by default:
 * `apps/sim/lib/execution/remote-sandbox/kubernetes/images.generated.json` at the release tag.
 * Shared by the chart publish steps (`write-chart-sandbox-images.ts`, and
 * `generate-image-manifest.ts --release`) so they agree on which revision a release reads.
 *
 * The tag is fetched when the checkout lacks it (publish jobs check out shallow). On the release
 * commit itself the tag may not exist yet, since publishing does not wait for the job that cuts
 * it, so HEAD is read when its subject names the release (`v1.2.3: ...`, the rule helm.yml
 * resolves the version by). Imports only node builtins, so it runs on a CI job with no install.
 */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const IMAGE_LIST_PATH =
  'apps/sim/lib/execution/remote-sandbox/kubernetes/images.generated.json'

/** A release tag as this repository cuts them: `v1.2.3`. */
export const RELEASE_TAG = /^v\d+\.\d+\.\d+$/

function git(args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 })
  return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/**
 * The git revision to read `version`'s image list from: its tag when present, else HEAD when
 * HEAD is the release commit that will be tagged `version`. Throws otherwise, naming why.
 */
export function releaseRevision(input: {
  version: string
  tagPresent: boolean
  headSubject: string
  fetchError?: string
}): string {
  if (input.tagPresent) return `refs/tags/${input.version}`
  if (input.headSubject.startsWith(`${input.version}:`)) return 'HEAD'
  throw new Error(
    `Release tag ${input.version} is not present and HEAD ("${input.headSubject}") is not its release commit${input.fetchError ? `; fetching the tag failed: ${input.fetchError.trim()}` : ''}`
  )
}

/** The image list's references by kind, refusing anything but a non-empty map of strings. */
export function parseImageList(json: string, label: string): Record<string, string> {
  const parsed: unknown = JSON.parse(json)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${IMAGE_LIST_PATH} at ${label} is not an object of image references`)
  }
  const references: Record<string, string> = {}
  for (const [kind, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') {
      throw new Error(`${IMAGE_LIST_PATH} at ${label} holds a non-string image reference`)
    }
    references[kind] = value
  }
  if (Object.keys(references).length === 0) {
    throw new Error(`${IMAGE_LIST_PATH} at ${label} holds no image reference`)
  }
  return references
}

/** Resolves {@link releaseRevision} against the repository, fetching the tag when absent. */
function resolveReleaseRevision(version: string): string {
  const tagRef = `refs/tags/${version}`
  const hasTag = () => git(['rev-parse', '--verify', '--quiet', `${tagRef}^{commit}`]).ok
  let fetchError: string | undefined
  if (!hasTag()) {
    const fetched = git([
      'fetch',
      '--quiet',
      '--no-tags',
      '--depth',
      '1',
      'origin',
      `+${tagRef}:${tagRef}`,
    ])
    if (!fetched.ok) fetchError = fetched.stderr
  }
  return releaseRevision({
    version,
    tagPresent: hasTag(),
    headSubject: git(['log', '-1', '--format=%s', 'HEAD']).stdout.trim(),
    fetchError,
  })
}

/**
 * The image references `version` runs by default, by kind, or null for a release that predates
 * the list (it starts no Kubernetes sandbox images).
 */
export function readReleaseImageList(version: string): Record<string, string> | null {
  if (!RELEASE_TAG.test(version)) {
    throw new Error(`A release must be a tag like v1.2.3, got "${version}"`)
  }
  const revision = resolveReleaseRevision(version)
  if (!git(['cat-file', '-e', `${revision}:${IMAGE_LIST_PATH}`]).ok) return null
  const shown = git(['show', `${revision}:${IMAGE_LIST_PATH}`])
  if (!shown.ok) {
    throw new Error(`Could not read ${IMAGE_LIST_PATH} at ${version}: ${shown.stderr.trim()}`)
  }
  return parseImageList(shown.stdout, version)
}
