import type { MemberSeatClass } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'

interface AuditableSsoProvider {
  issuer: string
  domain: string
  jitProvisioningEnabled: boolean
  jitSeatClass: MemberSeatClass
  ownerApprovedAt: Date | null
  oidcConfig: string | null
  samlConfig: string | null
}

const OIDC_FIELDS = [
  'clientId',
  'authorizationEndpoint',
  'tokenEndpoint',
  'userInfoEndpoint',
  'jwksEndpoint',
  'scopes',
  'pkce',
] as const

const SAML_FIELDS = [
  'entryPoint',
  'callbackUrl',
  'audience',
  'wantAssertionsSigned',
  'signatureAlgorithm',
  'digestAlgorithm',
  'identifierFormat',
] as const

function parseConfig(stored: string): Record<string, unknown> {
  try {
    return toRecord(JSON.parse(stored))
  } catch {
    return {}
  }
}

/** The SHA-256 fingerprint of each certificate in `cert`, PEM or bare base64, as IdPs show them. */
function certificateFingerprints(cert: unknown): string[] {
  return [cert]
    .flat()
    .flatMap((value) => (toStringOrNull(value) ?? '').split('-----END CERTIFICATE-----'))
    .map((value) => value.replace(/-----BEGIN CERTIFICATE-----|\s/g, ''))
    .filter(Boolean)
    .map((encoded) => sha256Hex(Buffer.from(encoded, 'base64')))
}

/**
 * What decides who a provider signs in, as an audit entry records it: never the client secret, and
 * certificates and identity-provider metadata only by fingerprint.
 */
export function auditedSsoProvider(provider: AuditableSsoProvider): Record<string, unknown> {
  const audited: Record<string, unknown> = {
    issuer: provider.issuer,
    domain: provider.domain,
    jitProvisioningEnabled: provider.jitProvisioningEnabled,
    jitSeatClass: provider.jitSeatClass,
    ownerApproved: provider.ownerApprovedAt !== null,
  }
  if (provider.oidcConfig) {
    const config = parseConfig(provider.oidcConfig)
    for (const field of OIDC_FIELDS) audited[field] = config[field] ?? null
    audited.attributeMapping = config.mapping ?? null
  }
  if (provider.samlConfig) {
    const config = parseConfig(provider.samlConfig)
    for (const field of SAML_FIELDS) audited[field] = config[field] ?? null
    audited.attributeMapping = config.mapping ?? null
    audited.certificateFingerprints = certificateFingerprints(config.cert)
    /** Older rows hold the metadata document itself instead of wrapping it in an object. */
    const metadata =
      toStringOrNull(config.idpMetadata) ?? toStringOrNull(toRecord(config.idpMetadata).metadata)
    audited.idpMetadataFingerprint = metadata ? sha256Hex(metadata) : null
  }
  return audited
}
