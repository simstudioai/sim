/** Ends grants of a custom source with its sign-in service and drops their tokens. */
export const CUSTOM_MCP_DISCONNECT_EVENT = 'custom_mcp.disconnect'

export interface CustomMcpDisconnectPayload {
  serverId: string
  /** One person's connection. Absent when the source was removed, which ends all of them. */
  credentialId?: string
}
