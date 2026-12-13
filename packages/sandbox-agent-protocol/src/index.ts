/**
 * Wire protocol between Sim and `sim-sandbox-agent`, the daemon inside every self-hosted sandbox.
 * HTTP/1.1 + JSON under `/v1`, process output as NDJSON, file bodies as raw octet streams, every
 * route but `/healthz` behind an RFC 6750 bearer token.
 */
export * from './constants'
export * from './ndjson'
export * from './network-gate'
export * from './paths'
export * from './schemas'
export * from './token'
