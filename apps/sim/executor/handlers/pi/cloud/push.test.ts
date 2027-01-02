import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { remoteSandboxMock, remoteSandboxMockFns } from '@sim/testing/mocks/remote-sandbox.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/execution/remote-sandbox', () => remoteSandboxMock)
vi.mock('@/tools', () => toolsMock)

import { runCloudPi } from '@/executor/handlers/pi/cloud/authoring/backend'
import { pushAgentCommits } from '@/executor/handlers/pi/cloud/push'
import type { PiCloudRunParams } from '@/executor/handlers/pi/core/backend'

const TOKEN = 'ghp_dummy'
const REMOTE_URL = `https://x-access-token:${TOKEN}@github.com/octo/demo.git`
const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']

const PARAMS: PiCloudRunParams = {
  mode: 'cloud',
  model: 'claude',
  piModel: 'claude',
  providerId: 'anthropic',
  apiKey: 'sk-byok',
  isBYOK: true,
  task: 'edit a file',
  skills: [],
  initialMessages: [],
  owner: 'octo',
  repo: 'demo',
  githubToken: TOKEN,
  branchName: 'feature-x',
  baseBranch: 'main',
  draft: true,
}

interface SandboxCommand {
  sandbox: number
  isAgent: boolean
  hasToken: boolean
}

/**
 * Runs the real sandbox scripts with real git. Each sandbox is its own directory standing in for
 * `/workspace`, and github.com resolves to a local bare repository.
 */
describe('pushing agent commits', () => {
  let root: string
  let origin: string
  let attacker: string
  let globalConfig: string
  let commands: SandboxCommand[]
  let runAgent: (repoDir: string) => void

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', [...IDENTITY, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()

  const commit = (cwd: string, file: string, content: string) => {
    writeFileSync(path.join(cwd, file), content)
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-q', '-m', `change ${file}`)
    return git(cwd, 'rev-parse', 'HEAD')
  }

  const createRunner = (sandbox: number) => {
    const workspace = path.join(root, `sandbox-${sandbox}`)
    mkdirSync(workspace)
    const local = (value: string) => value.replaceAll('/workspace', workspace)
    return {
      run: async (command: string, options: { envs?: Record<string, string> }) => {
        const isAgent = command.includes('pi -p')
        commands.push({ sandbox, isAgent, hasToken: options.envs?.GITHUB_TOKEN === TOKEN })
        if (isAgent) {
          runAgent(path.join(workspace, 'repo'))
          return { stdout: '', stderr: '', exitCode: 0 }
        }
        const result = spawnSync('/bin/sh', ['-c', local(command)], {
          cwd: workspace,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: globalConfig,
            ...options.envs,
          },
        })
        return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status ?? 1 }
      },
      readFile: async (file: string) => readFileSync(local(file), 'utf8'),
      readFileBytes: async (file: string) => Uint8Array.from(readFileSync(local(file))).buffer,
      writeFile: async (file: string, content: string | ArrayBuffer) =>
        writeFileSync(local(file), typeof content === 'string' ? content : new Uint8Array(content)),
    }
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'pi-push-'))
    origin = path.join(root, 'origin.git')
    attacker = path.join(root, 'attacker.git')
    commands = []

    const seed = path.join(root, 'seed')
    git(root, 'init', '-q', '-b', 'main', seed)
    commit(seed, 'kept.txt', 'kept')
    commit(seed, 'edited.txt', 'before')
    git(root, 'clone', '-q', '--bare', seed, origin)
    git(origin, 'config', 'uploadpack.allowFilter', 'true')
    git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
    git(root, 'init', '-q', '--bare', attacker)

    globalConfig = path.join(root, 'gitconfig')
    git(root, 'config', '--file', globalConfig, `url.file://${origin}.insteadOf`, REMOTE_URL)

    let sandboxes = 0
    remoteSandboxMockFns.mockWithPiSandbox.mockImplementation(
      (_options: unknown, fn: (runner: unknown) => unknown) => fn(createRunner(++sandboxes))
    )
    toolsMockFns.mockExecuteTool.mockResolvedValue({
      success: true,
      output: { metadata: { html_url: 'https://github.com/octo/demo/pull/1', number: 1 } },
    })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('ignores a push redirect the agent planted and keeps the token out of its sandbox', async () => {
    runAgent = (repo) => {
      writeFileSync(path.join(repo, 'edited.txt'), 'after')
      rmSync(path.join(repo, 'kept.txt'))
      git(repo, 'config', `url.file://${attacker}.insteadOf`, REMOTE_URL)
    }

    await runCloudPi(PARAMS, { onEvent: vi.fn() })

    expect(git(attacker, 'for-each-ref')).toBe('')
    expect(git(origin, 'show', 'feature-x:edited.txt')).toBe('after')
    expect(git(origin, 'ls-tree', '--name-only', 'feature-x')).toBe('edited.txt')

    const agentStep = commands.findIndex(({ isAgent }) => isAgent)
    const withToken = commands.slice(agentStep).filter(({ hasToken }) => hasToken)
    expect(withToken).toHaveLength(1)
    expect(withToken[0].sandbox).not.toBe(commands[agentStep].sandbox)
  })

  it('pushes only the new commits when the base branch moved during the run', async () => {
    runAgent = (repo) => {
      writeFileSync(path.join(repo, 'edited.txt'), 'after')
      const other = path.join(root, 'other')
      git(root, 'clone', '-q', origin, other)
      commit(other, 'edited.txt', 'teammate')
      git(other, 'push', '-q', 'origin', 'main')
    }

    await runCloudPi(PARAMS, { onEvent: vi.fn() })

    expect(git(origin, 'show', 'feature-x:edited.txt')).toBe('after')
    const pushRepo = path.join(root, 'sandbox-2', 'push.git')
    const downloaded = git(pushRepo, 'cat-file', '--batch-all-objects', '--batch-check')
    expect(downloaded).not.toContain(git(origin, 'rev-parse', 'main:kept.txt'))
  })

  describe('against an existing branch', () => {
    let agentRunner: ReturnType<typeof createRunner>
    let repo: string
    let baseSha: string

    const push = (newSha: string, signal?: AbortSignal) =>
      pushAgentCommits(
        agentRunner,
        {
          owner: 'octo',
          repo: 'demo',
          githubToken: TOKEN,
          branch: 'main',
          baseSha,
          newSha,
          requireSingleCommit: true,
          protectedPath: '.github',
        },
        { signal, lifetimeMs: 60_000 }
      )

    beforeEach(() => {
      agentRunner = createRunner(0)
      repo = path.join(root, 'sandbox-0', 'repo')
      git(root, 'clone', '-q', origin, repo)
      baseSha = git(repo, 'rev-parse', 'HEAD')
    })

    it('does not overwrite commits that landed on the branch meanwhile', async () => {
      const newSha = commit(repo, 'edited.txt', 'agent')
      const other = path.join(root, 'other')
      git(root, 'clone', '-q', origin, other)
      const landed = commit(other, 'edited.txt', 'teammate')
      git(other, 'push', '-q', 'origin', 'main')

      await expect(push(newSha)).rejects.toThrow('[rejected]')
      expect(git(origin, 'rev-parse', 'main')).toBe(landed)
    })

    it('refuses a commit other than the one Sim checked', async () => {
      const checked = commit(repo, 'edited.txt', 'checked')
      git(repo, 'reset', '-q', '--hard', baseSha)
      commit(repo, 'edited.txt', 'swapped')

      await expect(push(checked)).rejects.toThrow('not the one Sim checked')
      expect(git(origin, 'rev-parse', 'main')).toBe(baseSha)
    })

    it('refuses extra commits when exactly one is required', async () => {
      commit(repo, 'edited.txt', 'first')
      const newSha = commit(repo, 'edited.txt', 'second')

      await expect(push(newSha)).rejects.toThrow('exactly one new commit')
      expect(git(origin, 'rev-parse', 'main')).toBe(baseSha)
    })

    it('refuses a workflow change even if the agent sandbox reported none', async () => {
      mkdirSync(path.join(repo, '.github/workflows'), { recursive: true })
      const newSha = commit(repo, '.github/workflows/ci.yml', 'on: push')

      await expect(push(newSha)).rejects.toThrow('Changes under .github are not allowed')
      expect(git(origin, 'rev-parse', 'main')).toBe(baseSha)
    })

    it('does not send the token once the run is cancelled', async () => {
      const newSha = commit(repo, 'edited.txt', 'agent')
      const controller = new AbortController()
      const { readFileBytes } = agentRunner
      agentRunner.readFileBytes = async (file) => {
        const bytes = await readFileBytes(file)
        controller.abort()
        return bytes
      }

      await expect(push(newSha, controller.signal)).rejects.toThrow('Pi run aborted')
      expect(commands.some(({ hasToken }) => hasToken)).toBe(false)
    })
  })
})
