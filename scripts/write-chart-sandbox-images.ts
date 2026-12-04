#!/usr/bin/env bun
/**
 * Writes `helm/sim/files/sandbox-images.json` for a chart about to be published: the
 * Function sandbox image the chart's appVersion runs by default, read from
 * `apps/sim/lib/execution/remote-sandbox/kubernetes/images.generated.json` at the
 * release tag. The pre-pull DaemonSet then holds exactly that image without the
 * operator pinning `sandbox.kubernetes.images.function`, which would also pin the app.
 *
 * The file is gitignored and written only here, next to `sync-chart-appversion.ts` in
 * the publish jobs. Committing it would tie every sandbox image change to a chart
 * version bump, and from a checkout it would not match appVersion anyway; a chart
 * rendered from a checkout has no file, and pre-pull then needs an explicit tag.
 *
 * `--verify` then renders the chart with pre-pull on and fails unless the DaemonSet
 * holds the written image, so a template regression cannot publish a chart whose
 * default pre-pull silently pulls something else. It needs `helm` on PATH.
 *
 * Only node builtins are imported so this runs on a CI job with no dependencies
 * installed, matching `sync-chart-appversion.ts`; for the same reason it reports
 * with `console` rather than `@sim/logger`.
 *
 * The release tag is fetched when the checkout lacks it (publish jobs check out shallow). On
 * the release commit itself the tag may not exist yet, since publishing does not wait for the
 * job that cuts it, so HEAD is read when its subject names the release (`v1.2.3: ...`, the rule
 * helm.yml resolves the version by). A release that predates the list (v0.9.72 and earlier)
 * gets a notice and no file, so its chart behaves like a checkout: pre-pull needs an explicit
 * function image.
 *
 * @example
 * ```
 * bun run scripts/write-chart-sandbox-images.ts --version v0.9.73 --verify
 * ```
 */
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CHART_DIR = resolve(ROOT, 'helm/sim')
const OUTPUT_PATH = resolve(CHART_DIR, 'files/sandbox-images.json')
const IMAGE_LIST_PATH = 'apps/sim/lib/execution/remote-sandbox/kubernetes/images.generated.json'

/** A release tag as this repository cuts them: `v1.2.3`. */
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/

/** The content-addressed reference `generate-sandbox-dockerfiles.ts` writes for the Function image. */
const FUNCTION_IMAGE = /^ghcr\.io\/simstudioai\/sandbox-function:[0-9a-f]{16}$/

function parseArgs(argv: string[]): { version: string; verify: boolean } {
  const versionIndex = argv.indexOf('--version')
  const version = versionIndex === -1 ? '' : (argv[versionIndex + 1] ?? '')
  if (!RELEASE_TAG.test(version)) {
    throw new Error(
      `--version must be a release tag like v1.2.3, got ${version ? `"${version}"` : '<missing>'}`
    )
  }
  return { version, verify: argv.includes('--verify') }
}

function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 })
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} failed: ${result.stderr || result.error}`)
  }
  return result.stdout
}

function git(args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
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

function releaseFunctionImage(version: string, revision: string): string {
  const list: unknown = JSON.parse(run('git', ['show', `${revision}:${IMAGE_LIST_PATH}`]))
  const image =
    typeof list === 'object' && list !== null && 'function' in list ? list.function : undefined
  if (typeof image !== 'string' || !FUNCTION_IMAGE.test(image)) {
    throw new Error(`${IMAGE_LIST_PATH} at ${version} names no Function image: ${String(image)}`)
  }
  return image
}

/** Renders the pre-pull DaemonSet as a published chart would and returns its image. */
function renderedPrePullImage(): string {
  const manifest = run('helm', [
    'template',
    'verify',
    CHART_DIR,
    '--namespace',
    'sim',
    '--show-only',
    'templates/daemonset-sandbox-prepull.yaml',
    '--set',
    [
      'app.env.BETTER_AUTH_SECRET=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      'app.env.ENCRYPTION_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      'app.env.INTERNAL_API_SECRET=x',
      'app.env.CRON_SECRET=x',
      'postgresql.auth.password=xxxxxxxx',
      'sandbox.kubernetes.enabled=true',
      'sandbox.kubernetes.runtimeClass.preset=gvisor',
      'sandbox.kubernetes.prePull.enabled=true',
    ].join(','),
  ])
  const image = /^\s*image:\s*"?([^"\s]+)"?\s*$/m.exec(manifest)?.[1]
  if (!image) throw new Error('The rendered pre-pull DaemonSet has no image')
  return image
}

async function main() {
  const { version, verify } = parseArgs(process.argv.slice(2))
  const revision = resolveReleaseRevision(version)
  if (!git(['cat-file', '-e', `${revision}:${IMAGE_LIST_PATH}`]).ok) {
    console.log(
      `Notice: ${version} has no ${IMAGE_LIST_PATH}, so the chart carries no default sandbox Function image; sandbox.kubernetes.prePull needs images.function.tag or digest with it.`
    )
    return
  }
  const image = releaseFunctionImage(version, revision)
  await mkdir(dirname(OUTPUT_PATH), { recursive: true })
  await writeFile(OUTPUT_PATH, `${JSON.stringify({ function: image }, null, 2)}\n`)
  console.log(`Wrote ${image} to helm/sim/files/sandbox-images.json.`)

  if (!verify) return
  const rendered = renderedPrePullImage()
  if (rendered !== image) {
    console.error(`The chart pre-pulls ${rendered}, not the release's ${image}.`)
    process.exit(1)
  }
  console.log('The chart pre-pulls the release Function image by default.')
}

if (import.meta.main) await main()
