import { describe, expect, it } from 'vitest'
import { auditedSsoProvider } from '@/lib/auth/sso/application/provider-audit'

const provider = {
  issuer: 'https://idp.example.com',
  domain: 'example.com',
  jitProvisioningEnabled: true,
  jitSeatClass: 'platform' as const,
  ownerApprovedAt: new Date(0),
  oidcConfig: null,
  samlConfig: null,
}

describe('auditedSsoProvider', () => {
  it('leaves out the client secret', () => {
    const audited = auditedSsoProvider({
      ...provider,
      oidcConfig: JSON.stringify({ clientId: 'client', clientSecret: 'top-secret' }),
    })
    expect(audited.clientId).toBe('client')
    expect(JSON.stringify(audited)).not.toContain('top-secret')
  })

  it('fingerprints one certificate the same however it is encoded, and never stores it', () => {
    const encoded = Buffer.from('certificate-bytes').toString('base64')
    const pem = `-----BEGIN CERTIFICATE-----\n${encoded}\n-----END CERTIFICATE-----\n`
    const withCert = (cert: unknown) =>
      auditedSsoProvider({ ...provider, samlConfig: JSON.stringify({ cert }) })

    const audited = withCert(pem)
    expect(audited.certificateFingerprints).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)])
    expect(withCert([encoded]).certificateFingerprints).toEqual(audited.certificateFingerprints)
    expect(JSON.stringify(audited)).not.toContain(encoded)
  })

  it('fingerprints metadata the same whether it is stored bare or wrapped', () => {
    const fingerprint = (idpMetadata: unknown) =>
      auditedSsoProvider({ ...provider, samlConfig: JSON.stringify({ idpMetadata }) })
        .idpMetadataFingerprint

    expect(fingerprint('<EntityDescriptor/>')).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/))
    expect(fingerprint('<EntityDescriptor/>')).toBe(
      fingerprint({ metadata: '<EntityDescriptor/>' })
    )
  })
})
