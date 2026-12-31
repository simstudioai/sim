/**
 * Where providers' sessions may go, with nothing else imported, so Sim's CSP builder can share it
 * before its own path aliases exist.
 */

/**
 * An AWS Region in the partitions under `amazonaws.com`, commercial or GovCloud: `us-east-1`,
 * `us-gov-west-1`. China (`cn-*`, under `amazonaws.com.cn`) and the isolated partitions use other
 * domains, as the S3 connector's pattern also says.
 */
export const AWS_REGION_PATTERN = /^(?!cn-)[a-z]{2}(-gov)?-[a-z]+-\d+$/

/** The port Amazon Transcribe streams on over WebSocket. */
export const TRANSCRIBE_STREAMING_PORT = 8443

/**
 * Amazon Transcribe streaming's hostname in a Region, GovCloud included; null when the Region is
 * no Region name, since it becomes part of a host a client is allowed to reach.
 */
export function transcribeStreamingHost(region: string): string | null {
  return AWS_REGION_PATTERN.test(region) ? `transcribestreaming.${region}.amazonaws.com` : null
}
