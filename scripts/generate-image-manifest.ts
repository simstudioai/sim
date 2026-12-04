#!/usr/bin/env bun
/**
 * Generates the container image inventory for the Sim Helm chart.
 *
 * An operator mirroring Sim into a disconnected registry needs the complete set
 * of images an install pulls, and reading `values.yaml` by hand does not give it.
 * An image can be referenced from a template rather than named by an obvious
 * values key, and a hand-built list is then wrong in exactly the case that is
 * hardest to notice: the mirror succeeds, and one pod still pulls from the
 * internet at install time.
 *
 * The inventory is therefore derived from the rendered chart rather than from
 * values, and checked in so a chart change that adds an image has to update it.
 * Tags stay unresolved here: digests belong to a release, not to the chart, and
 * pinning them in a checked-in file would drift on every upstream rebuild. The
 * chart's `sim.image` helper already accepts a per-image `digest`, so an operator
 * pins at install time against the digests their own mirror resolved.
 *
 * Usage:
 *   bun run scripts/generate-image-manifest.ts
 *   bun run scripts/generate-image-manifest.ts --check
 *   bun run scripts/generate-image-manifest.ts --release v0.8.26
 *
 * `--release` is for the publish jobs only (via `sync-chart-appversion.ts`): it
 * also lists the sandbox images the app at that release starts at run time. The
 * committed file leaves them out, since their content-addressed tags change with
 * every sandbox image rebuild and would otherwise force a chart version bump.
 */
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SCRIPT_DIR, '..')
const CHART_DIR = resolve(ROOT, 'helm/sim')
const OUTPUT_PATH = resolve(CHART_DIR, 'images.yaml')
const CHECK_MODE = process.argv.includes('--check')
const RELEASE_FLAG_INDEX = process.argv.indexOf('--release')
const RELEASE = RELEASE_FLAG_INDEX === -1 ? null : (process.argv[RELEASE_FLAG_INDEX + 1] ?? '')

/**
 * Render arguments.
 *
 * `ci/full-values.yaml` is the chart's own "every optional component enabled"
 * profile, but it leaves `ollama.gpu.enabled` off, and the device plugin renders
 * only under that key; the Kubernetes sandbox provider is off there too, and its
 * warm-capacity placeholders (the `pause` image) render only with it on and a
 * nonzero `warmCapacity.sandboxes`. Enabling them here is what makes this an
 * inventory of every image the chart can pull rather than of one popular
 * configuration.
 */
const RENDER_ARGS = [
  'template',
  'sim',
  CHART_DIR,
  '--namespace',
  'sim',
  '--values',
  resolve(CHART_DIR, 'ci/full-values.yaml'),
  '--set',
  'ollama.gpu.enabled=true',
  '--set',
  'sandbox.kubernetes.enabled=true',
  '--set',
  'sandbox.kubernetes.runtimeClass.preset=gvisor',
  '--set',
  'sandbox.kubernetes.warmCapacity.sandboxes=1',
  // The Mothership's sandbox images have no default; a tag makes the chart render them, at the
  // registry it resolves them to, under the Mothership's placeholder tag.
  '--set',
  'sandbox.kubernetes.images.mothership.tag=main-REPLACE',
  '--set',
  'sandbox.kubernetes.images.doc.tag=main-REPLACE',
] as const

/**
 * The sandbox images the app starts at run time, which no rendered pod names.
 * The app's defaults are the references this file pins, read at the release tag.
 */
const SANDBOX_IMAGES_PATH = 'apps/sim/lib/execution/remote-sandbox/kubernetes/images.generated.json'

/** A release tag as this repository cuts them: `v1.2.3`. */
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/

/**
 * Sentinel registry used for the second render.
 *
 * The path an operator must mirror TO is not derivable from the pullable
 * reference: `global.imageRegistry` defaults to `ghcr.io`, so a Sim image reads
 * `ghcr.io/simstudioai/app` but redirects to `<registry>/simstudioai/app` — the
 * `ghcr.io/` is the default registry, not part of the repository. The NVIDIA
 * plugin is the reverse: `nvcr.io/` IS in its repository and survives the
 * rewrite. Rendering a second time with a known registry and stripping it back
 * off yields the real destination for every image without encoding that rule
 * twice.
 */
const MIRROR_SENTINEL = 'mirror.invalid'

const MIRROR_RENDER_ARGS = [
  ...RENDER_ARGS,
  '--set',
  `global.imageRegistry=${MIRROR_SENTINEL}`,
  '--set',
  'global.useRegistryForAllImages=true',
] as const

/** Pod-spec keys whose entries carry an image reference. */
const CONTAINER_KEYS = new Set(['containers', 'initContainers', 'ephemeralContainers'])

/**
 * Container env vars through which the chart hands the app a sandbox image it starts at run
 * time (`SANDBOX_K8S_<KIND>_IMAGE`); not `SANDBOX_K8S_IMAGE_REGISTRY`, which is a registry.
 */
const SANDBOX_IMAGE_ENV = /^SANDBOX_K8S_[A-Z]+_IMAGE$/

/**
 * Collects every image reference in a set of rendered Kubernetes documents.
 *
 * Walks for container arrays by key rather than matching on workload kind, so a
 * chart that grows a Job, DaemonSet, or bare Pod is covered without changing
 * this: every workload nests its containers under the same three keys.
 */
export function collectImages(documents: readonly unknown[]): string[] {
  const images = new Set<string>()

  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry)
      return
    }
    if (node === null || typeof node !== 'object') return

    for (const [key, value] of Object.entries(node)) {
      if (CONTAINER_KEYS.has(key) && Array.isArray(value)) {
        for (const container of value) {
          if (container === null || typeof container !== 'object') continue
          const { image, env } = container as { image?: unknown; env?: unknown }
          if (typeof image === 'string' && image.length > 0) images.add(image)
          if (Array.isArray(env)) {
            for (const variable of env) {
              const { name, value } = (variable ?? {}) as { name?: unknown; value?: unknown }
              if (typeof name === 'string' && SANDBOX_IMAGE_ENV.test(name)) {
                if (typeof value === 'string' && value.length > 0) images.add(value)
              }
            }
          }
        }
      }
      visit(value)
    }
  }

  visit(documents)
  return [...images].sort()
}

/** Renders the checked-in manifest. */
export interface ImageEntry {
  /** The reference to pull from today. */
  source: string
  /** The path the chart pulls once redirected, relative to your registry. */
  mirror: string
}

/**
 * Pairs each pullable reference with the repository path the chart resolves to
 * under a mirror, by stripping the sentinel registry off the second render.
 */
export function pairSources(sources: readonly string[], mirrored: readonly string[]): ImageEntry[] {
  if (sources.length !== mirrored.length) {
    throw new Error(
      `The two renders disagree: ${sources.length} images by default, ${mirrored.length} under a mirror`
    )
  }

  const byTag = new Map<string, string>()
  for (const ref of mirrored) {
    const stripped = ref.startsWith(`${MIRROR_SENTINEL}/`)
      ? ref.slice(MIRROR_SENTINEL.length + 1)
      : ref
    const key = stripped.slice(stripped.lastIndexOf('/') + 1)
    // Two images sharing a name:tag would pair last-write-wins and hand one of
    // them the other's mirror path — the silent kind of wrong this file exists
    // to prevent.
    if (byTag.has(key)) {
      throw new Error(
        `Two images share the name and tag ${key}; the mirror pairing would be ambiguous`
      )
    }
    byTag.set(key, stripped)
  }

  return sources.map((source) => {
    const key = source.slice(source.lastIndexOf('/') + 1)
    const mirror = byTag.get(key)
    if (!mirror) {
      throw new Error(`No mirrored path rendered for ${source}; the two renders disagree`)
    }
    return { source, mirror }
  })
}

/**
 * Pairs each run-time sandbox reference with its mirror path. The app moves a
 * published reference to `SANDBOX_K8S_IMAGE_REGISTRY` (which the chart sets from
 * `global.imageRegistry`) by replacing its first path segment, the registry
 * host, so the mirror path is the reference without it.
 */
export function sandboxImageEntries(references: readonly string[]): ImageEntry[] {
  return references.map((source) => {
    const separator = source.indexOf('/')
    if (separator <= 0 || !source.slice(0, separator).includes('.')) {
      throw new Error(`Sandbox image ${source} does not start with a registry host`)
    }
    return { source, mirror: source.slice(separator + 1) }
  })
}

/** Joins the rendered and run-time entries into one list sorted by source, refusing duplicates. */
export function mergeImageEntries(...groups: ReadonlyArray<readonly ImageEntry[]>): ImageEntry[] {
  const bySource = new Map<string, ImageEntry>()
  for (const entry of groups.flat()) {
    if (bySource.has(entry.source)) {
      throw new Error(`${entry.source} is listed twice`)
    }
    bySource.set(entry.source, entry)
  }
  return [...bySource.values()].sort((a, b) =>
    a.source < b.source ? -1 : a.source > b.source ? 1 : 0
  )
}

export function renderManifest(input: {
  appVersion: string
  images: readonly ImageEntry[]
}): string {
  const entries = input.images
    .map((image) => `  - source: ${image.source}\n    mirror: ${image.mirror}`)
    .join('\n')

  return `# Generated by \`bun run images:generate\`. Do not edit this file directly.
#
# Every container image this chart can render with all optional components
# enabled — mirror them into a disconnected registry before installing. The
# published chart's copy also lists the sandbox images (\`simstudioai/sandbox-*\`)
# the app starts at run time, at the tags its appVersion pins. Some are not part of an ordinary
# install: the \`simstudioai/copilot*\` images (the Mothership and its sandboxes)
# require enterprise registry access, and the \`simstudioai/sandbox-*\` and
# \`pause\` images serve only the Kubernetes sandbox provider. Skip any you do not
# use. The Mothership is versioned apart from this chart: replace
# \`main-REPLACE\` with the \`main-<commit>\` tag from its release notes, and pull
# it from Docker Hub with the registry token Sim issues.
#
# To redirect them, set \`global.imageRegistry\` to your registry AND
# \`global.useRegistryForAllImages: true\` — on its own, \`imageRegistry\` only
# rewrites the \`simstudioai/*\` images, leaving the third-party ones pointing at
# their public registries. Pin each image's \`digest\` to what your mirror
# resolved.
#
# Each entry pairs the reference to pull FROM with the path the chart resolves
# to once redirected. Copy \`source\` to \`<your-registry>/<mirror>\` — they differ:
# \`ghcr.io/\` is the default registry and is replaced, while the device plugin's
# \`nvcr.io/\` is part of its repository and is kept. If your registry cannot nest
# that path, override that one image with the BARE repository:
# \`ollama.gpu.devicePlugin.image.repository=nvidia/k8s-device-plugin\`. Global
# rewriting still prepends your registry, so including it in the override would
# render it twice. That override also CHANGES where the chart pulls from, to
# \`<your-registry>/nvidia/k8s-device-plugin\` — mirror the device plugin there
# instead of to the \`mirror\` path listed below, or the pull fails.
appVersion: ${input.appVersion}
images:
${entries}
`
}

/** Reads a scalar field from Chart.yaml without pulling in a YAML dependency for one scalar. */
function readChartField(chart: string, field: string): string {
  const match = chart.match(new RegExp(`^${field}:\\s*"?([^"\\n]+)"?\\s*$`, 'm'))
  if (!match) throw new Error(`Chart.yaml is missing a \`${field}\` field`)
  return match[1].trim()
}

function renderChart(args: readonly string[] = RENDER_ARGS): unknown[] {
  let rendered: ReturnType<typeof Bun.spawnSync>
  try {
    rendered = Bun.spawnSync(['helm', ...args], { cwd: ROOT })
  } catch {
    throw new Error('Could not run `helm`. Install the Helm CLI to regenerate the image inventory.')
  }

  if (!rendered.success) {
    throw new Error(`helm template failed:\n${rendered.stderr.toString().trim()}`)
  }

  const documents = Bun.YAML.parse(rendered.stdout.toString())
  return Array.isArray(documents) ? documents : [documents]
}

function git(args: readonly string[]): { ok: boolean; stdout: string } {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
  return { ok: result.status === 0, stdout: result.stdout ?? '' }
}

/**
 * The sandbox image references the app at `release` defaults to. Publish jobs
 * check out shallow, so the tag is fetched when absent. On the release merge
 * itself the tag does not exist yet (that commit cuts it), so HEAD is read when
 * its subject names the release, the same rule helm.yml resolves the version by.
 */
function releaseSandboxImages(release: string): string[] {
  if (!RELEASE_TAG.test(release)) {
    throw new Error(`--release must be a release tag like v1.2.3, got "${release}"`)
  }
  const tagRef = `refs/tags/${release}`
  if (!git(['rev-parse', '--verify', '--quiet', tagRef]).ok) {
    git(['fetch', '--quiet', '--no-tags', '--depth', '1', 'origin', `+${tagRef}:${tagRef}`])
  }
  let ref = tagRef
  if (!git(['rev-parse', '--verify', '--quiet', tagRef]).ok) {
    const subject = git(['log', '-1', '--format=%s', 'HEAD']).stdout.trim()
    if (!subject.startsWith(`${release}:`)) {
      throw new Error(`Release ${release} has no tag and HEAD is not its release commit`)
    }
    ref = 'HEAD'
  }
  // A release from before the Kubernetes sandbox provider starts no sandbox images.
  if (!git(['cat-file', '-e', `${ref}:${SANDBOX_IMAGES_PATH}`]).ok) {
    console.log(`${release} has no ${SANDBOX_IMAGES_PATH}; listing no sandbox images.`)
    return []
  }
  const shown = git(['show', `${ref}:${SANDBOX_IMAGES_PATH}`])
  if (!shown.ok) throw new Error(`Could not read ${SANDBOX_IMAGES_PATH} at ${ref}`)
  return parseSandboxImageReferences(shown.stdout)
}

/** The references in `images.generated.json`, refusing anything that is not a string map. */
export function parseSandboxImageReferences(json: string): string[] {
  const parsed: unknown = JSON.parse(json)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${SANDBOX_IMAGES_PATH} is not an object of image references`)
  }
  const references = Object.values(parsed)
  if (
    references.length > 0 &&
    references.every((value): value is string => typeof value === 'string')
  ) {
    return references
  }
  throw new Error(`${SANDBOX_IMAGES_PATH} holds a non-string or no image reference`)
}

async function main(): Promise<void> {
  const chart = await readFile(resolve(CHART_DIR, 'Chart.yaml'), 'utf8')
  const runtimeImages = RELEASE === null ? [] : releaseSandboxImages(RELEASE)
  const manifest = renderManifest({
    appVersion: readChartField(chart, 'appVersion'),
    images: mergeImageEntries(
      pairSources(collectImages(renderChart()), collectImages(renderChart(MIRROR_RENDER_ARGS))),
      sandboxImageEntries(runtimeImages)
    ),
  })

  if (!CHECK_MODE) {
    await writeFile(OUTPUT_PATH, manifest)
    console.log(`Wrote ${OUTPUT_PATH}`)
    return
  }

  const current = await readFile(OUTPUT_PATH, 'utf8').catch(() => '')
  if (current !== manifest) {
    const before = new Set(current.split('\n'))
    const after = new Set(manifest.split('\n'))
    for (const line of after) if (!before.has(line)) console.error(`+ ${line}`)
    for (const line of before) if (!after.has(line)) console.error(`- ${line}`)
    console.error(
      `\n${OUTPUT_PATH} is out of date. Run \`bun run images:generate\` and commit the result.`
    )
    process.exit(1)
  }
  console.log('Image inventory is up to date.')
}

if (import.meta.main) await main()
