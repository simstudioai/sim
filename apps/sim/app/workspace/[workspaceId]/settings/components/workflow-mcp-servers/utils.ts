/** What the Access switch's current value means for a client calling the server. */
export function workflowMcpAccessHint(isPublic: boolean): string {
  return isPublic
    ? 'Anyone with the URL can call this server without authentication'
    : 'Clients sign in with OAuth, or send a Sim API key in the X-API-Key header'
}
