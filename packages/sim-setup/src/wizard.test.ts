import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Detection } from './detect'

const { installation, mockRunDetection, mockRunDoctor, mockSelect } = vi.hoisted(() => ({
  installation: { root: '' },
  mockRunDetection: vi.fn(),
  mockRunDoctor: vi.fn(async () => 0),
  mockSelect: vi.fn(),
}))

vi.mock('./detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./detect')>()
  return { ...actual, runDetection: mockRunDetection }
})

vi.mock('./banner', () => ({ showBanner: async () => {} }))

vi.mock('./doctor', () => ({ runDoctor: mockRunDoctor }))

vi.mock('./prompter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompter')>()
  return { ...actual, select: mockSelect }
})

// Setup resolves its root at import, so the temporary installation has to exist by then.
vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>()
  installation.root = mkdtempSync(path.join(tmpdir(), 'sim-wizard-'))
  return {
    ...actual,
    SETUP_CONTEXT: { kind: 'standalone', root: installation.root, existing: true },
  }
})

import { runWizard } from './wizard'

const EXISTING_INSTALL: Detection = {
  dockerRunning: true,
  appPortOpen: false,
  realtimePortOpen: false,
  postgresPortOpen: false,
  redisPortOpen: false,
  envFiles: { sim: false, realtime: false, db: false, root: true },
  dbContainer: null,
  redisContainer: null,
  shellLlmKeys: [],
  ollamaReachable: false,
  binaries: { kubectl: false, helm: false, kind: false },
  kubeContext: null,
  specs: { hostMemGb: 16, dockerMemGb: 8, freeDiskGb: 100 },
}

const stdinIsTTY = process.stdin.isTTY

afterEach(() => {
  process.stdin.isTTY = stdinIsTTY
})

describe('setup wizard without a terminal', () => {
  it('fails before detecting or prompting, since no one can answer', async () => {
    process.stdin.isTTY = false

    await expect(runWizard({ quick: true })).rejects.toMatchObject({
      name: 'SetupError',
      message: 'The setup wizard needs an interactive terminal.',
    })
    expect(mockRunDetection).not.toHaveBeenCalled()
  })
})

describe('setup wizard over an existing install', () => {
  const STOP = new Error('stopped after the existing-config prompt')

  it('offers no choice that archives .env while the data volumes it unlocks survive', async () => {
    process.stdin.isTTY = true
    mockRunDetection.mockResolvedValue(EXISTING_INSTALL)
    const envPath = path.join(installation.root, '.env')
    writeFileSync(envPath, `POSTGRES_PASSWORD=${'p'.repeat(32)}\n`)

    let offered: string[] = []
    mockSelect.mockImplementationOnce(async ({ options }: { options: { value: string }[] }) => {
      offered = options.map((option) => option.value)
      return offered[0]
    })
    await runWizard({ quick: false })
    expect(offered.length).toBeGreaterThan(0)

    for (const choice of offered) {
      mockSelect.mockReset()
      mockSelect.mockResolvedValueOnce(choice).mockRejectedValue(STOP)

      await runWizard({ quick: false }).catch((error: unknown) => {
        if (error !== STOP) throw error
      })

      expect(existsSync(envPath), `after choosing "${choice}"`).toBe(true)
    }
  })
})
