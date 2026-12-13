import { redisUrlNeedsTlsServername } from '@sim/deployment-config/env-capabilities'

/**
 * Socket options a Redis client needs for `url`: when it reaches an IP address over `rediss://`,
 * TLS with `servername` (`REDIS_TLS_SERVERNAME`, required then and checked at startup), as the
 * app does. Certificate hostname verification cannot match an IP.
 */
export function redisTlsSocketOptions(
  url: string,
  servername: string | undefined
): { tls: true; servername: string } | undefined {
  if (!servername || !redisUrlNeedsTlsServername(url)) return undefined
  return { tls: true, servername }
}
