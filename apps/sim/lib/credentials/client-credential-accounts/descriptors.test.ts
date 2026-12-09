import { describe, expect, it } from 'vitest'
import {
  getClientCredentialAccountDescriptor,
  normalizeNetSuiteSuiteTalkOrigin,
  normalizeOracleFusionApplicationOrigin,
  partitionClientCredentialFields,
  resolveClientCredentialAuthMethod,
  resolveSalesforceAuthMethod,
  SALESFORCE_SERVICE_ACCOUNT_PROVIDER_ID,
} from '@/lib/credentials/client-credential-accounts/descriptors'

const salesforce = getClientCredentialAccountDescriptor(SALESFORCE_SERVICE_ACCOUNT_PROVIDER_ID)!

const ids = (fields: { id: string }[]) => fields.map((field) => field.id)

describe('partitionClientCredentialFields', () => {
  describe('Salesforce, which offers two grants', () => {
    it.each([
      ['absent', undefined],
      ['unrecognized', 'totally-made-up'],
    ])('falls back to the default grant when the method is %s', (_label, authMethod) => {
      // Credentials created before the JWT branch existed carry no `authMethod`,
      // so the fallback is what keeps them minting as they always did.
      const { required } = partitionClientCredentialFields(salesforce, authMethod)
      expect(ids(required)).toContain('clientSecret')
      expect(ids(required)).not.toContain('privateKey')
    })
  })
})

describe('normalizeNetSuiteSuiteTalkOrigin', () => {
  it('normalizes an account-specific HTTPS Company URL', () => {
    expect(
      normalizeNetSuiteSuiteTalkOrigin(' https://1234567-SB1.suitetalk.api.netsuite.com/ ')
    ).toBe('https://1234567-sb1.suitetalk.api.netsuite.com')
  })

  it.each([
    'http://1234567.suitetalk.api.netsuite.com',
    'https://1234567.suitetalk.api.netsuite.com/services/rest/record/v1',
    'https://1234567.suitetalk.api.netsuite.com.evil.example',
    'https://user@1234567.suitetalk.api.netsuite.com',
  ])('rejects the non-authoritative SuiteTalk URL %j', (value) => {
    expect(normalizeNetSuiteSuiteTalkOrigin(value)).toBeUndefined()
  })
})

describe('normalizeOracleFusionApplicationOrigin', () => {
  it.each([
    [' https://VISION.fa.us2.oraclecloud.com/ ', 'https://vision.fa.us2.oraclecloud.com'],
    ['https://acme-prod.fa.ocs.oraclecloud.com', 'https://acme-prod.fa.ocs.oraclecloud.com'],
    [
      'https://pod.fa.eu-frankfurt-1.oraclecloud.com',
      'https://pod.fa.eu-frankfurt-1.oraclecloud.com',
    ],
  ])('normalizes the supported application origin %j', (value, expected) => {
    expect(normalizeOracleFusionApplicationOrigin(value)).toBe(expected)
  })

  it.each([
    'http://vision.fa.us2.oraclecloud.com',
    'https://vision.fa.us2.oraclecloud.com/path',
    'https://vision.fa.us2.oraclecloud.com/path/..',
    'https://vision.fa.us2.oraclecloud.com/./',
    'https://vision.fa.us2.oraclecloud.com/%2e%2e/',
    'https://vision.fa.us2.oraclecloud.com:443',
    'https://vision.fa.us2.oraclecloud.com:8443',
    'https://user@vision.fa.us2.oraclecloud.com',
    'https://user:password@vision.fa.us2.oraclecloud.com',
    'https://vision.fa.us2.oraclecloud.com?tenant=other',
    'https://vision.fa.us2.oraclecloud.com#fragment',
    'https://vision.fa.us2.oraclecloud.com.evil.example',
    'https://vision.fa.us2.oraclecloud.co',
    'https://fusion.example.com',
    'https://fa.us2.oraclecloud.com',
    'https://-vision.fa.us2.oraclecloud.com',
    'https://vision.fa.-us2.oraclecloud.com',
  ])('rejects the noncanonical Fusion Applications URL %j', (value) => {
    expect(normalizeOracleFusionApplicationOrigin(value)).toBeUndefined()
  })
})

describe('resolveSalesforceAuthMethod', () => {
  it('agrees with the descriptor-driven resolver the create path uses', () => {
    // The minter holds only the raw stored value; if these two ever disagreed a
    // credential would validate under one grant and mint under the other.
    for (const value of [undefined, '', 'client_credentials', 'jwt_bearer', 'garbage']) {
      expect(resolveSalesforceAuthMethod(value)).toBe(
        resolveClientCredentialAuthMethod(salesforce, value)
      )
    }
  })
})
