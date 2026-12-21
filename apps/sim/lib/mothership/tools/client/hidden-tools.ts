// load_agent_skill and load_custom_tool are retained for historical persisted
// messages; neither is emitted any more. load_custom_tool was renamed
// load_mcp_tool once it became clear that MCP was the only catalog kind it
// could ever match.
// search_integration_tools is gateway plumbing: the discovery step is not a
// user-meaningful action, only the resolved call_integration_tool row is.
// load_skill is the same shape — the agent pulling in a reference guide before
// doing the work is a step toward the action, not the action. load_slide_layout
// is that shape again: the file agent reading a layout from the slide library
// ahead of writing the deck. memory is the agent reading and saving its own
// private notes: bookkeeping around the work. Anything that needs the user, such
// as changing shared memory, it asks in the chat itself.
/** update_plan is internal working state and has no transcript UI. */
const HIDDEN_TOOL_NAMES = new Set([
  'update_plan',
  'load_agent_skill',
  'load_custom_tool',
  'load_mcp_tool',
  'load_integration_tool',
  'load_skill',
  'load_slide_layout',
  'memory',
  'search_integration_tools',
])

export function isToolHiddenInUi(toolName: string | undefined): boolean {
  return !!toolName && HIDDEN_TOOL_NAMES.has(toolName)
}

export function getHiddenToolNames(): ReadonlySet<string> {
  return HIDDEN_TOOL_NAMES
}
