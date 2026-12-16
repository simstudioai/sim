/**
 * The deployment's default AWS Regions, from its environment values. Pure, so Sim's CSP builder
 * shares it before its own path aliases exist.
 */

interface AwsRegionSettings {
  AWS_TRANSCRIBE_REGION?: string
  AWS_BEDROCK_REGION?: string
  AWS_REGION?: string
}

/**
 * The Region a Bedrock call goes to when the caller names none: `AWS_BEDROCK_REGION`, else
 * `AWS_REGION` when it is a GovCloud Region (GovCloud credentials cannot sign for a commercial
 * Region), else `us-east-1`.
 */
export function resolveDefaultAwsRegion(settings: AwsRegionSettings): string {
  if (settings.AWS_BEDROCK_REGION) return settings.AWS_BEDROCK_REGION
  return settings.AWS_REGION?.startsWith('us-gov-') ? settings.AWS_REGION : 'us-east-1'
}

/**
 * The Region Amazon Transcribe streaming runs in: `AWS_TRANSCRIBE_REGION`, else the default
 * Bedrock Region, which the same credentials sign for. Unchecked: the host built from it is.
 */
export function resolveTranscribeRegion(settings: AwsRegionSettings): string {
  return settings.AWS_TRANSCRIBE_REGION || resolveDefaultAwsRegion(settings)
}
