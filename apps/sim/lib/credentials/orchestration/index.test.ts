import {
  dbChainMockFns,
  environmentUtilsMockFns,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
} from '@sim/testing'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  credentialsAccessMock,
  credentialsAccessMockFns,
} from '@sim/testing/mocks/credentials-access.mock'
import {
  credentialsEnvironmentMock,
  credentialsEnvironmentMockFns,
} from '@sim/testing/mocks/credentials-environment.mock'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { slackSearchInstallationMock } from '@sim/testing/mocks/slack-search-installation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockVerifyAndBuildServiceAccountSecret,
  mockIsClientCredentialAccountProviderId,
  mockGetClientCredentialAccountDescriptor,
  mockDeleteConnectionCredential,
  mockDeleteOrphanedOAuthAccount,
  mockAssertReconnectedSubjectUnclaimed,
} = vi.hoisted(() => ({
  mockAssertReconnectedSubjectUnclaimed: vi.fn(),
  mockVerifyAndBuildServiceAccountSecret: vi.fn(),
  mockIsClientCredentialAccountProviderId: vi.fn(() => false),
  // Only a descriptor carrying `defaultAuthMethod` is multi-grant; single-grant
  // providers must not trigger the stored-blob read for authMethod/username.
  mockGetClientCredentialAccountDescriptor: vi.fn(() => undefined),
  mockDeleteConnectionCredential: vi.fn(),
  mockDeleteOrphanedOAuthAccount: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/credentials/access', () => credentialsAccessMock)
vi.mock('@/lib/credential-groups/provider-configuration', () => ({
  listSlackCredentialGroupConfigurationsForBot: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/lib/credential-groups/slack-managed-users', () => ({
  verifySlackCustomBotAppIdentity: vi.fn(),
  SlackManagedUsersError: class extends Error {},
}))
vi.mock('@/lib/credentials/slack-search-installation', () => slackSearchInstallationMock)
vi.mock('@/lib/core/security/encryption', () => encryptionMock)
vi.mock('@/lib/credentials/service-account-secret', () => ({
  verifyAndBuildServiceAccountSecret: mockVerifyAndBuildServiceAccountSecret,
  ServiceAccountSecretError: class ServiceAccountSecretError extends Error {},
}))
vi.mock('@/lib/credentials/workload-identity/subject', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/credentials/workload-identity/subject')>()
  mockAssertReconnectedSubjectUnclaimed.mockImplementation(actual.assertReconnectedSubjectUnclaimed)
  return { ...actual, assertReconnectedSubjectUnclaimed: mockAssertReconnectedSubjectUnclaimed }
})
vi.mock('@/lib/credentials/client-credential-accounts/descriptors', () => ({
  CLIENT_CREDENTIAL_ACCOUNT_REQUIRED_FIELDS: {},
  isClientCredentialAccountProviderId: mockIsClientCredentialAccountProviderId,
  getClientCredentialAccountDescriptor: mockGetClientCredentialAccountDescriptor,
}))
vi.mock('@/lib/credentials/deletion', () => ({
  deleteConnectionCredential: mockDeleteConnectionCredential,
  deleteOrphanedOAuthAccount: mockDeleteOrphanedOAuthAccount,
}))
vi.mock('@/lib/credentials/environment', () => credentialsEnvironmentMock)
vi.mock('@/lib/credentials/atlassian-service-account', () => ({
  AtlassianValidationError: class AtlassianValidationError extends Error {},
}))
vi.mock('@/lib/credentials/oci-api-key-service-account.server', () => ({
  OciCredentialVerificationError: class OciCredentialVerificationError extends Error {
    constructor(readonly code: string) {
      super(code)
    }
  },
}))
vi.mock('@/lib/credentials/token-service-accounts/errors', () => ({
  TokenServiceAccountValidationError: class TokenServiceAccountValidationError extends Error {},
}))
vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { OutboundRoutingError } from '@/lib/core/network/routing'
import {
  createServiceAccountCredential,
  deleteCredentialRecord,
  performUpdateCredential,
  statusForCredentialOrchestrationError,
} from '@/lib/credentials/orchestration'

const mockRecordAudit = auditMockFns.mockRecordAudit
const mockGetCredentialActorContext = credentialsAccessMockFns.mockGetCredentialActorContext
const mockDeleteWorkspaceEnvCredentials =
  credentialsEnvironmentMockFns.mockDeleteWorkspaceEnvCredentials
const mockDeletePersonalEnvCredentialForUser =
  credentialsEnvironmentMockFns.mockDeletePersonalEnvCredentialForUser
const mockDecryptSecret = encryptionMockFns.mockDecryptSecret

const OLD_EMAIL = 'old-sa@old-project.iam.gserviceaccount.com'
const NEW_EMAIL = 'new-sa@new-project.iam.gserviceaccount.com'

const NEW_GOOGLE_KEY = JSON.stringify({
  type: 'service_account',
  client_email: NEW_EMAIL,
  private_key: 'pk',
  project_id: 'new-project',
})

/** Points `getCredentialActorContext` at an admin-accessible credential row. */
function mockCredential(overrides: Record<string, unknown> = {}) {
  mockGetCredentialActorContext.mockResolvedValue({
    credential: {
      id: 'cred-1',
      workspaceId: 'ws-1',
      type: 'service_account',
      providerId: 'google-service-account',
      displayName: OLD_EMAIL,
      ...overrides,
    },
    hasWorkspaceAccess: true,
    isAdmin: true,
  })
}

/** Queues the stored (pre-rotation) secret blob for the orchestration's read. */
function mockStoredBlob(blob: unknown) {
  queueTableRows(schemaMock.credential, [{ key: 'stored-cipher' }])
  mockDecryptSecret.mockResolvedValue({ decrypted: JSON.stringify(blob) })
}

/**
 * The `set(...)` payload of the credential UPDATE — always the first mutation,
 * ahead of the Slack bot-user-id propagation to webhooks.
 */
function updatePayload(): Record<string, unknown> {
  const call = dbChainMockFns.set.mock.calls[0]
  return (call?.[0] ?? {}) as Record<string, unknown>
}

/** The metadata recorded on the CREDENTIAL_UPDATED audit entry. */
function auditMetadata(): Record<string, unknown> {
  const call = mockRecordAudit.mock.calls.at(-1)
  return ((call?.[0] as { metadata?: Record<string, unknown> })?.metadata ?? {}) as Record<
    string,
    unknown
  >
}

describe('performUpdateCredential — service-account secret rotation', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockIsClientCredentialAccountProviderId.mockReturnValue(false)
    mockGetClientCredentialAccountDescriptor.mockReturnValue(undefined)
    mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
      providerId: 'google-service-account',
      encryptedServiceAccountKey: 'new-cipher',
      displayName: NEW_EMAIL,
      auditMetadata: { principalKind: 'user', principalId: NEW_EMAIL },
    })
  })

  it('re-labels a Google credential whose name is still the previous key identity', async () => {
    mockCredential()
    mockStoredBlob({ type: 'service_account', client_email: OLD_EMAIL })

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      serviceAccountJson: NEW_GOOGLE_KEY,
    })

    expect(result.success).toBe(true)
    expect(updatePayload().displayName).toBe(NEW_EMAIL)
    expect(updatePayload().encryptedServiceAccountKey).toBe('new-cipher')
    expect(result.updatedFields).toContain('displayName')
    expect(result.previousDisplayName).toBe(OLD_EMAIL)
  })

  it('surfaces an unavailable egress route instead of an internal failure', async () => {
    mockCredential()
    mockStoredBlob({ type: 'service_account', client_email: OLD_EMAIL })
    mockVerifyAndBuildServiceAccountSecret.mockRejectedValueOnce(
      new OutboundRoutingError('GATEWAY_UNAVAILABLE')
    )

    await expect(
      performUpdateCredential({
        credentialId: 'cred-1',
        userId: 'user-1',
        serviceAccountJson: NEW_GOOGLE_KEY,
      })
    ).rejects.toBeInstanceOf(OutboundRoutingError)
    expect(dbChainMockFns.set).not.toHaveBeenCalled()
  })

  it('requires the complete OCI tuple and treats an omitted passphrase as clearing it', async () => {
    mockCredential({
      providerId: 'oci-api-key-service-account',
      displayName: 'OCI production signer',
    })
    mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
      providerId: 'oci-api-key-service-account',
      encryptedServiceAccountKey: 'new-oci-cipher',
      displayName: 'ocid1.user.oc1..replacement',
      auditMetadata: {
        principalKind: 'user',
        principalId: 'ocid1.user.oc1..replacement',
      },
      principal: { kind: 'user', id: 'ocid1.user.oc1..replacement' },
    })

    const { ServiceAccountSecretError } = await import('@/lib/credentials/service-account-secret')
    mockVerifyAndBuildServiceAccountSecret.mockRejectedValueOnce(
      new ServiceAccountSecretError(
        'tenancyOcid, userOcid, fingerprint, privateKey, and region are required for OCI API-key credentials'
      )
    )

    const incomplete = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      privateKey: 'replacement-key',
    })
    expect(incomplete).toMatchObject({
      success: false,
      errorCode: 'validation',
      error: expect.stringContaining('tenancyOcid, userOcid, fingerprint, privateKey, and region'),
    })
    expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenCalledWith(
      'oci-api-key-service-account',
      expect.objectContaining({ privateKey: 'replacement-key' })
    )

    const complete = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      tenancyOcid: 'ocid1.tenancy.oc1..tenant',
      userOcid: 'ocid1.user.oc1..replacement',
      fingerprint: '00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff',
      privateKey: 'replacement-key',
      region: 'us-ashburn-1',
    })
    expect(complete.success).toBe(true)
    expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenLastCalledWith(
      'oci-api-key-service-account',
      expect.objectContaining({
        tenancyOcid: 'ocid1.tenancy.oc1..tenant',
        userOcid: 'ocid1.user.oc1..replacement',
        fingerprint: '00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff',
        privateKey: 'replacement-key',
        privateKeyPassphrase: undefined,
        region: 'us-ashburn-1',
      })
    )
    expect(updatePayload().encryptedServiceAccountKey).toBe('new-oci-cipher')
  })

  it.each([
    ['invalid_credentials', 'invalid_credentials', 'OCI API-key credential could not be verified'],
    [
      'service_unavailable',
      'provider_unavailable',
      'OCI is temporarily unavailable for credential verification',
    ],
    [
      'invalid_response',
      'provider_unavailable',
      'OCI is temporarily unavailable for credential verification',
    ],
  ] as const)(
    'maps OCI %s rotation failures without changing generic service-account errors',
    async (code, providerErrorCode, message) => {
      mockCredential({ providerId: 'oci-api-key-service-account' })
      const { OciCredentialVerificationError } =
        await import('@/lib/credentials/oci-api-key-service-account.server')
      mockVerifyAndBuildServiceAccountSecret.mockRejectedValue(
        new OciCredentialVerificationError(code)
      )

      const result = await performUpdateCredential({
        credentialId: 'cred-1',
        userId: 'user-1',
        tenancyOcid: 'ocid1.tenancy.oc1..tenant',
        userOcid: 'ocid1.user.oc1..replacement',
        fingerprint: '00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff',
        privateKey: 'replacement-key',
        region: 'us-ashburn-1',
      })

      expect(result).toMatchObject({
        success: false,
        errorCode: 'validation',
        error: message,
        providerErrorCode,
      })
      expect(dbChainMockFns.update).not.toHaveBeenCalled()
    }
  )

  it('keeps a label the user typed instead of the derived identity', async () => {
    mockCredential({ displayName: 'Prod billing exporter' })
    mockStoredBlob({ type: 'service_account', client_email: OLD_EMAIL })

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      serviceAccountJson: NEW_GOOGLE_KEY,
    })

    expect(result.success).toBe(true)
    expect(updatePayload()).not.toHaveProperty('displayName')
    expect(result.updatedFields).not.toContain('displayName')
  })

  it('preserves the saved Atlassian product on reconnect', async () => {
    mockCredential({ providerId: 'atlassian-service-account', displayName: 'Fixture Atlassian' })
    mockStoredBlob({ type: 'atlassian_service_account', atlassianProduct: 'confluence' })
    await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      apiToken: 'new-token',
      domain: 'acme.atlassian.net',
    })
    expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenCalledWith(
      'atlassian-service-account',
      expect.objectContaining({ atlassianProduct: 'confluence' })
    )
  })

  it.each([
    [
      'shopify-service-account',
      {
        type: 'token_service_account',
        providerId: 'shopify-service-account',
        authMethod: 'client_credentials',
      },
      { domain: 'acme.myshopify.com' },
    ],
    [
      'atlassian-service-account',
      { type: 'atlassian_service_account', authMethod: 'client_credentials' },
      { domain: 'acme.atlassian.net' },
    ],
  ])(
    'keeps a %s credential on client credentials when a reconnect sends only a new secret',
    async (providerId, storedBlob, extraFields) => {
      mockCredential({ providerId, displayName: 'Fixture' })
      mockStoredBlob(storedBlob)

      await performUpdateCredential({
        credentialId: 'cred-1',
        userId: 'user-1',
        clientId: 'cid',
        clientSecret: 'rotated-secret',
        ...extraFields,
      })

      expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenCalledWith(
        providerId,
        expect.objectContaining({
          authMethod: 'client_credentials',
          clientSecret: 'rotated-secret',
        })
      )
    }
  )

  it('switches a client-credentials credential to a pasted token when the reconnect sends one', async () => {
    mockCredential({ providerId: 'shopify-service-account', displayName: 'Fixture' })
    mockStoredBlob({
      type: 'token_service_account',
      providerId: 'shopify-service-account',
      authMethod: 'client_credentials',
    })

    await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      apiToken: 'shpat_new',
      domain: 'acme.myshopify.com',
    })

    expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenCalledWith(
      'shopify-service-account',
      expect.objectContaining({ apiToken: 'shpat_new', authMethod: undefined })
    )
  })

  it('carries the stored dataCenter forward for a client-credential reconnect', async () => {
    mockCredential({ providerId: 'zoho-desk-service-account', displayName: 'Acme Desk' })
    mockIsClientCredentialAccountProviderId.mockReturnValue(true)
    mockStoredBlob({ type: 'client_credential_account', dataCenter: 'eu' })
    mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
      providerId: 'zoho-desk-service-account',
      encryptedServiceAccountKey: 'new-cipher',
      displayName: 'Acme Desk',
      auditMetadata: { zohoOrgId: 'org-1' },
    })

    await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      clientId: 'cid',
      clientSecret: 'csec',
      orgId: 'org-1',
    })

    expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenCalledWith(
      'zoho-desk-service-account',
      expect.objectContaining({ dataCenter: 'eu' })
    )
  })

  it.each([
    { domain: undefined, expected: 'eu' },
    { domain: '  ', expected: 'eu' },
    { domain: 'federal', expected: 'federal' },
  ])(
    'sends region $expected when a token credential stored on eu is reconnected with $domain',
    async ({ domain, expected }) => {
      mockCredential({ providerId: 'launchdarkly-service-account', displayName: 'Flags (eu)' })
      mockStoredBlob({
        type: 'token_service_account',
        providerId: 'launchdarkly-service-account',
        apiToken: 'old-token',
        domain: 'eu',
      })
      mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
        providerId: 'launchdarkly-service-account',
        encryptedServiceAccountKey: 'new-cipher',
        displayName: `LaunchDarkly (${expected})`,
        auditMetadata: {},
      })

      await performUpdateCredential({
        credentialId: 'cred-1',
        userId: 'user-1',
        apiToken: 'new-token',
        ...(domain === undefined ? {} : { domain }),
      })

      expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenCalledWith(
        'launchdarkly-service-account',
        expect.objectContaining({ apiToken: 'new-token', domain: expected })
      )
    }
  )

  it('fails the reconnect when the stored secret cannot be decrypted', async () => {
    mockCredential()
    queueTableRows(schemaMock.credential, [{ key: 'stored-cipher' }])
    mockDecryptSecret.mockRejectedValue(new Error('decrypt failed'))

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      serviceAccountJson: NEW_GOOGLE_KEY,
    })

    expect(result).toMatchObject({ success: false, errorCode: 'internal' })
    expect(mockVerifyAndBuildServiceAccountSecret).not.toHaveBeenCalled()
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('carries the stored auth method and username forward on a key rotation', async () => {
    // Rotating a Salesforce JWT key resubmits only the key. Losing the stored
    // grant would silently mint the credential as client credentials instead.
    mockCredential({ providerId: 'salesforce-service-account', displayName: 'SF integration' })
    mockIsClientCredentialAccountProviderId.mockReturnValue(true)
    mockGetClientCredentialAccountDescriptor.mockReturnValue({
      defaultAuthMethod: 'client_credentials',
      fields: [],
    } as never)
    mockStoredBlob({
      type: 'client_credential_account',
      authMethod: 'jwt_bearer',
      username: 'integration.user@acme.com',
    })
    mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
      providerId: 'salesforce-service-account',
      encryptedServiceAccountKey: 'new-cipher',
      displayName: 'SF integration',
      auditMetadata: {},
    })

    await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      clientId: 'cid',
      orgId: 'acme.my.salesforce.com',
      privateKey: '-----BEGIN PRIVATE KEY-----rotated',
    })

    expect(mockVerifyAndBuildServiceAccountSecret).toHaveBeenCalledWith(
      'salesforce-service-account',
      expect.objectContaining({
        authMethod: 'jwt_bearer',
        username: 'integration.user@acme.com',
        privateKey: '-----BEGIN PRIVATE KEY-----rotated',
      })
    )
  })

  it('surfaces a rebuild failure as a validation error and writes nothing', async () => {
    mockCredential()
    mockStoredBlob({ type: 'service_account', client_email: OLD_EMAIL })
    const { ServiceAccountSecretError } = await import('@/lib/credentials/service-account-secret')
    mockVerifyAndBuildServiceAccountSecret.mockRejectedValue(
      new ServiceAccountSecretError('Invalid service account JSON')
    )

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      serviceAccountJson: '{}',
    })

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(result).not.toHaveProperty('providerErrorCode')
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
    expect(mockRecordAudit).not.toHaveBeenCalled()
  })

  it('reports a refused keyless rebuild with its stable code', async () => {
    mockCredential()
    mockStoredBlob({ type: 'service_account', client_email: OLD_EMAIL })
    const { WorkloadIdentityNotConfiguredError } =
      await import('@/lib/credentials/workload-identity/subject')
    const refusal = new WorkloadIdentityNotConfiguredError()
    mockVerifyAndBuildServiceAccountSecret.mockRejectedValue(refusal)

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      serviceAccountJson: '{}',
    })

    expect(result).toMatchObject({
      success: false,
      errorCode: 'validation',
      keylessRefusal: refusal,
    })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('reports a reconnect onto a subject another credential holds with the create code', async () => {
    mockCredential()
    mockStoredBlob({ type: 'google_workload_identity_v1', config: { subject: 'sim:old' } })
    mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
      providerId: 'google-service-account',
      encryptedServiceAccountKey: 'rotated-cipher',
      displayName: OLD_EMAIL,
      auditMetadata: {},
      principal: null,
    })
    const { WorkloadIdentitySubjectError } =
      await import('@/lib/credentials/workload-identity/subject')
    const refusal = new WorkloadIdentitySubjectError(
      'Another credential already uses this trust setup.',
      'WORKLOAD_IDENTITY_SUBJECT_IN_USE'
    )
    mockAssertReconnectedSubjectUnclaimed.mockRejectedValueOnce(refusal)

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      serviceAccountJson: '{"authType":"workload_identity"}',
    })

    expect(result).toMatchObject({
      success: false,
      errorCode: 'conflict',
      keylessRefusal: refusal,
    })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('conceals managed OAuth credentials from the ordinary update path', async () => {
    mockCredential({ type: 'managed_oauth' })

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      description: 'should not update',
    })

    expect(result).toMatchObject({ success: false, errorCode: 'not_found' })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })
})

describe('performUpdateCredential — type-scoped fields', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockIsClientCredentialAccountProviderId.mockReturnValue(false)
    mockGetClientCredentialAccountDescriptor.mockReturnValue(undefined)
  })

  /**
   * Only a service-account credential has a secret blob to rotate into; a secret
   * sent for any other type used to be silently discarded behind a 200.
   */
  it('rejects a secret sent for an oauth credential rather than dropping it', async () => {
    mockCredential({ type: 'oauth', providerId: 'google' })

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      displayName: 'Renamed',
      apiToken: 'token-that-would-vanish',
    })

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(result.success ? '' : result.error).toMatch(/apiToken/)
    expect(dbChainMockFns.set).not.toHaveBeenCalled()
    expect(mockVerifyAndBuildServiceAccountSecret).not.toHaveBeenCalled()
  })

  it('applies the flag to a workspace secret and invalidates its environment cache', async () => {
    mockCredential({ type: 'env_workspace', envKey: 'STRIPE_API_KEY', providerId: null })
    credentialsAccessMockFns.mockLockCredentialForAdminWrite.mockResolvedValue('admin')

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      unredacted: true,
    })

    expect(result.success).toBe(true)
    expect(updatePayload().unredacted).toBe(true)
    expect(result.updatedFields).toContain('unredacted')
    expect(auditMetadata().unredacted).toBe(true)
    expect(environmentUtilsMockFns.mockInvalidateEffectiveDecryptedEnvCache).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
    })
  })

  it('rejects the unredacted flag on a non-workspace secret instead of writing dead data', async () => {
    mockCredential({ type: 'env_personal', envKey: 'MY_KEY' })

    const result = await performUpdateCredential({
      credentialId: 'cred-1',
      userId: 'user-1',
      unredacted: true,
    })

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })
})

describe('createServiceAccountCredential', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it.each([
    [
      'invalid_credentials',
      'invalid_credentials',
      false,
      'OCI API-key credential could not be verified',
    ],
    [
      'service_unavailable',
      'provider_unavailable',
      true,
      'OCI is temporarily unavailable for credential verification',
    ],
    [
      'invalid_response',
      'provider_unavailable',
      true,
      'OCI is temporarily unavailable for credential verification',
    ],
  ] as const)(
    'maps OCI %s creation failures through the existing provider result contract',
    async (code, providerErrorCode, providerUnavailable, message) => {
      const { OciCredentialVerificationError } =
        await import('@/lib/credentials/oci-api-key-service-account.server')
      mockVerifyAndBuildServiceAccountSecret.mockRejectedValue(
        new OciCredentialVerificationError(code)
      )

      const result = await createServiceAccountCredential({
        workspaceId: 'workspace-1',
        userId: 'user-1',
        providerId: 'oci-api-key-service-account',
        displayName: 'OCI signer',
        tenancyOcid: 'ocid1.tenancy.oc1..tenant',
        userOcid: 'ocid1.user.oc1..principal',
        fingerprint: '00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff',
        privateKey: 'provider-secret-key',
        region: 'us-ashburn-1',
      })

      expect(result).toMatchObject({
        success: false,
        errorCode: 'validation',
        error: message,
        providerErrorCode,
        providerUnavailable,
      })
      expect(JSON.stringify(result)).not.toContain('provider-secret-key')
      expect(dbChainMockFns.insert).not.toHaveBeenCalled()
    }
  )

  it('surfaces an unavailable egress route instead of an internal failure', async () => {
    mockVerifyAndBuildServiceAccountSecret.mockRejectedValueOnce(
      new OutboundRoutingError('GATEWAY_UNAVAILABLE')
    )

    await expect(
      createServiceAccountCredential({
        workspaceId: 'workspace-1',
        userId: 'user-1',
        providerId: 'google-service-account',
        displayName: 'Google signer',
        serviceAccountJson: NEW_GOOGLE_KEY,
      })
    ).rejects.toBeInstanceOf(OutboundRoutingError)
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })

  it('rejects an existing service-account source instead of discarding the submitted secret', async () => {
    mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
      providerId: 'zoom-service-account',
      encryptedServiceAccountKey: 'new-cipher',
      displayName: 'Production Zoom',
      auditMetadata: {},
      principal: { kind: 'tenant', id: 'account-1' },
    })
    queueTableRows(schemaMock.credential, [
      {
        id: 'credential-1',
        workspaceId: 'workspace-1',
        type: 'service_account',
        providerId: 'zoom-service-account',
        displayName: 'Production Zoom',
        encryptedServiceAccountKey: 'old-cipher',
      },
    ])
    mockDecryptSecret
      .mockResolvedValueOnce({ decrypted: 'stored-secret' })
      .mockResolvedValueOnce({ decrypted: 'rotated-secret' })
    mockGetCredentialActorContext.mockResolvedValue({ member: { role: 'admin' }, isAdmin: true })

    const result = await createServiceAccountCredential({
      workspaceId: 'workspace-1',
      userId: 'user-1',
      providerId: 'zoom-service-account',
      displayName: 'Production Zoom',
      clientId: 'client-id',
      clientSecret: 'rotated-client-secret',
      orgId: 'account-1',
    })

    expect(result).toMatchObject({
      success: false,
      errorCode: 'conflict',
      providerErrorCode: 'duplicate_display_name',
    })
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
    expect(mockGetCredentialActorContext).toHaveBeenCalledWith('credential-1', 'user-1', {})
  })

  it('carries a refused keyless credential’s code into the create result', async () => {
    const { WorkloadIdentitySubjectError } =
      await import('@/lib/credentials/workload-identity/subject')
    const refusal = new WorkloadIdentitySubjectError(
      'This trust setup has expired.',
      'WORKLOAD_IDENTITY_PROOF_EXPIRED'
    )
    mockVerifyAndBuildServiceAccountSecret.mockRejectedValue(refusal)

    const result = await createServiceAccountCredential({
      workspaceId: 'workspace-1',
      userId: 'user-1',
      providerId: 'aws-service-account',
      displayName: 'AWS (keyless)',
      serviceAccountJson: '{"authType":"oidc_role"}',
    })

    expect(result).toMatchObject({
      success: false,
      errorCode: 'validation',
      keylessRefusal: refusal,
    })
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })

  it('returns an accessible credential for an exact non-token secret replay', async () => {
    const existingCredential = {
      id: 'credential-1',
      workspaceId: 'workspace-1',
      type: 'service_account',
      providerId: 'zoom-service-account',
      displayName: 'Production Zoom',
      encryptedServiceAccountKey: 'stored-cipher',
    }
    mockVerifyAndBuildServiceAccountSecret.mockResolvedValue({
      providerId: 'zoom-service-account',
      encryptedServiceAccountKey: 'replay-cipher',
      displayName: 'Production Zoom',
      auditMetadata: {},
      principal: { kind: 'tenant', id: 'account-1' },
    })
    queueTableRows(schemaMock.credential, [existingCredential])
    mockDecryptSecret.mockResolvedValue({ decrypted: 'same-secret' })
    mockGetCredentialActorContext.mockResolvedValue({ member: { role: 'admin' }, isAdmin: true })

    const result = await createServiceAccountCredential({
      workspaceId: 'workspace-1',
      userId: 'user-1',
      providerId: 'zoom-service-account',
      displayName: 'Production Zoom',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      orgId: 'account-1',
    })

    expect(result).toMatchObject({
      success: true,
      credential: existingCredential,
      created: false,
    })
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })
})

describe('deleteCredentialRecord', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('rejects deleting a custom Slack bot used by an active Credential Group', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([{ id: 'group-1' }])

    await expect(
      deleteCredentialRecord({
        credential: {
          id: 'cred-1',
          workspaceId: 'ws-1',
          type: 'service_account',
          providerId: 'slack-custom-bot',
        } as never,
        reason: 'user_delete',
      })
    ).rejects.toMatchObject({
      code: 'conflict',
      message: 'Remove this custom Slack bot from its Credential Groups before deleting it.',
    })
    expect(mockDeleteConnectionCredential).not.toHaveBeenCalled()
  })

  /**
   * The whole variables map is read, edited and written back here, so a
   * concurrent secret write is lost unless this holds the same advisory lock
   * every other writer of that map takes.
   */
  it('removes a workspace env value under the map lock, with the row', async () => {
    await deleteCredentialRecord({
      credential: {
        id: 'cred-1',
        workspaceId: 'ws-1',
        type: 'env_workspace',
        envKey: 'STRIPE_API_KEY',
        providerId: null,
      } as never,
      reason: 'user_delete',
    })

    expect(dbChainMockFns.transaction).toHaveBeenCalled()
    const locked = dbChainMockFns.execute.mock.calls.some(([statement]) => {
      const { sql, params } = (
        statement as { toSQL: () => { sql: string; params: unknown[] } }
      ).toSQL()
      return sql.includes('pg_advisory_xact_lock') && params.includes('ws-1')
    })
    expect(locked).toBe(true)
    // Passed the transaction, so the row cannot outlive the value it describes.
    expect(mockDeleteWorkspaceEnvCredentials).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-1', removedKeys: ['STRIPE_API_KEY'] })
    )
    expect(mockDeleteWorkspaceEnvCredentials.mock.calls[0][0].executor).toBeDefined()
  })

  it('removes a personal env value under the map lock', async () => {
    await deleteCredentialRecord({
      credential: {
        id: 'cred-1',
        workspaceId: 'ws-1',
        type: 'env_personal',
        envKey: 'MY_KEY',
        envOwnerUserId: 'user-1',
        providerId: null,
      } as never,
      reason: 'user_delete',
    })

    expect(dbChainMockFns.transaction).toHaveBeenCalled()
    const locked = dbChainMockFns.execute.mock.calls.some(([statement]) => {
      const { sql, params } = (
        statement as { toSQL: () => { sql: string; params: unknown[] } }
      ).toSQL()
      return sql.includes('pg_advisory_xact_lock') && params.includes('user-1')
    })
    expect(locked).toBe(true)
    /**
     * Targeted, not a reconcile against a key list: a list read before the
     * prune can miss a secret added since, and prune that secret's mirror
     * while its value survives.
     */
    expect(mockDeletePersonalEnvCredentialForUser).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', envKey: 'MY_KEY' })
    )
    expect(mockDeletePersonalEnvCredentialForUser.mock.calls[0][0].executor).toBeDefined()
  })

  it('revokes the backing OAuth grant of a deleted oauth credential', async () => {
    mockDeleteConnectionCredential.mockResolvedValueOnce(true)

    const deleted = await deleteCredentialRecord({
      credential: {
        id: 'cred-1',
        workspaceId: 'ws-1',
        type: 'oauth',
        providerId: 'google-email',
        accountId: 'acct-1',
      } as never,
      reason: 'user_delete',
    })

    expect(deleted).toBe(true)
    expect(mockDeleteOrphanedOAuthAccount).toHaveBeenCalledWith('acct-1')
  })
})

describe('statusForCredentialOrchestrationError', () => {
  /**
   * `PROVIDER_OUTAGE_CODES` twelve lines above it already says both outage
   * families "must map to 503, not 400"; this returned 502, so the shared
   * status helper disagreed with its own neighbouring contract.
   */
  it('maps a provider outage to 503, matching the outage-code contract', () => {
    expect(statusForCredentialOrchestrationError(undefined, { providerUnavailable: true })).toBe(
      503
    )
    expect(statusForCredentialOrchestrationError('validation', { providerUnavailable: true })).toBe(
      503
    )
  })
})
