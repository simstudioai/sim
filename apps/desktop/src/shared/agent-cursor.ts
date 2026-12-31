/** Where the agent's cursor goes in its window, in DIPs, or null to fade out. */
export type AgentCursorTarget = { x: number; y: number; press: boolean } | null

export const AGENT_CURSOR_CHANNEL = 'agent-cursor:target'
/** How long the page takes to fade the cursor out. */
export const AGENT_CURSOR_FADE_MS = 200
