#!/usr/bin/env bun

/**
 * Verifies a built self-hosted sandbox image (`docker/sandbox-<kind>.Dockerfile`)
 * by running it with the local Docker daemon, so CI can check an image before
 * its tags are published.
 *
 * Every kind must keep root as the default user (the in-sandbox agent runs as
 * root) and carry the E2B user contract: `user`, uid/gid 1000, a writable home
 * at `/home/user`, plus `/workspace` and `/opt/sim-deps`. The Function image
 * then runs the provider-parity probe as that user and must reproduce
 * `function-sandbox-manifest.json` exactly. The Pi image re-runs its runtime
 * asserts and checks the tools the Pi flows invoke by path or name.
 *
 * `verify-sandbox-parity.ts` cannot do this: it drives a live provider through
 * `executeInSandbox`, and no provider runs a local image.
 *
 * Usage:
 *   bun run apps/sim/scripts/verify-sandbox-image.ts --kind function --image <ref>
 *   bun run apps/sim/scripts/verify-sandbox-image.ts --kind pi --image <ref>
 */

import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import { SANDBOX_AGENT_USER } from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import {
  assertFunctionSandboxParityMatches,
  createFunctionSandboxParityProbe,
  parseFunctionSandboxParityManifest,
  readFunctionSandboxParityManifest,
} from '@/scripts/function-sandbox-parity-manifest'
import { PI_BUN_VERSION_ASSERT, PI_NODE_VERSION_ASSERT } from '@/scripts/pi-sandbox-packages'

const logger = createLogger('VerifySandboxImage')

const RESULT_PREFIX = '__SIM_RESULT__='
const FUNCTION_MANIFEST_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'function-sandbox-manifest.json'
)
const DOCKER_OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024

const { name: USER, uid: USER_ID, gid: GROUP_ID, home: USER_HOME } = SANDBOX_AGENT_USER

const USER_CONTRACT_CHECK = [
  `test "$(id -un):$(id -u):$(id -g)" = "${USER}:${USER_ID}:${GROUP_ID}"`,
  `test "$HOME" = ${USER_HOME}`,
  `test -w ${USER_HOME}`,
  'test -w /workspace',
  'test -d /opt/sim-deps',
].join(' && ')

const PI_TOOLS_CHECK = [
  PI_NODE_VERSION_ASSERT,
  PI_BUN_VERSION_ASSERT,
  'test -x /usr/bin/git',
  'command -v gh rg fdfind ssh >/dev/null',
].join(' && ')

type SandboxImageKind = 'function' | 'pi'

/** Runs a Docker CLI command, naming the failed step rather than echoing its arguments. */
function docker(step: string, args: string[]): string {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    maxBuffer: DOCKER_OUTPUT_LIMIT_BYTES,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (result.error) throw new Error(`${step}: ${getErrorMessage(result.error)}`)
  if (result.status !== 0) throw new Error(`${step} failed (exit ${result.status})`)
  return result.stdout
}

/** Runs a bash script in a fresh, network-less container as the given user. */
function runInImage(step: string, image: string, user: string, script: string): string {
  return docker(step, [
    'run',
    '--rm',
    '--network',
    'none',
    '--user',
    user,
    '--entrypoint',
    '/bin/bash',
    image,
    '-c',
    script,
  ])
}

function assertRootDefaultUser(image: string): void {
  const configuredUser = docker('Inspect image', [
    'image',
    'inspect',
    '--format',
    '{{.Config.User}}',
    image,
  ]).trim()
  if (configuredUser !== '' && configuredUser !== 'root' && configuredUser !== '0') {
    throw new Error(
      `Image default user must be root for the sandbox agent, got "${configuredUser}"`
    )
  }
  const uid = docker('Read default uid', [
    'run',
    '--rm',
    '--network',
    'none',
    '--entrypoint',
    'id',
    image,
    '-u',
  ]).trim()
  if (uid !== '0') throw new Error(`Image runs as uid ${uid} by default, expected 0`)
}

function verifyFunctionManifest(image: string): void {
  const output = runInImage(
    'Function parity probe',
    image,
    USER,
    createFunctionSandboxParityProbe(RESULT_PREFIX)
  )
  const line = output.split('\n').find((candidate) => candidate.startsWith(RESULT_PREFIX))
  if (!line) throw new Error('The Function parity probe printed no manifest')
  const actual = parseFunctionSandboxParityManifest(JSON.parse(line.slice(RESULT_PREFIX.length)))
  assertFunctionSandboxParityMatches(
    readFunctionSandboxParityManifest(FUNCTION_MANIFEST_PATH),
    actual
  )
}

function parseArgs(): { kind: SandboxImageKind; image: string } {
  const args = process.argv.slice(2)
  const kindIndex = args.indexOf('--kind')
  const imageIndex = args.indexOf('--image')
  const kind = kindIndex === -1 ? undefined : args[kindIndex + 1]
  const image = imageIndex === -1 ? undefined : args[imageIndex + 1]
  if (kind !== 'function' && kind !== 'pi') {
    throw new Error('--kind must be function or pi')
  }
  if (!image || image.startsWith('--')) throw new Error('--image <ref> is required')
  return { kind, image }
}

function main(): void {
  const { kind, image } = parseArgs()
  logger.info('Verifying sandbox image', { kind, image })

  assertRootDefaultUser(image)
  runInImage('User contract check', image, USER, USER_CONTRACT_CHECK)
  if (kind === 'function') {
    verifyFunctionManifest(image)
  } else {
    runInImage('Pi runtime check', image, USER, PI_TOOLS_CHECK)
  }

  logger.info('Sandbox image verified', { kind, image })
}

try {
  main()
} catch (error) {
  logger.error('Sandbox image verification failed', { error: getErrorMessage(error) })
  process.exitCode = 1
}
