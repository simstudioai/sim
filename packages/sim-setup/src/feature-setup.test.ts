import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  SANDBOX_CAPABILITY,
  validateCapabilityFieldInput,
} from '@sim/deployment-config/env-capabilities'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { installation, mockConfirm, mockPassword, mockSelect, mockText } = vi.hoisted(() => ({
  installation: { root: '', containerEnv: null as string[] | null },
  mockConfirm: vi.fn(),
  mockPassword: vi.fn(),
  mockSelect: vi.fn(),
  mockText: vi.fn(),
}))

vi.mock('./prompter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompter')>()
  return {
    ...actual,
    confirm: mockConfirm,
    password: mockPassword,
    requireTerminal: vi.fn(),
    select: mockSelect,
    text: mockText,
  }
})

/** Setup resolves its root at import, so the temporary installation has to exist by then. */
vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>()
  installation.root = mkdtempSync(path.join(tmpdir(), 'sim-feature-setup-'))
  return {
    ...actual,
    SETUP_CONTEXT: { kind: 'standalone', root: installation.root, existing: true },
  }
})

/** Answers Docker for one running Compose project, or fails like a machine without Docker. */
function dockerRunner(command: string, args: readonly string[]) {
  const answer = (value: unknown) => ({ status: 0, stdout: JSON.stringify(value), stderr: '' })
  if (installation.containerEnv && command === 'docker') {
    if (args[0] === 'compose' && args[1] === 'ls') {
      const ConfigFiles = path.join(installation.root, 'docker-compose.prod.yml')
      return answer([{ Name: 'sim', Status: 'running', ConfigFiles }])
    }
    if (args[0] === 'info' || args[0] === 'ps') return answer('container-id')
    if (args[0] === 'inspect') {
      return answer([{ State: { Running: true }, Config: { Env: installation.containerEnv } }])
    }
  }
  return { status: 1, stdout: '', stderr: '' }
}

/** Real discovery over the temporary installation, without reading this machine's Docker or Helm. */
vi.mock('./configuration-sources', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./configuration-sources')>()
  return {
    ...actual,
    discoverConfigurationSources: () =>
      actual.discoverConfigurationSources({
        root: installation.root,
        processEnvironment: {},
        runner: dockerRunner,
      }),
  }
})

import { SANDBOX_SETUP, type SetupDeployment } from './capability-config'
import { promptCapabilitySetup } from './capability-setup'
import { type ConfigurationSource, discoverConfigurationSources } from './configuration-sources'
import { parseEnv } from './env-files'
import { resolveFeatureSetupDestination, runFeatureSetup } from './feature-setup'
import { log } from './prompter'
import { buildSetupStatusReport, renderSetupStatusReport } from './setup-status'

const E2B_FUNCTION_TEMPLATE_ID = 'sim-function:00000000-0000-4000-8000-000000000001'
const DAYTONA_FUNCTION_SNAPSHOT_ID = '00000000-0000-4000-8000-000000000002'

function source(
  kind: ConfigurationSource['kind'],
  managedByCurrentCheckout: boolean,
  values: Map<string, string> | null = new Map()
): ConfigurationSource {
  return {
    kind,
    label: `${kind} source`,
    location: `${kind} location`,
    values,
    managedByCurrentCheckout,
  }
}

afterAll(() => rmSync(installation.root, { recursive: true, force: true }))

/** A Compose installation whose .env holds `env`. */
function install(env: Record<string, string>): void {
  writeFileSync(
    path.join(installation.root, 'docker-compose.prod.yml'),
    'services:\n  simstudio:\n    image: ghcr.io/simstudioai/simstudio:latest\n    env_file: .env\n'
  )
  writeFileSync(
    path.join(installation.root, '.env'),
    Object.entries(env)
      .map(([key, value]) => `${key}=${value}\n`)
      .join('')
  )
}

/** The installation's .env as written. */
function writtenEnv(): Record<string, string> {
  return Object.fromEntries(parseEnv(readFileSync(path.join(installation.root, '.env'), 'utf8')))
}

describe('resolveFeatureSetupDestination', () => {
  it('refuses effective sources this checkout cannot safely update', () => {
    expect(() => resolveFeatureSetupDestination([source('dev', false)])).toThrow(
      /No effective configuration is safely writable/
    )
    expect(() => resolveFeatureSetupDestination([source('helm', false)])).toThrow(
      /No effective configuration is safely writable/
    )
  })

  it('refuses an unreadable managed source instead of claiming success', () => {
    expect(() => resolveFeatureSetupDestination([source('compose', true, null)])).toThrow(
      /effective environment could not be resolved/
    )
  })
})

describe('sandbox capability setup', () => {
  it('requires immutable Function base references', () => {
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'DAYTONA_FUNCTION_SNAPSHOT_ID',
        DAYTONA_FUNCTION_SNAPSHOT_ID
      )
    ).toBeUndefined()
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'DAYTONA_FUNCTION_SNAPSHOT_ID',
        'mothership-shell:v1'
      )
    ).toContain('immutable Daytona snapshot ID')
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'E2B_FUNCTION_TEMPLATE_ID',
        E2B_FUNCTION_TEMPLATE_ID
      )
    ).toBeUndefined()
    expect(
      validateCapabilityFieldInput(
        SANDBOX_CAPABILITY,
        'E2B_FUNCTION_TEMPLATE_ID',
        'sim-function:latest'
      )
    ).toContain('immutable E2B build reference')
  })
})

describe('sandbox providers offered per deployment', () => {
  async function offeredSandboxProviders(
    deployment: SetupDeployment,
    current: Record<string, string> = {}
  ): Promise<string[]> {
    mockSelect.mockReset()
    mockSelect.mockResolvedValue('disabled')
    await promptCapabilitySetup(SANDBOX_SETUP, new Map(Object.entries(current)), { deployment })
    const [{ options }] = mockSelect.mock.calls[0] as [{ options: { value: string }[] }]
    return options.map((option) => option.value)
  }

  it('does not offer Kubernetes sandboxes to a Compose install', async () => {
    expect(await offeredSandboxProviders('compose')).not.toContain('kubernetes')
  })

  it('keeps Kubernetes sandboxes for source checkouts', async () => {
    expect(await offeredSandboxProviders('development')).toContain('kubernetes')
  })

  it('still lists Kubernetes on Compose while it is the configured provider', async () => {
    const offered = await offeredSandboxProviders('compose', {
      SANDBOX_PROVIDER: 'kubernetes',
      SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
    })
    expect(offered).toContain('kubernetes')
  })
})

describe('AWS Bedrock as the only LLM provider', () => {
  const BEDROCK_ONLY = {
    ALLOWED_MODEL_PROVIDERS: 'bedrock',
    BEDROCK_USE_DEPLOYMENT_CREDENTIALS: 'true',
    DEFAULT_MODEL: 'bedrock/anthropic.claude-sonnet-5-5',
    EMBEDDING_OUTPUT_DIMS: '1024',
    KB_EMBEDDING_MODEL: 'amazon.titan-embed-text-v2:0',
  }

  beforeEach(() => {
    for (const mock of [mockConfirm, mockPassword, mockSelect, mockText]) mock.mockReset()
    installation.containerEnv = null
    mockPassword.mockResolvedValueOnce('new-key').mockResolvedValue('')
    mockText.mockImplementation(async ({ initialValue }) => initialValue ?? '')
  })

  it('writes every Bedrock setting, replacing another provider set up before', async () => {
    install({
      ALLOWED_MODEL_PROVIDERS: 'openai',
      DEFAULT_MODEL: 'gpt-5.5',
      EMBEDDING_OUTPUT_DIMS: '1536',
      KB_EMBEDDING_MODEL: 'text-embedding-3-small',
      LOG_LEVEL: 'INFO',
    })
    mockSelect.mockResolvedValue('bedrock')
    mockText.mockResolvedValue('us-gov-west-1')

    await runFeatureSetup('llm', [])

    expect(writtenEnv()).toEqual({
      ...BEDROCK_ONLY,
      AWS_BEDROCK_REGION: 'us-gov-west-1',
      LOG_LEVEL: 'INFO',
    })
  })

  it('recognises an existing Bedrock setup and keeps its Region and Bedrock default model', async () => {
    const existing = {
      ...BEDROCK_ONLY,
      AWS_BEDROCK_REGION: 'us-gov-east-1',
      DEFAULT_MODEL: 'bedrock/amazon.nova-pro-v1:0',
      OPENAI_API_KEY: 'left-over',
    }
    install(existing)
    mockSelect.mockImplementation(async ({ initialValue }) => initialValue)

    await runFeatureSetup('llm', [])

    const [{ initialValue, options }] = mockSelect.mock.calls[0]
    expect(initialValue).toBe('bedrock')
    expect(
      options
        .filter((option: { hint?: string }) => option.hint?.includes('Currently used'))
        .map((option: { value: string }) => option.value)
    ).toEqual(['bedrock'])
    expect(writtenEnv()).toEqual(existing)
  })

  it('reports LLM providers as configured without a key', () => {
    install(BEDROCK_ONLY)

    const output = renderSetupStatusReport(
      buildSetupStatusReport(discoverConfigurationSources()[0])
    )

    expect(output).toContain('LLM providers: AWS Bedrock only')
    expect(output).not.toContain('npx sim-setup add llm')
  })

  it('allows the provider switched to once the operator agrees', async () => {
    install(BEDROCK_ONLY)
    mockSelect.mockResolvedValue('gemini')
    mockConfirm.mockResolvedValue(true)

    await runFeatureSetup('llm', [])

    expect(writtenEnv()).toEqual({
      ...BEDROCK_ONLY,
      ALLOWED_MODEL_PROVIDERS: 'bedrock,google',
      GEMINI_API_KEY_1: 'new-key',
    })
  })

  it('builds on .env while the running container still has the environment before it', async () => {
    install({ ...BEDROCK_ONLY, ALLOWED_MODEL_PROVIDERS: 'bedrock,google' })
    installation.containerEnv = ['ALLOWED_MODEL_PROVIDERS=bedrock']
    mockSelect.mockResolvedValue('anthropic')
    mockConfirm.mockResolvedValue(true)

    await runFeatureSetup('llm', [])

    expect(writtenEnv().ALLOWED_MODEL_PROVIDERS).toBe('bedrock,google,anthropic')
  })

  it.each([
    ['a container started before the key was rotated', ['OPENAI_API_KEY_1=sk-old']],
    ['no container', null],
  ])('keeps a reference and the variable it uses, with %s', async (_, containerEnv) => {
    const env = { OPENAI_API_KEY: 'sk-rotated', OPENAI_API_KEY_1: `\${OPENAI_API_KEY}` }
    install(env)
    installation.containerEnv = containerEnv
    mockSelect.mockResolvedValue('openai')
    mockPassword.mockReset().mockResolvedValue('')

    await runFeatureSetup('llm', [])

    expect(readFileSync(path.join(installation.root, '.env'), 'utf8')).toBe(
      `OPENAI_API_KEY=sk-rotated\nOPENAI_API_KEY_1=\${OPENAI_API_KEY}\n`
    )
  })

  it('keeps a reference when its key moves to the numbered name', async () => {
    install({ MY_KEY: 'sk-rotated', OPENAI_API_KEY: `\${MY_KEY}` })
    installation.containerEnv = ['OPENAI_API_KEY=sk-old']
    mockSelect.mockResolvedValue('openai')
    mockPassword.mockReset().mockResolvedValue('')

    await runFeatureSetup('llm', [])

    expect(writtenEnv()).toEqual({ MY_KEY: 'sk-rotated', OPENAI_API_KEY_1: `\${MY_KEY}` })
  })

  it.each([
    ['warns', 'text-embedding-3-small', 1],
    ['stays quiet', BEDROCK_ONLY.KB_EMBEDDING_MODEL, 0],
  ])('%s about existing knowledge bases when they embed with %s', async (_, model, warnings) => {
    install({ ...BEDROCK_ONLY, KB_EMBEDDING_MODEL: model })
    mockSelect.mockResolvedValue('bedrock')
    const warn = vi.spyOn(log, 'warn')

    await runFeatureSetup('llm', [])

    const messages = warn.mock.calls.map(([message]) => message)
    warn.mockRestore()
    expect(messages.filter((message) => message.includes('knowledge bases'))).toHaveLength(warnings)
  })

  it('keeps the allowlist when the operator declines to widen it', async () => {
    install(BEDROCK_ONLY)
    mockSelect.mockResolvedValue('anthropic')
    mockConfirm.mockResolvedValue(false)

    await runFeatureSetup('llm', [])

    expect(mockConfirm.mock.calls[0][0].message).toContain('anthropic is hidden')
    expect(writtenEnv().ALLOWED_MODEL_PROVIDERS).toBe('bedrock')
  })

  it('refuses knowledge embeddings the allowlist hides, and says why', async () => {
    install(BEDROCK_ONLY)
    mockSelect.mockResolvedValueOnce('openrouter').mockResolvedValueOnce('small')
    mockText.mockResolvedValue('')

    await expect(runFeatureSetup('knowledge-embeddings', [])).rejects.toThrow(
      'ALLOWED_MODEL_PROVIDERS does not include openrouter'
    )
    expect(writtenEnv()).toEqual(BEDROCK_ONLY)
  })
})

describe('Microsoft integration setup', () => {
  beforeEach(() => {
    for (const mock of [mockConfirm, mockPassword, mockSelect, mockText]) mock.mockReset()
    installation.containerEnv = null
  })

  it('writes the cloud and tenant a GCC High app needs', async () => {
    install({ LOG_LEVEL: 'INFO' })
    mockSelect.mockResolvedValue('usgov')
    mockText
      .mockResolvedValueOnce('client-id')
      .mockResolvedValueOnce(' 11111111-2222-3333-4444-555555555555 ')
    mockPassword.mockResolvedValue('client-secret')

    await runFeatureSetup('integration', ['microsoft'])

    expect(writtenEnv()).toEqual({
      LOG_LEVEL: 'INFO',
      MICROSOFT_CLIENT_ID: 'client-id',
      MICROSOFT_CLIENT_SECRET: 'client-secret',
      MICROSOFT_CLOUD: 'usgov',
      MICROSOFT_TENANT_ID: '11111111-2222-3333-4444-555555555555',
    })
  })

  it('removes the cloud and tenant when moving back to a global multi-tenant app', async () => {
    install({
      MICROSOFT_CLIENT_ID: 'client-id',
      MICROSOFT_CLIENT_SECRET: 'client-secret',
      MICROSOFT_CLOUD: 'usgov',
      MICROSOFT_TENANT_ID: 'contoso.onmicrosoft.us',
    })
    mockSelect.mockResolvedValue('global')
    mockText.mockResolvedValueOnce('client-id').mockResolvedValueOnce('')
    mockPassword.mockResolvedValue('')

    await runFeatureSetup('integration', ['microsoft'])

    expect(writtenEnv()).toEqual({
      MICROSOFT_CLIENT_ID: 'client-id',
      MICROSOFT_CLIENT_SECRET: 'client-secret',
    })
  })
})
