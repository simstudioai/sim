import {
  EMAIL_CAPABILITY,
  inspectCapability,
  requireCapability,
  STORAGE_CAPABILITY,
  validateCapabilityFieldInput,
} from '@sim/deployment-config/env-capabilities'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockConfirm, mockMultiselect, mockText } = vi.hoisted(() => ({
  mockConfirm: vi.fn(),
  mockMultiselect: vi.fn(),
  mockText: vi.fn(),
}))

vi.mock('./prompter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./prompter')>()),
  confirm: mockConfirm,
  multiselect: mockMultiselect,
  text: mockText,
}))

import { EMAIL_SETUP, STORAGE_SETUP } from './capability-config'
import { buildCapabilitySetupTransition } from './capability-setup'
import { chatFlagValues, collectSecrets, promptSecurity, promptUnlocks } from './steps'

function applyResult(
  initial: Record<string, string>,
  result: { values: Record<string, string>; remove: readonly string[] }
): Record<string, string> {
  const reconciled = { ...initial }
  for (const key of result.remove) Reflect.deleteProperty(reconciled, key)
  return Object.assign(reconciled, result.values)
}

describe('setup provider reconciliation', () => {
  it('clears stale SMTP auth for an unauthenticated relay', () => {
    const result = buildCapabilitySetupTransition(
      EMAIL_SETUP,
      'smtp',
      { SMTP_HOST: 'localhost', SMTP_PORT: '1025' },
      {}
    )
    const reconciled = applyResult({ SMTP_USER: 'old-user', SMTP_PASS: 'old-pass' }, result)

    expect(reconciled).not.toHaveProperty('SMTP_USER')
    expect(reconciled).not.toHaveProperty('SMTP_PASS')
    expect(inspectCapability(EMAIL_CAPABILITY, reconciled).providerIds).toEqual(['smtp'])
  })

  it('clears stale static S3 credentials when IAM is selected', () => {
    const result = buildCapabilitySetupTransition(
      STORAGE_SETUP,
      's3',
      {
        AWS_REGION: 'us-east-1',
        S3_BUCKET_NAME: 'files',
      },
      {}
    )
    const reconciled = applyResult(
      {
        AWS_ACCESS_KEY_ID: 'old-access-key',
        AWS_SECRET_ACCESS_KEY: 'old-secret-key',
        S3_ENDPOINT: 'https://old-endpoint.example.com',
      },
      result
    )

    expect(reconciled).not.toHaveProperty('AWS_ACCESS_KEY_ID')
    expect(reconciled).not.toHaveProperty('AWS_SECRET_ACCESS_KEY')
    expect(reconciled).not.toHaveProperty('S3_ENDPOINT')
    expect(requireCapability(STORAGE_CAPABILITY, reconciled).providerId).toBe('s3')
  })

  it('clears stale inline GCS credentials when ADC is selected', () => {
    const result = buildCapabilitySetupTransition(
      STORAGE_SETUP,
      'gcs',
      { GCS_BUCKET_NAME: 'files' },
      {}
    )
    const reconciled = applyResult(
      {
        GCS_PROJECT_ID: 'old-project',
        GCS_CREDENTIALS_JSON: JSON.stringify({
          client_email: 'old@example.com',
          private_key: 'old-key',
        }),
      },
      result
    )

    expect(reconciled).not.toHaveProperty('GCS_PROJECT_ID')
    expect(reconciled).not.toHaveProperty('GCS_CREDENTIALS_JSON')
    expect(requireCapability(STORAGE_CAPABILITY, reconciled).providerId).toBe('gcs')
  })
})

describe('setup input validation', () => {
  it('accepts only HTTP(S) S3 endpoints', () => {
    const validate = (value: string) =>
      validateCapabilityFieldInput(STORAGE_CAPABILITY, 'S3_ENDPOINT', value)
    expect(validate('https://account.r2.cloudflarestorage.com')).toBeUndefined()
    expect(validate('http://minio:9000')).toBeUndefined()
    expect(validate('ftp://storage.example.com')).toContain('http:// or https://')
    expect(validate('not-a-url')).toContain('http:// or https://')
  })
})

describe('collectSecrets', () => {
  it.each([`\${MY_KEY}`, `\${A_REFERENCE_LONG_ENOUGH_TO_PASS_AS_A_SECRET}`])(
    'never replaces or rewrites a secret written as %s',
    (reference) => {
      const vars = new Map([
        ['BETTER_AUTH_SECRET', reference],
        ['ENCRYPTION_KEY', 'short'],
      ])

      const secrets = collectSecrets({
        target: 'root',
        path: '.env',
        exists: true,
        content: '',
        vars,
        verbatim: vars,
      })

      expect(secrets).not.toHaveProperty('BETTER_AUTH_SECRET')
      expect(secrets.ENCRYPTION_KEY).toHaveLength(64)
    }
  )

  it('keeps a short CRON_SECRET, which the app accepts, but replaces a short required secret', () => {
    const vars = new Map([
      ['CRON_SECRET', 'abc'],
      ['BETTER_AUTH_SECRET', 'abc'],
    ])

    const secrets = collectSecrets({
      target: 'root',
      path: '.env',
      exists: true,
      content: '',
      vars,
      verbatim: vars,
    })

    expect(secrets.CRON_SECRET).toBe('abc')
    expect(secrets.BETTER_AUTH_SECRET).toHaveLength(64)
  })
})

describe('reviewing an existing setup', () => {
  beforeEach(() => {
    for (const mock of [mockConfirm, mockMultiselect, mockText]) mock.mockReset()
  })

  it('turns auth and the private-network allowances back off when declined', async () => {
    const existing = {
      DISABLE_AUTH: 'true',
      EGRESS_ALLOWED_HOSTS: 'host.docker.internal',
      EGRESS_ALLOWED_IP_RANGES: '10.0.0.0/8',
      ADMIN_API_KEY: 'admin-key',
    }
    mockConfirm.mockResolvedValue(false)
    mockText.mockResolvedValue('')

    const security = await promptSecurity(new Map(Object.entries(existing)))

    expect(applyResult(existing, security.sim)).toEqual({ ADMIN_API_KEY: 'admin-key' })
    expect(applyResult({ DISABLE_AUTH: 'true' }, security.realtime)).toEqual({})
  })

  it('keeps a feature someone turned off by hand off', async () => {
    const existing = { INBOX_ENABLED: 'false', SESSION_POLICIES_ENABLED: 'false' }
    mockMultiselect.mockImplementation(async ({ initialValues }) => initialValues)

    const unlocks = await promptUnlocks(new Map(Object.entries(existing)))

    expect(applyResult(existing, unlocks)).toEqual(existing)
  })

  it('turns off a feature that is on by default when it is deselected', async () => {
    mockMultiselect.mockImplementation(async ({ initialValues }) =>
      initialValues.filter((server: string) => server !== 'INBOX_ENABLED')
    )

    const unlocks = await promptUnlocks(new Map())

    expect(applyResult({}, unlocks)).toEqual({ INBOX_ENABLED: 'false' })
  })

  it('lets the master switch cover features left unselected', async () => {
    mockMultiselect.mockImplementation(async ({ initialValues }) => [
      ...initialValues,
      'ENTERPRISE_ENABLED',
    ])

    const unlocks = await promptUnlocks(new Map())

    expect(applyResult({}, unlocks)).toEqual({ ENTERPRISE_ENABLED: 'true' })
  })

  it('removes the master switch when it is deselected', async () => {
    const existing = { ENTERPRISE_ENABLED: 'true', FORKING_ENABLED: 'false', LOG_LEVEL: 'INFO' }
    mockMultiselect.mockImplementation(async ({ initialValues }) =>
      initialValues.filter((server: string) => server !== 'ENTERPRISE_ENABLED')
    )

    const unlocks = await promptUnlocks(new Map(Object.entries(existing)))

    expect(applyResult(existing, unlocks)).toMatchObject({ LOG_LEVEL: 'INFO' })
    expect(applyResult(existing, unlocks)).not.toHaveProperty('ENTERPRISE_ENABLED')
  })
})

describe('the Chat off switch after the key step', () => {
  it('hides Chat when the operator declines a key .env still holds', () => {
    expect(chatFlagValues(null, 'old-key')).toEqual({ NEXT_PUBLIC_CHAT_DISABLED: 'true' })
  })

  it('writes nothing without a key on an install that never had one', () => {
    expect(chatFlagValues(null, undefined)).toEqual({})
  })
})
