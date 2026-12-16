#!/usr/bin/env bun

/**
 * Renders the self-hosted Kubernetes sandbox images from the same single-source
 * package lists the E2B and Daytona builders consume:
 *
 * - `docker/sandbox-function.Dockerfile` from `function-sandbox-packages.ts`, with
 *   the Python surface pinned by `function-sandbox-manifest.json` exactly as the
 *   Daytona snapshot pins it from an accepted E2B parity manifest.
 * - `docker/sandbox-pi.Dockerfile` from `pi-sandbox-packages.ts`.
 *
 * Both images run the Daytona builders' install steps and build-time asserts on
 * the same digest-pinned base, installing Node from a checksum-verified archive
 * for each published architecture. They add the E2B user contract (`user`,
 * uid/gid 1000, home `/home/user`) and keep root as the default user: the
 * in-sandbox agent runs as root and drops to uid 1000 for user code. The agent
 * binary is not baked in; the pod's initContainer injects it.
 *
 * To move the Function Python surface, replace `function-sandbox-manifest.json`
 * with an accepted E2B parity manifest (`SANDBOX_PARITY_MANIFEST_OUT` from
 * `verify-sandbox-parity.ts`) and regenerate.
 *
 * It also writes `lib/execution/remote-sandbox/kubernetes/images.generated.json`,
 * mapping each sandbox kind to a content-addressed reference
 * `ghcr.io/simstudioai/sandbox-<kind>:<tag>`. The tag is the first 16 hex chars of
 * a sha256 over the image's declared build inputs ({@link SANDBOX_IMAGES}), so a
 * Sim release references exact images without rebuilding them per release, and
 * `.github/workflows/sandbox.yml` publishes a tag only when it is missing.
 *
 * Usage:
 *   bun run apps/sim/scripts/generate-sandbox-dockerfiles.ts          # rewrite outputs
 *   bun run apps/sim/scripts/generate-sandbox-dockerfiles.ts --check  # fail when stale
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import { SANDBOX_AGENT_USER } from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { compareStrings } from '@sim/utils/string'
import {
  FUNCTION_APT_PACKAGES,
  FUNCTION_BASE_IMAGE,
  FUNCTION_BASE_NODE_VERSION,
  FUNCTION_BASE_NODE_VERSION_ASSERT,
  FUNCTION_BASE_PYTHON_VERSION,
  FUNCTION_COMMAND_ALIASES_ASSERT,
  FUNCTION_COMMAND_ALIASES_SETUP,
  FUNCTION_COMMANDS_ASSERT,
  FUNCTION_NODE_ARCHIVE_SHA256,
  FUNCTION_NODE_VERSION_ASSERT,
  FUNCTION_NPM_CLI_PACKAGES,
  FUNCTION_NPM_CLI_VERSIONS_ASSERT,
  FUNCTION_PIP_CLI_PACKAGES,
  FUNCTION_PIP_CLI_VERSIONS_ASSERT,
  FUNCTION_PYTHON_IMPORTS_ASSERT,
  FUNCTION_PYTHON_VERSION_ASSERT,
} from '@/scripts/function-sandbox-packages'
import {
  createFunctionPythonVersionsAssert,
  type FunctionSandboxParityManifest,
  getPinnedFunctionPythonPackages,
  readFunctionSandboxParityManifest,
} from '@/scripts/function-sandbox-parity-manifest'
import {
  PI_APT,
  PI_BUN_VERSION_ASSERT,
  PI_GLOBAL_NPM_PACKAGES,
  PI_NODE_ARCHIVE_SHA256,
  PI_NODE_VERSION,
  PI_NODE_VERSION_ASSERT,
} from '@/scripts/pi-sandbox-packages'

const logger = createLogger('GenerateSandboxDockerfiles')

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SCRIPT_DIR, '../../..')
const FUNCTION_MANIFEST_PATH = resolve(SCRIPT_DIR, 'function-sandbox-manifest.json')
const FUNCTION_DOCKERFILE_PATH = resolve(ROOT, 'docker/sandbox-function.Dockerfile')
const PI_DOCKERFILE_PATH = resolve(ROOT, 'docker/sandbox-pi.Dockerfile')
const IMAGE_REFS_PATH = resolve(
  SCRIPT_DIR,
  '../lib/execution/remote-sandbox/kubernetes/images.generated.json'
)
const IMAGE_REPOSITORY_PREFIX = 'ghcr.io/simstudioai/sandbox-'
const CONTENT_TAG_LENGTH = 16

/**
 * Every sandbox image and what its content tag hashes. Function and Pi COPY nothing,
 * so their Dockerfile is the whole input. The agent binary is the Bun runtime pinned
 * by its Dockerfile plus one bundle of `apps/sandbox-agent`, so its tag hashes that
 * Dockerfile and every file the bundle reads. Those include the shared packages it
 * imports (`@sim/logger`, `@sim/utils`, `@sim/sandbox-agent-protocol`) and its
 * resolved dependencies such as zod, so a change to any of them, or a lockfile
 * change that resolves one of them differently, moves the tag. A lockfile or
 * shared-package change that touches nothing the bundle reads leaves it alone.
 */
const SANDBOX_IMAGES = [
  { kind: 'function', inputs: ['docker/sandbox-function.Dockerfile'] },
  { kind: 'pi', inputs: ['docker/sandbox-pi.Dockerfile'] },
  {
    kind: 'agent',
    inputs: ['docker/sandbox-agent.Dockerfile'],
    bundle: 'apps/sandbox-agent/src/main.ts',
  },
] as const satisfies readonly SandboxImageInputs[]

interface SandboxImageInputs {
  kind: string
  inputs: readonly string[]
  /** An entrypoint whose production bundle is part of the image; its source inputs are hashed. */
  bundle?: string
}

const APT_INSTALL = 'DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends'
const CONTINUATION = ' \\\n    '

const { name: USER, uid: USER_ID, gid: GROUP_ID, home: USER_HOME } = SANDBOX_AGENT_USER

/** Links the GHCR package to the repository and describes it there. */
function imageLabels(description: string): string {
  return [
    'LABEL org.opencontainers.image.source="https://github.com/simstudioai/sim"',
    `org.opencontainers.image.description="${description}"`,
  ].join(CONTINUATION)
}

/** The E2B sandbox user, which the agent switches to for user code. */
const CREATE_SANDBOX_USER = [
  `groupadd --gid ${GROUP_ID} ${USER}`,
  `useradd --uid ${USER_ID} --gid ${GROUP_ID} --create-home --home-dir ${USER_HOME} --shell /bin/bash ${USER}`,
  'mkdir -p /workspace /opt/sim-deps',
  `chown ${USER}:${USER} /workspace`,
].join(' && ')

interface NodeArchiveChecksums {
  x64: string
  arm64: string
}

/** Installs an exact Node release for the build's target architecture, refusing any other. */
function nodeArchiveInstall(version: string, checksums: NodeArchiveChecksums): string {
  return [
    'case "$TARGETARCH" in',
    `amd64) node_arch=x64; node_sha256=${checksums.x64} ;;`,
    `arm64) node_arch=arm64; node_sha256=${checksums.arm64} ;;`,
    '*) echo "unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;;',
    'esac',
    `&& archive="node-v${version}-linux-$node_arch.tar.xz"`,
    `&& curl -fsSL --retry 3 --retry-all-errors "https://nodejs.org/dist/v${version}/$archive" -o "/tmp/$archive"`,
    '&& echo "$node_sha256  /tmp/$archive" | sha256sum -c -',
    '&& tar -xJf "/tmp/$archive" -C /usr/local --strip-components=1',
    '&& rm -f "/tmp/$archive"',
  ].join(CONTINUATION)
}

function aptInstall(packages: readonly string[]): string {
  return `apt-get update && ${APT_INSTALL}${CONTINUATION}${packages.join(CONTINUATION)}${CONTINUATION}&& rm -rf /var/lib/apt/lists/*`
}

function run(command: string): string {
  return `RUN ${command}`
}

function header(sources: string, purpose: string): string {
  return [
    '# Generated by apps/sim/scripts/generate-sandbox-dockerfiles.ts — do not edit.',
    `# Source: ${sources}`,
    '# Regenerate with `bun run generate:sandbox-dockerfiles`.',
    '#',
    `# ${purpose}`,
    '# Root stays the default user: the in-sandbox agent, injected by the pod',
    `# initContainer rather than baked in, runs as root and drops to \`${USER}\``,
    `# (uid/gid ${USER_ID}, home ${USER_HOME}) for user code.`,
  ].join('\n')
}

function renderFunctionDockerfile(manifest: FunctionSandboxParityManifest): string {
  const pipPackages = [...getPinnedFunctionPythonPackages(manifest), ...FUNCTION_PIP_CLI_PACKAGES]
  const asserts = [
    FUNCTION_NODE_VERSION_ASSERT,
    FUNCTION_BASE_NODE_VERSION_ASSERT,
    FUNCTION_PYTHON_VERSION_ASSERT,
    FUNCTION_COMMANDS_ASSERT,
    FUNCTION_COMMAND_ALIASES_ASSERT,
    FUNCTION_PIP_CLI_VERSIONS_ASSERT,
    FUNCTION_NPM_CLI_VERSIONS_ASSERT,
    FUNCTION_PYTHON_IMPORTS_ASSERT,
    createFunctionPythonVersionsAssert(manifest),
  ]
  return [
    header(
      'apps/sim/scripts/function-sandbox-packages.ts, apps/sim/scripts/function-sandbox-manifest.json',
      'Function sandbox (JavaScript, Python, Shell) for the Kubernetes sandbox provider.'
    ),
    `FROM ${FUNCTION_BASE_IMAGE}`,
    imageLabels(
      'Sim Function sandbox (JavaScript, Python, Shell) for the Kubernetes sandbox provider'
    ),
    'ARG TARGETARCH',
    run(aptInstall(FUNCTION_APT_PACKAGES)),
    run(nodeArchiveInstall(FUNCTION_BASE_NODE_VERSION, FUNCTION_NODE_ARCHIVE_SHA256)),
    run(`python3 -m pip install --no-cache-dir${CONTINUATION}${pipPackages.join(CONTINUATION)}`),
    run(`npm install -g ${FUNCTION_NPM_CLI_PACKAGES.join(' ')}`),
    run(FUNCTION_COMMAND_ALIASES_SETUP),
    run(CREATE_SANDBOX_USER),
    ...asserts.map(run),
    `WORKDIR ${USER_HOME}\n`,
  ].join('\n\n')
}

function renderPiDockerfile(): string {
  const exactNodeAssert = `test "$(node --version)" = "v${PI_NODE_VERSION}"`
  return [
    header(
      'apps/sim/scripts/pi-sandbox-packages.ts',
      'Pi sandbox (Create PR, Review Code) for the Kubernetes sandbox provider.'
    ),
    `FROM ${FUNCTION_BASE_IMAGE}`,
    imageLabels('Sim Pi sandbox (Create PR, Review Code) for the Kubernetes sandbox provider'),
    'ARG TARGETARCH',
    run(aptInstall(['curl', 'ca-certificates', 'gnupg', 'xz-utils'])),
    run(
      `${nodeArchiveInstall(PI_NODE_VERSION, PI_NODE_ARCHIVE_SHA256)}${CONTINUATION}&& ${PI_NODE_VERSION_ASSERT}${CONTINUATION}&& ${exactNodeAssert}`
    ),
    run(aptInstall(PI_APT)),
    run(`npm install -g${CONTINUATION}${PI_GLOBAL_NPM_PACKAGES.join(CONTINUATION)}`),
    run(PI_BUN_VERSION_ASSERT),
    run(CREATE_SANDBOX_USER),
    `WORKDIR ${USER_HOME}\n`,
  ].join('\n\n')
}

function readFunctionManifest(): FunctionSandboxParityManifest {
  const manifest = readFunctionSandboxParityManifest(FUNCTION_MANIFEST_PATH)
  if (manifest.runtime.node !== FUNCTION_BASE_NODE_VERSION) {
    throw new Error(
      `function-sandbox-manifest.json requires Node ${manifest.runtime.node}, but the image is pinned to ${FUNCTION_BASE_NODE_VERSION}`
    )
  }
  if (manifest.runtime.python !== FUNCTION_BASE_PYTHON_VERSION) {
    throw new Error(
      `function-sandbox-manifest.json requires Python ${manifest.runtime.python}, but the base image is pinned to ${FUNCTION_BASE_PYTHON_VERSION}`
    )
  }
  return manifest
}

async function readIfExists(path: string): Promise<string | null> {
  return existsSync(path) ? readFile(path, 'utf8') : null
}

/**
 * Files matched by the given pathspecs, tracked or not (gitignored files excluded),
 * so a fresh checkout and a working tree with new files hash the same set.
 */
function listInputFiles(pathspecs: readonly string[]): string[] {
  const result = spawnSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspecs],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  if (result.status !== 0) {
    throw new Error(`git ls-files failed: ${result.stderr || result.error}`)
  }
  const files = new Set(result.stdout.split('\0').filter(Boolean))
  return [...files].filter((file) => existsSync(resolve(ROOT, file))).sort(compareStrings)
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * The source files an entrypoint's production bundle is built from, read from the
 * bundler's metafile. Hashing these rather than the emitted bundle keeps the tag
 * independent of the local Bun version, while still moving it whenever code the
 * agent actually ships changes.
 */
async function bundleInputs(entry: string): Promise<string[]> {
  const outdir = await mkdtemp(join(tmpdir(), 'sandbox-agent-bundle-'))
  try {
    const metafile = join(outdir, 'meta.json')
    const result = spawnSync(
      'bun',
      ['build', entry, '--target=bun', `--outdir=${outdir}`, `--metafile=${metafile}`],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'production' },
        maxBuffer: 64 * 1024 * 1024,
      }
    )
    if (result.status !== 0) {
      throw new Error(`bun build ${entry} failed: ${result.stderr || result.error}`)
    }
    const meta = JSON.parse(await readFile(metafile, 'utf8')) as { inputs: Record<string, unknown> }
    return Object.keys(meta.inputs).sort(compareStrings)
  } finally {
    await rm(outdir, { recursive: true, force: true })
  }
}

/**
 * The content tag of one image: a hash over each input's path and content hash.
 * Rendered Dockerfiles are hashed from memory, so the tag never lags the render.
 */
async function contentTag(
  image: SandboxImageInputs,
  rendered: ReadonlyMap<string, string>
): Promise<string> {
  const pathspecs = image.inputs
  const files = new Set(listInputFiles(pathspecs))
  for (const path of rendered.keys()) {
    if (pathspecs.includes(path)) files.add(path)
  }
  const digest = createHash('sha256')
  for (const file of [...files].sort(compareStrings)) {
    const content = rendered.get(file) ?? (await readFile(resolve(ROOT, file)))
    digest.update(`${file}\0${sha256(content)}\n`)
  }
  if (image.bundle) {
    for (const file of await bundleInputs(image.bundle)) {
      digest.update(`bundle:${file}\0${sha256(await readFile(resolve(ROOT, file)))}\n`)
    }
  }
  return digest.digest('hex').slice(0, CONTENT_TAG_LENGTH)
}

async function renderImageRefs(rendered: ReadonlyMap<string, string>): Promise<string> {
  const refs: Record<string, string> = {}
  for (const image of SANDBOX_IMAGES) {
    const tag = await contentTag(image, rendered)
    refs[image.kind] = `${IMAGE_REPOSITORY_PREFIX}${image.kind}:${tag}`
  }
  return `${JSON.stringify(refs, null, 2)}\n`
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check')
  const functionDockerfile = renderFunctionDockerfile(readFunctionManifest())
  const piDockerfile = renderPiDockerfile()
  const rendered = new Map([
    [relative(ROOT, FUNCTION_DOCKERFILE_PATH), functionDockerfile],
    [relative(ROOT, PI_DOCKERFILE_PATH), piDockerfile],
  ])
  const outputs = [
    { path: FUNCTION_DOCKERFILE_PATH, content: functionDockerfile },
    { path: PI_DOCKERFILE_PATH, content: piDockerfile },
    { path: IMAGE_REFS_PATH, content: await renderImageRefs(rendered) },
  ]

  const stale: string[] = []
  for (const output of outputs) {
    const current = await readIfExists(output.path)
    if (current === output.content) continue
    if (check) {
      stale.push(relative(ROOT, output.path))
      continue
    }
    await mkdir(dirname(output.path), { recursive: true })
    await writeFile(output.path, output.content, 'utf8')
    logger.info('Wrote sandbox image artifact', { path: relative(ROOT, output.path) })
  }

  if (stale.length > 0) {
    logger.error('Sandbox image artifacts are stale; run `bun run generate:sandbox-dockerfiles`', {
      stale,
    })
    process.exitCode = 1
  }
}

main().catch((error: unknown) => {
  logger.error('Sandbox Dockerfile generation failed', { error: getErrorMessage(error) })
  process.exitCode = 1
})
