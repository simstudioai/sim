// AUTO-GENERATED FILE. DO NOT EDIT.
// Generated from the Mothership worker packages/contracts/tool-catalog-v1.json with Sim-owned Assistant input contracts
//

export interface ToolCatalogEntry {
  capabilities?: unknown
  clientExecutable?: boolean
  description?:
    | 'Create a workspace in the conversation’s organization under the current user’s workspace-creation policy. Returns its ID for subsequent explicitly workspace-scoped commands. Includes a starter workflow unless skipDefaultWorkflow is true.'
    | 'Create and run the selected workspace’s workflow tests. create takes a name, a one-line title for the concern, and an optional description, and returns tests/<name>.test.js; write the cases into that file with the file tools. A test file is plain vitest: import { describe, it, expect, vi } from "vitest" and { runWorkflow, mockBlock, mockTool, spyOnBlock } from "sim:test", one top-level describe, an it per case. runWorkflow(name, input) runs a workflow and returns { output } (pass { trigger: "Trigger block name" } as a third argument when it has several triggers); mockBlock(blockName) returns a vi.fn whose value replaces that block’s output and records its inputs (data only: no cost, tokens, model, providerTiming, toolCalls or field starting with _, which the run’s trace and billing read); mockTool(toolId) or mockTool(agentBlockName, toolId) answers an Agent’s calls to that tool the same way while the model still runs, naming built-in tools by id (slack_message), MCP tools by server as mockTool({ mcp: "Server name", tool: "tool_name" }), and custom tools by title as mockTool({ customTool: "Title" }); .mockSampleOutput({ ...overrides }) on either mock makes it answer with a placeholder output shaped like the real one, with your fields merged in; a write tool call no mock answers is not sent but answered with such a placeholder, as in a dry run (a custom block no mock answers is answered whole), and a fetch a Function or Condition makes with any method but GET, HEAD or OPTIONS, or with a method-override header, gets an empty 200 response, while reads run for real; await expect(value).toMatchRubric(rubric) asks a model judge for pass or fail. Every write is checked and refused if the file does not load. run takes a version (draft while editing, deployed before shipping), waits, and returns each file’s failures with line numbers and messages. list and get report status; update changes title or description.'
    | 'Discover and configure organization Search sources. list/get return accessible sources and indexing status; providers returns available integration approvals; approve changes a provider approval when authorized; setup returns the existing connection UI for the user to complete. Put the returned setupUrl in a clickable Markdown link at the end of the reply. Setup does not mean connected or indexed. Use search_workspace and read_document to retrieve source content.'
    | 'Find who in this organization knows a topic: people ranked by what they did on matching items you can read (Jira issues assigned or reported, Confluence pages written or edited, Google Docs, Sheets and Slides owned or edited, mail they sent, meetings they organized, Slack messages, GitLab and GitHub merge and pull requests, Linear issues); a file someone only posted or uploaded counts little. Each expert comes with a score, their directory profile (with their direct manager) when they are in it, what they did by source, and up to 5 evidence items, each with its documentId, title, citationUrl, source, role and date. Only items your own access returns count. To see what an expert did, read their evidence with read_document by documentId instead of searching again. Narrow with source, a date window, department or location.'
    | 'List accessible Projects within this conversation, with visible environments and current capabilities. Follow nextCursor for more results; discovery does not grant file write access.'
    | 'List currently accessible workspaces with roles and explicit capability restrictions. Bulk results report copilotAllowed and deniedCapabilities; exact workspaceId returns the full capability map. Omitted restrictions never authorize an operation.'
    | 'List the questions you asked Sim (the Assistant, agent chats, the Slack app and Search MCP chat) in a time window, newest first, each with a link to its conversation. Defaults to the last 7 days; the window spans at most 92 days. Covers only your own conversations that still exist.'
    | 'List what you did across your connected sources in a date window, always newest first: Slack messages and Gmail mail you sent (replied when the message answers another), Google Calendar meetings you organized or accepted, Jira issues you created or that were assigned to you, Confluence pages you created or edited and comments you wrote, GitHub issues and pull requests you opened and commits you authored, GitLab issues and merge requests you opened, changed, approved or commented on and commits you pushed, Linear issues you created, Google Drive files you created or edited, and the GitHub issues and pull requests you take part in, such as by being assigned, reviewing or commenting, and the Linear issues assigned to you (involved, at the item’s last update, which may be someone else’s). Each item has a documentId for read_document. Follow nextCursor for more; a source that failed and recovers on a later page can return entries older than that page. sources reports each source: not_connected and reconnect carry the provider to connect with oauth_get_auth_link; unsupported names connected sources it does not cover; search_workspace reaches them with the filters each supports. Defaults to the last 7 days; the window spans at most 92 days. For a colleague’s activity, use search_workspace with involving.'
    | 'Look up people in this organization’s directory by name, email, title, department, or location, with query across all of them or a filter per field, which also covers cost center, division, and employee type; managerPersonId lists someone’s direct reports, and underPersonId everyone under them at any depth (add name to check whether someone is in their org). Returns each person’s title, department, location, email, start date, time zone, cost center, division, employee type, Slack user ID, manager, and direct report count. When exactly one person matches, or with a personId, returns that person with managerChain (direct manager first), directReports, and totalOrgSize, the number of people under them at every level. To count the matching people, or break them down by a field or by manager (span of control), use groupBy instead of paging through them; startedAfter and startedBefore narrow to people who started between two dates, such as new hires. With changedSince, lists directory changes instead: who joined, who is no longer in the directory, and whose details changed. Covers only this organization’s people; use search_workspace for customers, vendors, and other outside contacts. Who knows a topic: search_experts.'
    | 'Publish and edit the selected workspace’s changelog. publish takes a title, a markdown body, the changes (one line each, with the workflowId, deploymentVersionId, and chatId they came from when known), and bump: major, minor, or patch for how significant the release is, with a one-line bumpReason. The server computes the version from the workspace’s highest one; never write a version number on publish. It returns the release with its revision and changelog/<id>.md, the body file: edit the body there with the file tools, for example to add impact charts once there is data. update changes the title, bumpReason, version label, or the whole change list, and requires expectedRevision from get, list, or publish so a concurrent edit is never overwritten. A deployment ships in one release: a deploymentVersionId already in another release is rejected. list pages newest first; get returns one release with its revision and its changelog/<id>.md path.'
    | 'Read and manage account, organization, and workspace settings. list finds sections; get returns current values, updateSchema and operation names; describe returns one operation’s exact input schema; update changes narrow preferences; execute performs a listed operation; open returns the existing user setup flow. When user setup is needed, put the returned setupUrl in a clickable Markdown link at the end of the reply. Workspace resources retain their CLI commands. Account is the acting user; organization is the conversation’s organization. Every operation checks current permissions and entitlements.'
    | 'Read and save the selected workspace’s single dashboard, validated YAML over live tables. Load the create-dashboard skill for the schema. get returns content and revision, or nulls when the workspace has no dashboard yet; set with no revision creates it. Replacing an existing dashboard requires expectedRevision from get, so a concurrent edit is never overwritten. Use open_resource with type dashboard to show the result.'
  id:
    | 'apply_file_edit'
    | 'auth'
    | 'browser'
    | 'browser_batch'
    | 'browser_click'
    | 'browser_click_at'
    | 'browser_close_tab'
    | 'browser_drag'
    | 'browser_extract'
    | 'browser_fill_form'
    | 'browser_fill_saved_login'
    | 'browser_find'
    | 'browser_go_back'
    | 'browser_go_forward'
    | 'browser_hover'
    | 'browser_insert_text'
    | 'browser_list_downloads'
    | 'browser_list_sessions'
    | 'browser_list_tabs'
    | 'browser_navigate'
    | 'browser_open_tab'
    | 'browser_open_url'
    | 'browser_press_key'
    | 'browser_read_text'
    | 'browser_reload'
    | 'browser_save_download'
    | 'browser_screenshot'
    | 'browser_scroll'
    | 'browser_select_option'
    | 'browser_set_checked'
    | 'browser_snapshot'
    | 'browser_switch_tab'
    | 'browser_type'
    | 'browser_upload_file'
    | 'browser_wait_for'
    | 'browser_zoom'
    | 'call_integration_tool'
    | 'cancel_workflow_run'
    | 'changelog'
    | 'connect_slack_bot'
    | 'dashboards'
    | 'deploy'
    | 'extensions'
    | 'ffmpeg'
    | 'file'
    | 'generate_api_key'
    | 'generate_audio'
    | 'generate_image'
    | 'generate_video'
    | 'glob'
    | 'grep'
    | 'interrupt_agent'
    | 'knowledge'
    | 'list_integration_tools'
    | 'list_my_activity'
    | 'list_my_chat_history'
    | 'list_user_projects'
    | 'list_workspaces'
    | 'load_integration_tool'
    | 'load_skill'
    | 'load_slide_layout'
    | 'media'
    | 'oauth_get_auth_link'
    | 'open_resource'
    | 'platform'
    | 'prepare_file_edit'
    | 'read'
    | 'read_document'
    | 'run'
    | 'run_block'
    | 'run_code'
    | 'run_from_block'
    | 'run_function'
    | 'run_workflow'
    | 'run_workflow_until_block'
    | 'search'
    | 'search_docs'
    | 'search_experts'
    | 'search_integration_tools'
    | 'search_library_docs'
    | 'search_people'
    | 'search_sources'
    | 'search_workspace'
    | 'settings'
    | 'steer_agent'
    | 'table'
    | 'tail_agent'
    | 'terminal'
    | 'tests'
    | 'wait'
    | 'wait_agents'
    | 'web_crawl'
    | 'web_fetch'
    | 'web_scrape'
    | 'web_search'
    | 'workflow'
    | 'workspaces'
  internal?: boolean
  mode?: 'async' | 'sync'
  name?:
    | 'apply_file_edit'
    | 'auth'
    | 'browser'
    | 'browser_batch'
    | 'browser_click'
    | 'browser_click_at'
    | 'browser_close_tab'
    | 'browser_drag'
    | 'browser_extract'
    | 'browser_fill_form'
    | 'browser_fill_saved_login'
    | 'browser_find'
    | 'browser_go_back'
    | 'browser_go_forward'
    | 'browser_hover'
    | 'browser_insert_text'
    | 'browser_list_downloads'
    | 'browser_list_sessions'
    | 'browser_list_tabs'
    | 'browser_navigate'
    | 'browser_open_tab'
    | 'browser_open_url'
    | 'browser_press_key'
    | 'browser_read_text'
    | 'browser_reload'
    | 'browser_save_download'
    | 'browser_screenshot'
    | 'browser_scroll'
    | 'browser_select_option'
    | 'browser_set_checked'
    | 'browser_snapshot'
    | 'browser_switch_tab'
    | 'browser_type'
    | 'browser_upload_file'
    | 'browser_wait_for'
    | 'browser_zoom'
    | 'call_integration_tool'
    | 'cancel_workflow_run'
    | 'connect_slack_bot'
    | 'deploy'
    | 'extensions'
    | 'ffmpeg'
    | 'file'
    | 'generate_api_key'
    | 'generate_audio'
    | 'generate_image'
    | 'generate_video'
    | 'glob'
    | 'grep'
    | 'interrupt_agent'
    | 'knowledge'
    | 'list_integration_tools'
    | 'load_integration_tool'
    | 'load_skill'
    | 'load_slide_layout'
    | 'media'
    | 'oauth_get_auth_link'
    | 'open_resource'
    | 'platform'
    | 'prepare_file_edit'
    | 'read'
    | 'read_document'
    | 'run'
    | 'run_block'
    | 'run_code'
    | 'run_from_block'
    | 'run_function'
    | 'run_workflow'
    | 'run_workflow_until_block'
    | 'search'
    | 'search_docs'
    | 'search_integration_tools'
    | 'search_library_docs'
    | 'search_workspace'
    | 'steer_agent'
    | 'table'
    | 'tail_agent'
    | 'terminal'
    | 'wait'
    | 'wait_agents'
    | 'web_crawl'
    | 'web_fetch'
    | 'web_scrape'
    | 'web_search'
    | 'workflow'
  parameters: unknown
  requiredPermission?: 'admin' | 'write'
  requiresApproval?: boolean
  resultSchema?: unknown
  route: 'client' | 'go' | 'sim' | 'subagent'
  subagentId?:
    | 'agent'
    | 'auth'
    | 'browser'
    | 'deploy'
    | 'file'
    | 'knowledge'
    | 'media'
    | 'platform'
    | 'run'
    | 'search'
    | 'table'
    | 'workflow'
}

export const ApplyFileEdit: ToolCatalogEntry = {
  id: 'apply_file_edit',
  name: 'apply_file_edit',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      content: {
        type: 'string',
        description:
          'The text content to write. For append: text to append. For update: full replacement text. For patch with search_replace: the replacement text. For patch with anchored: the insert/replacement text.',
      },
    },
    required: ['content'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        description:
          'Optional operation metadata such as file id, file name, size, and content type.',
      },
      message: { type: 'string', description: 'Human-readable summary of the outcome.' },
      success: { type: 'boolean', description: 'Whether the content was applied successfully.' },
    },
    required: ['success', 'message'],
  },
  requiredPermission: 'write',
}

export const Auth: ToolCatalogEntry = {
  id: 'auth',
  name: 'auth',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      request: { description: 'What authentication/credential action is needed.', type: 'string' },
    },
    required: ['request'],
    type: 'object',
  },
  subagentId: 'auth',
  internal: true,
}

export const Browser: ToolCatalogEntry = {
  id: 'browser',
  name: 'browser',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      sessionId: {
        description:
          'Reusable session ID returned by an earlier browser call in this chat. Supply it only on a later user message that continues the same browsing objective, and at most once per user message.',
        type: 'string',
      },
      task: {
        description:
          "Optional brief scoping instruction that the conversation does not already convey. Do not restate the user's request.",
        type: 'string',
      },
      title: {
        description:
          "Required private orchestration label (3–8 words) for this Browser Agent session's stable objective. When resuming with sessionId, copy the registry title unchanged.",
        maxLength: 120,
        minLength: 1,
        type: 'string',
      },
    },
    required: ['title'],
    type: 'object',
  },
  subagentId: 'browser',
  internal: true,
}

export const BrowserBatch: ToolCatalogEntry = {
  id: 'browser_batch',
  name: 'browser_batch',
  route: 'client',
  mode: 'async',
  parameters: {
    additionalProperties: false,
    properties: {
      actions: {
        description:
          "Ordered list of 2–8 actions. Each names one action tool and gives exactly that tool's parameters in args, without observe.",
        items: {
          additionalProperties: false,
          properties: {
            args: {
              description:
                'That tool\'s own parameters, for example {"elementId": 12} for browser_click or {"key": "Enter"} for browser_press_key.',
              type: 'object',
            },
            tool: {
              description: 'The action tool to run.',
              enum: [
                'browser_click',
                'browser_click_at',
                'browser_type',
                'browser_insert_text',
                'browser_press_key',
                'browser_scroll',
                'browser_select_option',
                'browser_set_checked',
                'browser_hover',
              ],
              type: 'string',
            },
          },
          required: ['tool', 'args'],
          type: 'object',
        },
        maxItems: 8,
        minItems: 2,
        type: 'array',
      },
      observe: {
        type: 'object',
        description:
          'Observe immediately after this action in the same call. Use {} for a fresh snapshot or {query: string} for matching element refs only. Returned refs replace prior refs. A failed observation does not mean the action failed; inspect its result before retrying.',
        properties: {
          query: {
            type: 'string',
            description:
              'Case-insensitive text to find in the resulting page. Omit for the full snapshot. Maximum 4096 characters.',
          },
        },
      },
    },
    required: ['actions'],
    type: 'object',
  },
  resultSchema: {
    type: 'object',
    properties: {
      completed: { type: 'boolean', description: 'True when every action ran and succeeded.' },
      completedCount: {
        type: 'number',
        description: 'Number of actions that ran and succeeded, from the start of the list.',
      },
      error: {
        type: 'string',
        description:
          'Why the batch stopped early. Earlier actions already took effect; do not repeat them.',
      },
      results: {
        type: 'array',
        description: 'Results of the actions that ran, in order.',
        items: {
          type: 'object',
          properties: {
            index: { type: 'number' },
            result: { type: 'object', description: "The action tool's own result." },
            tool: { type: 'string' },
          },
          required: ['index', 'tool', 'result'],
        },
      },
      stoppedBy: {
        type: 'string',
        description:
          'failure when an action failed; page-change when an action changed the page and the rest were skipped.',
        enum: ['failure', 'page-change'],
      },
      stoppedIndex: {
        type: 'number',
        description:
          'Zero-based index of the first action that did not run or failed, when the batch stopped early.',
      },
    },
    required: ['completed', 'completedCount', 'results'],
  },
  clientExecutable: true,
}

export const BrowserClick: ToolCatalogEntry = {
  id: 'browser_click',
  name: 'browser_click',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      button: {
        type: 'string',
        description:
          "Mouse button: left (default), right to open a page's own context menu, or middle.",
        enum: ['left', 'right', 'middle'],
      },
      clickCount: {
        type: 'number',
        description:
          '1 = single click (default), 2 = double-click (inline editing, opening items), 3 = triple-click (select a line).',
      },
      dialog: {
        type: 'object',
        description:
          'How to answer a JavaScript alert or confirm dialog that this action opens. Without it such dialogs are dismissed (Cancel) and reported in notices. When the task requires the dialog accepted, repeat the same action with {accept: true}.',
        properties: {
          accept: { type: 'boolean', description: 'true presses OK; false presses Cancel.' },
        },
        required: ['accept'],
      },
      elementId: {
        type: 'number',
        description:
          "The element id to act on (from the current tab's most recent browser_snapshot). Treat refs as invalid across tab switches or later snapshots.",
      },
      holdMs: {
        type: 'integer',
        description:
          'Keep the button pressed this many milliseconds before releasing (0 to 10000, default 0), for press-and-hold controls. Single clicks only.',
        minimum: 0,
        maximum: 10000,
      },
      modifiers: {
        type: 'array',
        description:
          'Keys held during the click. Mod is Cmd on macOS and Control elsewhere: ["Mod"] adds or removes one item from a multi-selection, ["Shift"] selects a range.',
        items: { type: 'string', enum: ['Shift', 'Alt', 'Control', 'Meta', 'Mod'] },
      },
      observe: {
        type: 'object',
        description:
          'Observe immediately after this action in the same call. Use {} for a fresh snapshot or {query: string} for matching element refs only. Returned refs replace prior refs. A failed observation does not mean the action failed; inspect its result before retrying.',
        properties: {
          query: {
            type: 'string',
            description:
              'Case-insensitive text to find in the resulting page. Omit for the full snapshot. Maximum 4096 characters.',
          },
        },
      },
    },
    required: ['elementId'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      activation: {
        type: 'string',
        description: 'native-pointer, native-keyboard, or synthetic-pointer.',
      },
      activeTab: {
        type: 'object',
        description: 'New active tab after a tab-changing click.',
        properties: {
          tabId: { type: 'string', description: 'Stable browser tab id.' },
          url: { type: 'string', description: 'New active tab URL.' },
        },
      },
      dialogs: {
        type: 'array',
        description: 'Visible DOM dialogs remaining after the click.',
        items: { type: 'string' },
      },
      dispatched: { type: 'boolean', description: 'Whether input dispatch completed.' },
      effect: {
        type: 'object',
        description:
          'Detailed postcondition signals; generic title/DOM/scroll churn is weak evidence unless the tool documents otherwise.',
        properties: {
          dialogChanged: { type: 'boolean', description: 'The visible DOM dialog set changed.' },
          domChanged: {
            type: 'boolean',
            description: 'The DOM mutation revision changed; weak evidence on its own.',
          },
          fieldChanged: {
            type: 'boolean',
            description: 'The safely inspectable focused-field state changed.',
          },
          focusChanged: { type: 'boolean', description: 'The focused element changed.' },
          popupChanged: { type: 'boolean', description: 'The visible popup/menu set changed.' },
          scrollChanged: {
            type: 'boolean',
            description: 'A tracked scroll offset changed; weak evidence except for scroll keys.',
          },
          tabChanged: { type: 'boolean', description: 'The active browser tab changed.' },
          targetChanged: {
            type: 'boolean',
            description: "The requested target's checked/selected/expanded/open state changed.",
          },
          titleChanged: {
            type: 'boolean',
            description: 'The document title changed; weak evidence on its own.',
          },
          urlChanged: { type: 'boolean', description: 'The observed URL changed.' },
        },
      },
      effectObserved: {
        type: 'boolean',
        description:
          'Whether a URL/tab/dialog/popup/target-state change, or editable-target focus change, was observed.',
      },
      element: { type: 'string', description: 'Resolved target element kind.' },
      note: { type: 'string', description: 'Postcondition or recovery guidance.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      obstructedAfterNavigation: {
        type: 'boolean',
        description: 'Navigation/tab change occurred while a visible DOM dialog remained.',
      },
      possibleEffectObserved: {
        type: 'boolean',
        description: 'Includes weak title/DOM/scroll churn; never treat this alone as success.',
      },
      refRecovered: {
        type: 'boolean',
        description:
          'Whether a stale detached ref was safely rebound to one unique semantic match.',
      },
      trusted: {
        type: 'boolean',
        description: 'Whether Chromium trusted pointer/keyboard input was used.',
      },
    },
    required: ['dispatched'],
  },
  clientExecutable: true,
}

export const BrowserClickAt: ToolCatalogEntry = {
  id: 'browser_click_at',
  name: 'browser_click_at',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      button: {
        type: 'string',
        description:
          "Mouse button: left (default), right to open a page's own context menu, or middle.",
        enum: ['left', 'right', 'middle'],
      },
      clickCount: {
        type: 'number',
        description:
          '1 = single click (default), 2 = double-click (inline editing, opening items), 3 = triple-click (select a line).',
      },
      dialog: {
        type: 'object',
        description:
          'How to answer a JavaScript alert or confirm dialog that this action opens. Without it such dialogs are dismissed (Cancel) and reported in notices. When the task requires the dialog accepted, repeat the same action with {accept: true}.',
        properties: {
          accept: { type: 'boolean', description: 'true presses OK; false presses Cancel.' },
        },
        required: ['accept'],
      },
      holdMs: {
        type: 'integer',
        description:
          'Keep the button pressed this many milliseconds before releasing (0 to 10000, default 0), for press-and-hold controls. Single clicks only.',
        minimum: 0,
        maximum: 10000,
      },
      modifiers: {
        type: 'array',
        description:
          'Keys held during the click. Mod is Cmd on macOS and Control elsewhere: ["Mod"] adds or removes one item from a multi-selection, ["Shift"] selects a range.',
        items: { type: 'string', enum: ['Shift', 'Alt', 'Control', 'Meta', 'Mod'] },
      },
      x: {
        type: 'number',
        description:
          "X in CSS pixels within the current viewport. When read off a browser_screenshot, follow its caption's X mapping and crop origin.",
      },
      y: {
        type: 'number',
        description:
          "Y in CSS pixels within the current viewport. When read off a browser_screenshot, follow its caption's Y mapping and crop origin.",
      },
    },
    required: ['x', 'y'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      activeTab: {
        type: 'object',
        description: 'New active tab after a tab-changing click.',
        properties: {
          tabId: { type: 'string', description: 'Stable browser tab id.' },
          url: { type: 'string', description: 'New active tab URL.' },
        },
      },
      clickCount: {
        type: 'number',
        description: 'The click count that was dispatched (1, 2, or 3).',
      },
      clickedAt: {
        type: 'object',
        description: 'The CSS-pixel viewport point that was clicked.',
        properties: {
          x: { type: 'number', description: 'Clicked X in CSS viewport pixels.' },
          y: { type: 'number', description: 'Clicked Y in CSS viewport pixels.' },
        },
      },
      dialogs: {
        type: 'array',
        description: 'Visible DOM dialogs remaining after the click.',
        items: { type: 'string' },
      },
      dispatched: {
        type: 'boolean',
        description: 'Whether the native pointer click was dispatched at the point.',
      },
      effect: {
        type: 'object',
        description:
          'Detailed postcondition signals; generic title/DOM/scroll churn is weak evidence unless the tool documents otherwise.',
        properties: {
          dialogChanged: { type: 'boolean', description: 'The visible DOM dialog set changed.' },
          domChanged: {
            type: 'boolean',
            description: 'The DOM mutation revision changed; weak evidence on its own.',
          },
          fieldChanged: {
            type: 'boolean',
            description: 'The safely inspectable focused-field state changed.',
          },
          focusChanged: { type: 'boolean', description: 'The focused element changed.' },
          popupChanged: { type: 'boolean', description: 'The visible popup/menu set changed.' },
          scrollChanged: {
            type: 'boolean',
            description: 'A tracked scroll offset changed; weak evidence except for scroll keys.',
          },
          tabChanged: { type: 'boolean', description: 'The active browser tab changed.' },
          targetChanged: {
            type: 'boolean',
            description: "The requested target's checked/selected/expanded/open state changed.",
          },
          titleChanged: {
            type: 'boolean',
            description: 'The document title changed; weak evidence on its own.',
          },
          urlChanged: { type: 'boolean', description: 'The observed URL changed.' },
        },
      },
      effectObserved: {
        type: 'boolean',
        description:
          'Whether a strong page change (URL/dialog/popup/target, or focus into an editable) followed the click.',
      },
      note: {
        type: 'string',
        description: 'Caution or follow-up guidance, present when the click needs verification.',
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      possibleEffectObserved: {
        type: 'boolean',
        description: 'Whether only weaker background churn (DOM/title) was observed.',
      },
      target: {
        type: 'string',
        description:
          'What the point resolved to before the click (tag/role and accessible name) — confirm it matches the intended target.',
      },
      targetCursor: {
        type: 'string',
        description:
          "The CSS cursor at the point (e.g. 'pointer', 'text', 'crosshair') — a hint about what kind of surface was hit.",
      },
      trusted: {
        type: 'boolean',
        description:
          'True — coordinate and drag input always use the trusted Chromium pointer pipeline.',
      },
    },
    required: ['dispatched'],
  },
  clientExecutable: true,
}

export const BrowserCloseTab: ToolCatalogEntry = {
  id: 'browser_close_tab',
  name: 'browser_close_tab',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      tabId: {
        type: 'string',
        description: 'The id of the tab to close (from browser_list_tabs).',
      },
    },
    required: ['tabId'],
  },
  clientExecutable: true,
}

export const BrowserDrag: ToolCatalogEntry = {
  id: 'browser_drag',
  name: 'browser_drag',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      durationMs: {
        type: 'integer',
        description:
          'Optional total movement time in milliseconds, 0 to 10000. Use it for slow, smooth movement; the default is a brisk move.',
        minimum: 0,
        maximum: 10000,
      },
      fromElementId: {
        type: 'number',
        description: 'Drag source element id from the latest snapshot. Alternative to fromX/fromY.',
      },
      fromX: {
        type: 'number',
        description:
          'Drag source X in CSS viewport pixels (paired with fromY) when no source element id is available.',
      },
      fromY: { type: 'number', description: 'Drag source Y in CSS viewport pixels.' },
      toElementId: {
        type: 'number',
        description: 'Drop target element id from the latest snapshot. Alternative to toX/toY.',
      },
      toX: {
        type: 'number',
        description: 'Drop target X in CSS viewport pixels (paired with toY).',
      },
      toY: { type: 'number', description: 'Drop target Y in CSS viewport pixels.' },
      via: {
        type: 'array',
        description:
          'Optional viewport points in CSS pixels, at most 20, that the pointer passes through in order before the end point — to route around obstacles, sweep a surface, or trace a shape.',
        items: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' } },
          required: ['x', 'y'],
        },
        maxItems: 20,
      },
    },
  },
  resultSchema: {
    type: 'object',
    properties: {
      dialogs: {
        type: 'array',
        description: 'Visible DOM dialogs remaining after the click.',
        items: { type: 'string' },
      },
      dispatched: { type: 'boolean', description: 'Whether the full drag gesture was dispatched.' },
      effect: {
        type: 'object',
        description:
          'Detailed postcondition signals; generic title/DOM/scroll churn is weak evidence unless the tool documents otherwise.',
        properties: {
          dialogChanged: { type: 'boolean', description: 'The visible DOM dialog set changed.' },
          domChanged: {
            type: 'boolean',
            description: 'The DOM mutation revision changed; weak evidence on its own.',
          },
          fieldChanged: {
            type: 'boolean',
            description: 'The safely inspectable focused-field state changed.',
          },
          focusChanged: { type: 'boolean', description: 'The focused element changed.' },
          popupChanged: { type: 'boolean', description: 'The visible popup/menu set changed.' },
          scrollChanged: {
            type: 'boolean',
            description: 'A tracked scroll offset changed; weak evidence except for scroll keys.',
          },
          tabChanged: { type: 'boolean', description: 'The active browser tab changed.' },
          targetChanged: {
            type: 'boolean',
            description: "The requested target's checked/selected/expanded/open state changed.",
          },
          titleChanged: {
            type: 'boolean',
            description: 'The document title changed; weak evidence on its own.',
          },
          urlChanged: { type: 'boolean', description: 'The observed URL changed.' },
        },
      },
      effectObserved: {
        type: 'boolean',
        description:
          'Whether an observable page change (DOM/URL/dialog/target/scroll) followed the drag.',
      },
      from: {
        type: 'object',
        description: 'The resolved drag source.',
        properties: {
          element: { type: 'string', description: 'What that endpoint resolved to, when known.' },
          x: { type: 'number', description: 'Endpoint X in CSS viewport pixels.' },
          y: { type: 'number', description: 'Endpoint Y in CSS viewport pixels.' },
        },
      },
      nativeHtml5Drag: {
        type: 'boolean',
        description:
          'True when the page started a native HTML5 drag and it was completed as a real drag-and-drop; false for a pointer-sensor drag.',
      },
      note: {
        type: 'string',
        description:
          'Caution or follow-up guidance — e.g. verify the drop with a fresh snapshot when no effect was observed.',
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      possibleEffectObserved: {
        type: 'boolean',
        description: 'Whether only weaker background churn (DOM/title) was observed.',
      },
      to: {
        type: 'object',
        description: 'The resolved drop target.',
        properties: {
          element: { type: 'string', description: 'What that endpoint resolved to, when known.' },
          x: { type: 'number', description: 'Endpoint X in CSS viewport pixels.' },
          y: { type: 'number', description: 'Endpoint Y in CSS viewport pixels.' },
        },
      },
      trusted: {
        type: 'boolean',
        description:
          'True — coordinate and drag input always use the trusted Chromium pointer pipeline.',
      },
    },
    required: ['dispatched'],
  },
  clientExecutable: true,
}

export const BrowserExtract: ToolCatalogEntry = {
  id: 'browser_extract',
  name: 'browser_extract',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      instruction: {
        type: 'string',
        description:
          'What you intend to extract, in plain language. Echoed back unchanged; it does not filter or shape the returned text.',
      },
    },
    required: ['instruction'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      instruction: { type: 'string', description: 'The extraction instruction echoed unchanged.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      page: {
        type: 'object',
        description: 'Bounded visible page/frame text result.',
        properties: {
          framesRead: {
            type: 'number',
            description: 'Visible child frames whose text was appended.',
          },
          hiddenFrames: {
            type: 'number',
            description:
              'Eligible child frames skipped because their embedding surface was not visible.',
          },
          text: {
            type: 'string',
            description:
              'Visible text, capped across the top page and eligible visible child frames.',
          },
          title: { type: 'string', description: 'Top-page title when available.' },
          truncated: {
            type: 'boolean',
            description: 'Whether a page, frame, or combined character cap omitted text.',
          },
          unreadableFrames: {
            type: 'number',
            description: 'Eligible child frames whose text could not be read.',
          },
          url: { type: 'string', description: 'Top-page URL.' },
        },
      },
    },
  },
  clientExecutable: true,
}

export const BrowserFillForm: ToolCatalogEntry = {
  id: 'browser_fill_form',
  name: 'browser_fill_form',
  route: 'client',
  mode: 'async',
  parameters: {
    additionalProperties: false,
    properties: {
      fields: {
        description:
          "Ordered list of 1–8 fields with unique elementId refs from the current top page's latest snapshot. Supply exactly one matching value parameter per kind.",
        items: {
          properties: {
            checked: {
              description:
                'Desired state for kind=checked. A radio can only be set true; native checkboxes may be true or false.',
              type: 'boolean',
            },
            elementId: {
              description:
                "Nonnegative integer element ref from the current page's latest snapshot.",
              maximum: 9007199254740991,
              minimum: 0,
              type: 'integer',
            },
            kind: {
              description:
                'text requires text; select requires value; checked requires checked. Do not supply parameters for another kind.',
              enum: ['text', 'select', 'checked'],
              type: 'string',
            },
            text: {
              description:
                'Replacement content for kind=text, including empty to clear. At most 4096 characters. Ordinary input or textarea only.',
              maxLength: 4096,
              type: 'string',
            },
            value: {
              description:
                'Option value or visible label for kind=select. At most 4096 characters. Native single-selection dropdown only.',
              maxLength: 4096,
              type: 'string',
            },
          },
          required: ['elementId', 'kind'],
          type: 'object',
        },
        maxItems: 8,
        minItems: 1,
        type: 'array',
      },
      observe: {
        type: 'object',
        description:
          'Observe immediately after this action in the same call. Use {} for a fresh snapshot or {query: string} for matching element refs only. Returned refs replace prior refs. A failed observation does not mean the action failed; inspect its result before retrying.',
        properties: {
          query: {
            type: 'string',
            description:
              'Case-insensitive text to find in the resulting page. Omit for the full snapshot. Maximum 4096 characters.',
          },
        },
      },
    },
    required: ['fields'],
    type: 'object',
  },
  resultSchema: {
    type: 'object',
    properties: {
      completed: {
        type: 'boolean',
        description:
          'True only when every requested field passed exact verification and the page boundary stayed unchanged.',
      },
      completedCount: {
        type: 'number',
        description:
          'Number of field results whose latest readback matched the requested state. Inspect results for the individual indices.',
      },
      doNotRetry: {
        type: 'boolean',
        description:
          'True when input dispatch began: inspect partial results and a fresh snapshot before deciding on remaining work; never blindly repeat the batch.',
      },
      error: {
        type: 'string',
        description: 'Reason filling stopped; preceding fields may already have taken effect.',
      },
      note: {
        type: 'string',
        description: 'Partial-outcome recovery guidance. Form filling is not atomic.',
      },
      notices: { type: 'array', items: { type: 'string' } },
      results: {
        type: 'array',
        description:
          'Ordered field readbacks. An interrupted write may have no result; absence is not proof that input had no effect.',
        items: {
          type: 'object',
          properties: {
            checked: { type: 'boolean' },
            elementId: { type: 'number' },
            index: { type: 'number' },
            kind: { type: 'string', enum: ['text', 'select', 'checked'] },
            redacted: { type: 'boolean' },
            valueLength: { type: 'number' },
            valuePreview: {
              type: 'string',
              description:
                'Bounded normalized actual field preview, withheld for sensitive autocomplete fields; full-value equality is checked inside the page.',
            },
            verified: {
              type: 'boolean',
              description:
                'Whether the full requested value or checked state matched at the latest successful probe, not merely whether input was dispatched.',
            },
          },
          required: ['index', 'elementId', 'kind', 'verified'],
        },
      },
      stoppedIndex: {
        type: 'number',
        description: 'Zero-based field index being processed or verified when filling stopped.',
      },
    },
    required: ['completed', 'completedCount', 'results'],
  },
  clientExecutable: true,
}

export const BrowserFillSavedLogin: ToolCatalogEntry = {
  id: 'browser_fill_saved_login',
  name: 'browser_fill_saved_login',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      elementId: {
        type: 'number',
        description:
          "The username, email, or password field of the sign-in form (from the current tab's most recent browser_snapshot).",
      },
      username: {
        type: 'string',
        description:
          'Optional saved account to use, when the user named one. Omit to use the account the user allowed for this site.',
      },
    },
    required: ['elementId'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      note: { type: 'string', description: 'What happened and what to do next.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      status: {
        type: 'string',
        description: 'filled, no_saved_login, not_allowed, or stale.',
        enum: ['filled', 'no_saved_login', 'not_allowed', 'stale'],
      },
    },
    required: ['status', 'note'],
  },
  clientExecutable: true,
}

export const BrowserFind: ToolCatalogEntry = {
  id: 'browser_find',
  name: 'browser_find',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      elementId: {
        type: 'number',
        description:
          'Optional current top-page element id to observe only that element and its subtree, such as a known form, row, or card. Returns scoped: true and fresh refs; all previous snapshot refs are invalidated. Cross-origin frame contents are omitted and mark the result truncated. Framed roots are rejected. Omit for a full-page snapshot or when the previous scope has disappeared.',
      },
      maxResults: {
        type: 'number',
        description: 'Maximum matches to return (default 20, capped at 50).',
      },
      query: {
        type: 'string',
        description: 'Literal case-insensitive text to find in ref-bearing snapshot lines.',
      },
    },
    required: ['query'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      matches: {
        type: 'array',
        description: 'Bounded matching snapshot lines with valid element ids.',
        items: {
          type: 'object',
          properties: {
            elementId: {
              type: 'number',
              description: 'Fresh element id from the captured snapshot.',
            },
            line: { type: 'string', description: 'Matching ref-bearing snapshot line.' },
          },
        },
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      query: { type: 'string', description: 'Literal query that was searched.' },
      scoped: {
        type: 'boolean',
        description: 'Whether observation was limited to the requested element subtree.',
      },
      title: { type: 'string', description: 'Top-page title when available.' },
      totalMatches: { type: 'number', description: 'Total matches before applying maxResults.' },
      truncated: {
        type: 'boolean',
        description: 'Whether snapshot coverage or matching results were truncated.',
      },
      url: { type: 'string', description: 'Top-page URL.' },
    },
    required: ['query', 'matches', 'totalMatches', 'truncated'],
  },
  clientExecutable: true,
}

export const BrowserGoBack: ToolCatalogEntry = {
  id: 'browser_go_back',
  name: 'browser_go_back',
  route: 'client',
  mode: 'async',
  parameters: { type: 'object', properties: {} },
  clientExecutable: true,
}

export const BrowserGoForward: ToolCatalogEntry = {
  id: 'browser_go_forward',
  name: 'browser_go_forward',
  route: 'client',
  mode: 'async',
  parameters: { type: 'object', properties: {} },
  clientExecutable: true,
}

export const BrowserHover: ToolCatalogEntry = {
  id: 'browser_hover',
  name: 'browser_hover',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      durationMs: {
        type: 'integer',
        description:
          'Optional total movement time in milliseconds, 0 to 10000. Use it for slow, smooth movement; the default is a brisk move.',
        minimum: 0,
        maximum: 10000,
      },
      elementId: {
        type: 'number',
        description:
          "The element id to act on (from the current tab's most recent browser_snapshot). Treat refs as invalid across tab switches or later snapshots.",
      },
      observe: {
        type: 'object',
        description:
          'Observe immediately after this action in the same call. Use {} for a fresh snapshot or {query: string} for matching element refs only. Returned refs replace prior refs. A failed observation does not mean the action failed; inspect its result before retrying.',
        properties: {
          query: {
            type: 'string',
            description:
              'Case-insensitive text to find in the resulting page. Omit for the full snapshot. Maximum 4096 characters.',
          },
        },
      },
      via: {
        type: 'array',
        description:
          'Optional viewport points in CSS pixels, at most 20, that the pointer passes through in order before the end point — to route around obstacles, sweep a surface, or trace a shape.',
        items: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' } },
          required: ['x', 'y'],
        },
        maxItems: 20,
      },
      x: {
        type: 'number',
        description:
          'Hover at this X in CSS viewport pixels instead of an element id (paired with y), for canvas and map surfaces.',
      },
      y: { type: 'number', description: 'Hover Y in CSS viewport pixels.' },
    },
  },
  resultSchema: {
    type: 'object',
    properties: {
      effect: {
        type: 'object',
        description:
          'Detailed postcondition signals; generic title/DOM/scroll churn is weak evidence unless the tool documents otherwise.',
        properties: {
          dialogChanged: { type: 'boolean', description: 'The visible DOM dialog set changed.' },
          domChanged: {
            type: 'boolean',
            description: 'The DOM mutation revision changed; weak evidence on its own.',
          },
          fieldChanged: {
            type: 'boolean',
            description: 'The safely inspectable focused-field state changed.',
          },
          focusChanged: { type: 'boolean', description: 'The focused element changed.' },
          popupChanged: { type: 'boolean', description: 'The visible popup/menu set changed.' },
          scrollChanged: {
            type: 'boolean',
            description: 'A tracked scroll offset changed; weak evidence except for scroll keys.',
          },
          tabChanged: { type: 'boolean', description: 'The active browser tab changed.' },
          targetChanged: {
            type: 'boolean',
            description: "The requested target's checked/selected/expanded/open state changed.",
          },
          titleChanged: {
            type: 'boolean',
            description: 'The document title changed; weak evidence on its own.',
          },
          urlChanged: { type: 'boolean', description: 'The observed URL changed.' },
        },
      },
      effectObserved: {
        type: 'boolean',
        description: 'Whether a URL/dialog/popup/target-state change was observed.',
      },
      element: { type: 'string', description: 'Resolved target element kind when available.' },
      hovered: { type: 'boolean', description: 'Whether hover input was dispatched.' },
      note: { type: 'string', description: 'Guidance when no tooltip/menu was confirmed.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      possibleEffectObserved: {
        type: 'boolean',
        description: 'Includes weak title/DOM/scroll churn; not proof of success.',
      },
      refRecovered: {
        type: 'boolean',
        description:
          'Whether a stale detached ref was safely rebound to one unique semantic match.',
      },
      trusted: {
        type: 'boolean',
        description: 'Whether Chromium trusted pointer movement was used.',
      },
    },
    required: ['hovered'],
  },
  clientExecutable: true,
}

export const BrowserInsertText: ToolCatalogEntry = {
  id: 'browser_insert_text',
  name: 'browser_insert_text',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      submit: { type: 'boolean', description: 'Press Enter after inserting. Default false.' },
      text: { type: 'string', description: 'The text to insert at the caret. Must be non-empty.' },
    },
    required: ['text'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      activeElement: { type: 'string', description: 'Focused element kind after the action.' },
      dispatched: {
        type: 'boolean',
        description: 'Whether the text was inserted through the native IME pipeline.',
      },
      effect: {
        type: 'object',
        description:
          'Detailed postcondition signals; generic title/DOM/scroll churn is weak evidence unless the tool documents otherwise.',
        properties: {
          dialogChanged: { type: 'boolean', description: 'The visible DOM dialog set changed.' },
          domChanged: {
            type: 'boolean',
            description: 'The DOM mutation revision changed; weak evidence on its own.',
          },
          fieldChanged: {
            type: 'boolean',
            description: 'The safely inspectable focused-field state changed.',
          },
          focusChanged: { type: 'boolean', description: 'The focused element changed.' },
          popupChanged: { type: 'boolean', description: 'The visible popup/menu set changed.' },
          scrollChanged: {
            type: 'boolean',
            description: 'A tracked scroll offset changed; weak evidence except for scroll keys.',
          },
          tabChanged: { type: 'boolean', description: 'The active browser tab changed.' },
          targetChanged: {
            type: 'boolean',
            description: "The requested target's checked/selected/expanded/open state changed.",
          },
          titleChanged: {
            type: 'boolean',
            description: 'The document title changed; weak evidence on its own.',
          },
          urlChanged: { type: 'boolean', description: 'The observed URL changed.' },
        },
      },
      effectObserved: {
        type: 'boolean',
        description:
          'Whether a field or page change confirmed the insertion. Canvas editors cannot echo one — verify visually.',
      },
      insertedChars: { type: 'number', description: 'How many characters were inserted.' },
      kind: {
        type: 'string',
        description:
          'The kind of focused editable that received the text (input:*, textarea, contenteditable, canvas, textbox-role).',
      },
      note: {
        type: 'string',
        description:
          'Caution or follow-up guidance, e.g. that a canvas editor needs visual verification.',
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      possibleEffectObserved: {
        type: 'boolean',
        description: 'Whether only weaker background churn was observed.',
      },
      redacted: {
        type: 'boolean',
        description: 'Whether sensitive focused-field details were withheld.',
      },
      selectedChars: {
        type: 'number',
        description: 'Number of selected characters when safely inspectable.',
      },
      submitDispatched: { type: 'boolean', description: 'Whether Enter was actually dispatched.' },
      submitRequested: {
        type: 'boolean',
        description: 'Whether Enter was requested after insertion.',
      },
      trusted: {
        type: 'boolean',
        description: 'True — insertion uses the trusted input pipeline.',
      },
      valueLength: {
        type: 'number',
        description: 'Focused non-secret field length when safely inspectable.',
      },
      valuePreview: {
        type: 'string',
        description: 'Bounded focused non-secret field preview when safely inspectable.',
      },
    },
    required: ['dispatched'],
  },
  clientExecutable: true,
}

export const BrowserListDownloads: ToolCatalogEntry = {
  id: 'browser_list_downloads',
  name: 'browser_list_downloads',
  route: 'client',
  mode: 'async',
  parameters: { type: 'object', properties: {} },
  resultSchema: {
    type: 'object',
    properties: {
      downloads: {
        type: 'array',
        description: 'Recent downloads for this browser session, newest first.',
        items: {
          type: 'object',
          properties: {
            filename: {
              type: 'string',
              description: 'Sanitized filename; no local filesystem path is exposed.',
            },
            id: { type: 'string', description: 'Session-local download id.' },
            receivedBytes: { type: 'number', description: 'Bytes received so far.' },
            startedAt: { type: 'string', description: 'ISO timestamp when the download started.' },
            state: {
              type: 'string',
              description: 'Current download lifecycle state.',
              enum: ['progressing', 'completed', 'interrupted', 'cancelled'],
            },
            totalBytes: {
              type: 'number',
              description: 'Expected total bytes when known, otherwise zero.',
            },
          },
        },
      },
      scopeId: { type: 'string', description: 'Browser session scope that owns these downloads.' },
    },
    required: ['downloads', 'scopeId'],
  },
  clientExecutable: true,
}

export const BrowserListSessions: ToolCatalogEntry = {
  id: 'browser_list_sessions',
  name: 'browser_list_sessions',
  route: 'client',
  mode: 'async',
  parameters: { type: 'object', properties: {} },
  clientExecutable: true,
}

export const BrowserListTabs: ToolCatalogEntry = {
  id: 'browser_list_tabs',
  name: 'browser_list_tabs',
  route: 'client',
  mode: 'async',
  parameters: { type: 'object', properties: {} },
  clientExecutable: true,
}

export const BrowserNavigate: ToolCatalogEntry = {
  id: 'browser_navigate',
  name: 'browser_navigate',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description:
          'The absolute URL to navigate to, including scheme (https:// or http://). Public websites and localhost/loopback are supported; other private/internal hosts are rejected.',
      },
    },
    required: ['url'],
  },
  clientExecutable: true,
}

export const BrowserOpenTab: ToolCatalogEntry = {
  id: 'browser_open_tab',
  name: 'browser_open_tab',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string', description: 'Optional URL to open the new tab at.' } },
  },
  clientExecutable: true,
}

export const BrowserOpenUrl: ToolCatalogEntry = {
  id: 'browser_open_url',
  name: 'browser_open_url',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description:
          'The absolute URL to open, including scheme (https:// or http:// — localhost/local dev URLs are supported).',
      },
    },
    required: ['url'],
  },
  clientExecutable: true,
}

export const BrowserPressKey: ToolCatalogEntry = {
  id: 'browser_press_key',
  name: 'browser_press_key',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      dialog: {
        type: 'object',
        description:
          'How to answer a JavaScript alert or confirm dialog that this action opens. Without it such dialogs are dismissed (Cancel) and reported in notices. When the task requires the dialog accepted, repeat the same action with {accept: true}.',
        properties: {
          accept: { type: 'boolean', description: 'true presses OK; false presses Cancel.' },
        },
        required: ['accept'],
      },
      key: {
        type: 'string',
        description:
          "Key or combination. Named keys (case-insensitive): Enter, Escape (Esc), Tab, Backspace, Delete, Space, ArrowUp/ArrowDown/ArrowLeft/ArrowRight (or Up/Down/Left/Right), Home, End, PageUp, PageDown. Any single character also works ('a', '5', '/', ','). Function keys F1–F12 and Insert are supported. Anything else — such as 'Return' — is rejected. Join modifiers with '+'. Use Mod (aliases Primary, ControlOrMeta, CommandOrControl) for the platform primary modifier, e.g. Mod+K or Mod+,. Raw Control/Ctrl and Cmd/Command/Meta remain available; Control is not generally Cmd on macOS. Check effectObserved and primaryModifier in the result.",
      },
      observe: {
        type: 'object',
        description:
          'Observe immediately after this action in the same call. Use {} for a fresh snapshot or {query: string} for matching element refs only. Returned refs replace prior refs. A failed observation does not mean the action failed; inspect its result before retrying.',
        properties: {
          query: {
            type: 'string',
            description:
              'Case-insensitive text to find in the resulting page. Omit for the full snapshot. Maximum 4096 characters.',
          },
        },
      },
      repeat: {
        type: 'number',
        description:
          'Press the key this many times in a row (1 to 50, default 1), e.g. ArrowRight ×12 to move a slider or Tab ×3 to reach a field. Stops if focus reaches a password field.',
      },
    },
    required: ['key'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      activeElement: { type: 'string', description: 'Focused element kind after the action.' },
      dialogs: {
        type: 'array',
        description: 'Visible DOM dialogs after the key.',
        items: { type: 'string' },
      },
      effect: {
        type: 'object',
        description:
          'Detailed postcondition signals; generic title/DOM/scroll churn is weak evidence unless the tool documents otherwise.',
        properties: {
          dialogChanged: { type: 'boolean', description: 'The visible DOM dialog set changed.' },
          domChanged: {
            type: 'boolean',
            description: 'The DOM mutation revision changed; weak evidence on its own.',
          },
          fieldChanged: {
            type: 'boolean',
            description: 'The safely inspectable focused-field state changed.',
          },
          focusChanged: { type: 'boolean', description: 'The focused element changed.' },
          popupChanged: { type: 'boolean', description: 'The visible popup/menu set changed.' },
          scrollChanged: {
            type: 'boolean',
            description: 'A tracked scroll offset changed; weak evidence except for scroll keys.',
          },
          tabChanged: { type: 'boolean', description: 'The active browser tab changed.' },
          targetChanged: {
            type: 'boolean',
            description: "The requested target's checked/selected/expanded/open state changed.",
          },
          titleChanged: {
            type: 'boolean',
            description: 'The document title changed; weak evidence on its own.',
          },
          urlChanged: { type: 'boolean', description: 'The observed URL changed.' },
        },
      },
      effectObserved: { type: 'boolean', description: 'A strong targeted effect was observed.' },
      note: { type: 'string', description: 'No-op/fallback guidance.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      possibleEffectObserved: {
        type: 'boolean',
        description: 'Includes weak title/DOM/scroll churn; not proof of success.',
      },
      pressed: { type: 'string', description: 'Requested key/combo whose dispatch completed.' },
      primaryModifier: { type: 'string', description: 'Cmd on macOS, Control elsewhere.' },
      redacted: {
        type: 'boolean',
        description: 'Whether sensitive focused-field details were withheld.',
      },
      selectedChars: {
        type: 'number',
        description: 'Number of selected characters when safely inspectable.',
      },
      target: {
        type: 'string',
        description: 'Synthetic fallback target element kind, when applicable.',
      },
      trusted: { type: 'boolean', description: 'Whether Chromium trusted key input was used.' },
      valueLength: {
        type: 'number',
        description: 'Focused non-secret field length when safely inspectable.',
      },
      valuePreview: {
        type: 'string',
        description: 'Bounded focused non-secret field preview when safely inspectable.',
      },
    },
    required: ['pressed'],
  },
  clientExecutable: true,
}

export const BrowserReadText: ToolCatalogEntry = {
  id: 'browser_read_text',
  name: 'browser_read_text',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      elementId: {
        type: 'number',
        description:
          "Optional element id from the current tab's most recent browser_snapshot. Treat refs as invalid across tab switches or later snapshots. Omit to read the whole page.",
      },
    },
  },
  resultSchema: {
    type: 'object',
    properties: {
      framesRead: { type: 'number', description: 'Visible child frames whose text was appended.' },
      hiddenFrames: {
        type: 'number',
        description:
          'Eligible child frames skipped because their embedding surface was not visible.',
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      text: {
        type: 'string',
        description: 'Visible text, capped across the top page and eligible visible child frames.',
      },
      title: { type: 'string', description: 'Top-page title when available.' },
      truncated: {
        type: 'boolean',
        description: 'Whether a page, frame, or combined character cap omitted text.',
      },
      unreadableFrames: {
        type: 'number',
        description: 'Eligible child frames whose text could not be read.',
      },
      url: { type: 'string', description: 'Top-page URL.' },
    },
  },
  clientExecutable: true,
}

export const BrowserReload: ToolCatalogEntry = {
  id: 'browser_reload',
  name: 'browser_reload',
  route: 'client',
  mode: 'async',
  parameters: { type: 'object', properties: {} },
  resultSchema: {
    type: 'object',
    properties: {
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      title: { type: 'string', description: 'Top-page title when available.' },
      url: { type: 'string', description: 'Top-page URL.' },
    },
    required: ['url', 'title'],
  },
  clientExecutable: true,
}

export const BrowserSaveDownload: ToolCatalogEntry = {
  id: 'browser_save_download',
  name: 'browser_save_download',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      downloadId: {
        type: 'string',
        description: "The completed download's id from browser_list_downloads.",
      },
      name: {
        type: 'string',
        description:
          "Optional workspace file name; defaults to the downloaded file's name. An existing name gets a numbered suffix.",
      },
    },
    required: ['downloadId'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      path: {
        type: 'string',
        description:
          'Workspace path of the saved file, readable with read and attachable with browser_upload_file.',
      },
      size: { type: 'number' },
    },
    required: ['path', 'name'],
  },
  clientExecutable: true,
}

export const BrowserScreenshot: ToolCatalogEntry = {
  id: 'browser_screenshot',
  name: 'browser_screenshot',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      elementId: {
        type: 'number',
        description:
          "Optional element id from the current tab's latest browser_snapshot. When present, capture only the visible portion of that top-page element without scrolling or changing layout. Scroll explicitly first if needed. Framed elements are rejected; use a viewport screenshot for them. Follow the image caption's coordinate mapping, including its crop origin.",
      },
    },
  },
  clientExecutable: true,
}

export const BrowserScroll: ToolCatalogEntry = {
  id: 'browser_scroll',
  name: 'browser_scroll',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      amount: {
        type: 'number',
        description:
          'Optional distance to scroll in pixels (default: 85% of the viewport height for up/down or width for left/right, so a little context carries over).',
      },
      direction: {
        type: 'string',
        description: 'Scroll direction.',
        enum: ['up', 'down', 'left', 'right'],
      },
      elementId: {
        type: 'number',
        description:
          "The element id to act on (from the current tab's most recent browser_snapshot). Treat refs as invalid across tab switches or later snapshots.",
      },
      observe: {
        type: 'object',
        description:
          'Observe immediately after this action in the same call. Use {} for a fresh snapshot or {query: string} for matching element refs only. Returned refs replace prior refs. A failed observation does not mean the action failed; inspect its result before retrying.',
        properties: {
          query: {
            type: 'string',
            description:
              'Case-insensitive text to find in the resulting page. Omit for the full snapshot. Maximum 4096 characters.',
          },
        },
      },
    },
    required: ['direction'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      atBottom: {
        type: 'boolean',
        description: 'Whether the selected region is at its bottom boundary.',
      },
      atLeft: {
        type: 'boolean',
        description:
          'Whether the selected region is at its physical left boundary, included for left/right.',
      },
      atRight: {
        type: 'boolean',
        description:
          'Whether the selected region is at its physical right boundary, included for left/right.',
      },
      atTop: {
        type: 'boolean',
        description: 'Whether the selected region is at its top boundary.',
      },
      clientHeight: { type: 'number', description: 'Region viewport height.' },
      clientWidth: {
        type: 'number',
        description: 'Region viewport width, included for left/right.',
      },
      movedBy: {
        type: 'number',
        description:
          'Actual signed movement on the requested axis: negative for up/left, positive for down/right; zero means the target did not move.',
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      scrollHeight: { type: 'number', description: 'Region content height.' },
      scrollLeft: {
        type: 'number',
        description:
          'Resulting horizontal region scroll offset, included for left/right; may be negative in right-to-left regions.',
      },
      scrollTop: { type: 'number', description: 'Resulting vertical region scroll offset.' },
      scrollWidth: {
        type: 'number',
        description: 'Region content width, included for left/right.',
      },
      target: { type: 'string', description: 'Chosen scroll region label.' },
      targetSource: {
        type: 'string',
        description:
          'element, element-boundary, focus, focus-boundary, viewport-center, viewport-center-boundary, largest-visible, or page.',
      },
      windowScrollX: {
        type: 'number',
        description: 'Top-page horizontal window scroll offset after a left/right region scroll.',
      },
      windowScrollY: {
        type: 'number',
        description: 'Top-page vertical window scroll offset after the region scroll.',
      },
    },
    required: ['atTop', 'atBottom'],
  },
  clientExecutable: true,
}

export const BrowserSelectOption: ToolCatalogEntry = {
  id: 'browser_select_option',
  name: 'browser_select_option',
  route: 'client',
  mode: 'async',
  parameters: {
    properties: {
      elementId: {
        description:
          "The element id to act on (from the current tab's most recent browser_snapshot). Treat refs as invalid across tab switches or later snapshots.",
        type: 'number',
      },
      value: {
        description: "One option's visible label or value. Omit when supplying values.",
        type: 'string',
      },
      values: {
        description:
          'The complete desired selection for a native multiple-selection control: at most 100 visible labels or values. Empty array clears the selection. Omit value when using this field.',
        items: { type: 'string' },
        maxItems: 100,
        type: 'array',
      },
    },
    required: ['elementId'],
    type: 'object',
  },
  resultSchema: {
    type: 'object',
    properties: {
      effectObserved: {
        type: 'boolean',
        description: 'Whether the settled readback retained the requested selection.',
      },
      labels: {
        type: 'array',
        description:
          'Visible labels for the complete selected set in a multiple-selection control, in option order.',
        items: { type: 'string' },
      },
      note: { type: 'string', description: 'Guidance when the page reverted the selection.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      readback: {
        type: 'object',
        description: 'Settled selected label and value.',
        properties: {
          labels: {
            type: 'array',
            description:
              'Visible labels for the complete selected set in a multiple-selection control, in option order.',
            items: { type: 'string' },
          },
          selected: { type: 'string', description: 'Settled visible option label.' },
          value: { type: 'string', description: 'Settled option value.' },
          values: {
            type: 'array',
            description:
              'Selected native option values in DOM order; included for multiple-selection controls.',
            items: { type: 'string' },
          },
        },
      },
      refRecovered: {
        type: 'boolean',
        description:
          'Whether a stale detached ref was safely rebound to one unique semantic match.',
      },
      selected: { type: 'string', description: 'Canonical visible label of the matched option.' },
      value: { type: 'string', description: 'Canonical value of the matched option.' },
      values: {
        type: 'array',
        description:
          'Selected native option values in DOM order; included for multiple-selection controls.',
        items: { type: 'string' },
      },
    },
    required: ['selected'],
  },
  clientExecutable: true,
}

export const BrowserSetChecked: ToolCatalogEntry = {
  id: 'browser_set_checked',
  name: 'browser_set_checked',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      checked: {
        type: 'boolean',
        description:
          'Desired checked state. Radio buttons cannot be unchecked directly; select another radio in the group instead.',
      },
      elementId: {
        type: 'number',
        description:
          "The element id to act on (from the current tab's most recent browser_snapshot). Treat refs as invalid across tab switches or later snapshots.",
      },
    },
    required: ['elementId', 'checked'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      changed: { type: 'boolean', description: 'Whether the control needed to change.' },
      checked: { type: 'boolean', description: 'Settled checked state after the operation.' },
      dispatched: { type: 'boolean', description: 'Whether input was dispatched.' },
      element: { type: 'string', description: 'Resolved checkable control kind.' },
      note: { type: 'string', description: 'Readback or follow-up guidance.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      refRecovered: {
        type: 'boolean',
        description:
          'Whether a stale detached ref was safely rebound to one unique semantic match.',
      },
      trusted: {
        type: 'boolean',
        description: "Whether Chromium's trusted pointer pipeline dispatched the change.",
      },
    },
    required: ['checked', 'changed', 'dispatched'],
  },
  clientExecutable: true,
}

export const BrowserSnapshot: ToolCatalogEntry = {
  id: 'browser_snapshot',
  name: 'browser_snapshot',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      elementId: {
        type: 'number',
        description:
          'Optional current top-page element id to observe only that element and its subtree, such as a known form, row, or card. Returns scoped: true and fresh refs; all previous snapshot refs are invalidated. Cross-origin frame contents are omitted and mark the result truncated. Framed roots are rejected. Omit for a full-page snapshot or when the previous scope has disappeared.',
      },
    },
  },
  resultSchema: {
    type: 'object',
    properties: {
      capturedCrossOriginFrames: {
        type: 'number',
        description: 'Number of non-empty eligible cross-origin frames appended.',
      },
      hiddenCrossOriginFrames: {
        type: 'number',
        description:
          'Eligible cross-origin frames skipped because their embedding surface was hidden, offscreen, or covered.',
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      outline: {
        type: 'string',
        description: 'Mounted DOM/frame outline containing model-visible [ref=N] ids.',
      },
      pageHeight: { type: 'number', description: 'Top-page document height.' },
      scoped: {
        type: 'boolean',
        description: 'Whether observation was limited to the requested element subtree.',
      },
      scrollY: { type: 'number', description: 'Top-page window scroll offset.' },
      title: { type: 'string', description: 'Captured top-page title.' },
      truncated: {
        type: 'boolean',
        description: 'True when page/ref/frame/combined output caps omitted content.',
      },
      unreadableCrossOriginFrames: {
        type: 'number',
        description: 'Eligible cross-origin frames that could not be captured.',
      },
      url: { type: 'string', description: 'Captured top-page URL.' },
      viewportHeight: { type: 'number', description: 'Top-page viewport height.' },
      viewportWidth: { type: 'number', description: 'Top-page viewport width.' },
    },
    required: ['outline', 'truncated'],
  },
  clientExecutable: true,
}

export const BrowserSwitchTab: ToolCatalogEntry = {
  id: 'browser_switch_tab',
  name: 'browser_switch_tab',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      tabId: {
        type: 'string',
        description: 'The id of the tab to activate (from browser_list_tabs).',
      },
    },
    required: ['tabId'],
  },
  clientExecutable: true,
}

export const BrowserType: ToolCatalogEntry = {
  id: 'browser_type',
  name: 'browser_type',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      dialog: {
        type: 'object',
        description:
          'How to answer a JavaScript alert or confirm dialog that this action opens. Without it such dialogs are dismissed (Cancel) and reported in notices. When the task requires the dialog accepted, repeat the same action with {accept: true}.',
        properties: {
          accept: { type: 'boolean', description: 'true presses OK; false presses Cancel.' },
        },
        required: ['accept'],
      },
      elementId: {
        type: 'number',
        description:
          "The element id to act on (from the current tab's most recent browser_snapshot). Treat refs as invalid across tab switches or later snapshots.",
      },
      observe: {
        type: 'object',
        description:
          'Observe immediately after this action in the same call. Use {} for a fresh snapshot or {query: string} for matching element refs only. Returned refs replace prior refs. A failed observation does not mean the action failed; inspect its result before retrying.',
        properties: {
          query: {
            type: 'string',
            description:
              'Case-insensitive text to find in the resulting page. Omit for the full snapshot. Maximum 4096 characters.',
          },
        },
      },
      submit: { type: 'boolean', description: 'Press Enter after typing. Default false.' },
      text: {
        type: 'string',
        description:
          'The replacement value. Empty text clears an ordinary text field. For structured inputs use YYYY-MM-DD (date), HH:mm (time), YYYY-MM-DDTHH:mm (datetime-local), YYYY-MM (month), YYYY-Www (week), #rrggbb (color), or a numeric range value. Alternatively use Mod+A then Backspace to clear ordinary text with browser_press_key.',
      },
    },
    required: ['elementId', 'text'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      activeElement: { type: 'string', description: 'Focused element kind after the action.' },
      dispatched: { type: 'boolean', description: 'Whether text dispatch completed.' },
      effect: {
        type: 'object',
        description:
          'Detailed postcondition signals; generic title/DOM/scroll churn is weak evidence unless the tool documents otherwise.',
        properties: {
          dialogChanged: { type: 'boolean', description: 'The visible DOM dialog set changed.' },
          domChanged: {
            type: 'boolean',
            description: 'The DOM mutation revision changed; weak evidence on its own.',
          },
          fieldChanged: {
            type: 'boolean',
            description: 'The safely inspectable focused-field state changed.',
          },
          focusChanged: { type: 'boolean', description: 'The focused element changed.' },
          popupChanged: { type: 'boolean', description: 'The visible popup/menu set changed.' },
          scrollChanged: {
            type: 'boolean',
            description: 'A tracked scroll offset changed; weak evidence except for scroll keys.',
          },
          tabChanged: { type: 'boolean', description: 'The active browser tab changed.' },
          targetChanged: {
            type: 'boolean',
            description: "The requested target's checked/selected/expanded/open state changed.",
          },
          titleChanged: {
            type: 'boolean',
            description: 'The document title changed; weak evidence on its own.',
          },
          urlChanged: { type: 'boolean', description: 'The observed URL changed.' },
        },
      },
      effectObserved: { type: 'boolean', description: 'A strong field/page effect was observed.' },
      note: {
        type: 'string',
        description: 'Postcondition guidance when readback did not prove a change.',
      },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      possibleEffectObserved: {
        type: 'boolean',
        description: 'Includes weak title/DOM/scroll churn; not proof of success.',
      },
      redacted: {
        type: 'boolean',
        description: 'Whether sensitive focused-field details were withheld.',
      },
      refRecovered: {
        type: 'boolean',
        description:
          'Whether a stale detached ref was safely rebound to one unique semantic match.',
      },
      replacedExisting: {
        type: 'boolean',
        description: "Whether the operation replaced the field's existing content.",
      },
      selectedChars: {
        type: 'number',
        description: 'Number of selected characters when safely inspectable.',
      },
      submissionEffectObserved: {
        type: 'boolean',
        description:
          'Whether a strong effect was observed after Enter, separately from the text write.',
      },
      submitDispatched: {
        type: 'boolean',
        description:
          'Whether Enter dispatch acknowledged completion; this alone is not proof of submission.',
      },
      submitRequested: { type: 'boolean', description: 'Whether submit=true was requested.' },
      submitUncertain: {
        type: 'boolean',
        description:
          'Whether Enter key-down may have landed but dispatch did not acknowledge completion.',
      },
      submitted: {
        type: 'boolean',
        description:
          'Whether Enter dispatch completed and a strong submission effect was observed.',
      },
      trusted: { type: 'boolean', description: 'Whether native Chromium input was used.' },
      valueLength: {
        type: 'number',
        description: 'Focused non-secret field length when safely inspectable.',
      },
      valuePreview: {
        type: 'string',
        description: 'Bounded focused non-secret field preview when safely inspectable.',
      },
    },
    required: ['dispatched'],
  },
  clientExecutable: true,
}

export const BrowserUploadFile: ToolCatalogEntry = {
  id: 'browser_upload_file',
  name: 'browser_upload_file',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      elementId: {
        type: 'number',
        description:
          'Element id of the file input, its label, or the upload button or drop zone around it, from the latest browser_snapshot.',
      },
      paths: {
        type: 'array',
        description:
          "Files to attach, in order: files/… (workspace), uploads/… (this chat's uploads), or user-local/… (a shared local folder). More than one requires a multiple-file input. At most 10 files of 100 MB each.",
        items: { type: 'string' },
      },
    },
    required: ['elementId', 'paths'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      accept: {
        type: 'string',
        description: "The input's accept attribute, when it restricts file types.",
      },
      dialogs: { type: 'array', items: { type: 'string' } },
      effectObserved: {
        type: 'boolean',
        description:
          'True when the input holds every requested file. The page may still need its own submit or upload button pressed.',
      },
      uploaded: {
        type: 'array',
        description: 'The files the input now holds, read back from the page.',
        items: {
          type: 'object',
          properties: { name: { type: 'string' }, size: { type: 'number' } },
        },
      },
    },
    required: ['uploaded', 'effectObserved'],
  },
  clientExecutable: true,
}

export const BrowserWaitFor: ToolCatalogEntry = {
  id: 'browser_wait_for',
  name: 'browser_wait_for',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      elementId: {
        type: 'number',
        description:
          "Optional top-page element id from the current tab's latest browser_snapshot. Supply with state to inspect that exact registered DOM node; waits do not recover replacement nodes. Framed refs and navigation during an element wait are rejected; use text/URL conditions for those flows.",
      },
      state: {
        type: 'string',
        description:
          'Optional semantic condition for elementId. attached/detached inspect DOM presence; visible/hidden inspect rendering; enabled/disabled include native and ARIA state; checked, expanded, and selected conditions inspect native or ARIA state. All supplied text, URL, and element conditions must pass.',
        enum: [
          'attached',
          'detached',
          'visible',
          'hidden',
          'enabled',
          'disabled',
          'checked',
          'unchecked',
          'expanded',
          'collapsed',
          'selected',
          'unselected',
        ],
      },
      text: { type: 'string', description: 'Optional visible text to wait for.' },
      timeoutMs: {
        type: 'number',
        description: 'Maximum time to wait, in milliseconds (default 10000, capped at 120000).',
      },
      urlContains: {
        type: 'string',
        description: "Optional substring that the active tab's URL must contain.",
      },
    },
  },
  resultSchema: {
    type: 'object',
    properties: {
      elapsedMs: { type: 'number', description: 'Elapsed wait duration.' },
      found: {
        type: 'boolean',
        description: 'Whether every supplied wait condition passed before timeout.',
      },
      foundInFrame: {
        type: 'boolean',
        description: 'Whether the match was found in an eligible visible child frame.',
      },
      matched: {
        type: 'array',
        description: 'Condition categories that passed: text, url, and/or element.',
        items: { type: 'string' },
      },
      note: { type: 'string', description: 'Timeout or recovery guidance.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      waitedMs: {
        type: 'number',
        description: 'Completed sleep duration when no text was requested.',
      },
    },
  },
  clientExecutable: true,
}

export const BrowserZoom: ToolCatalogEntry = {
  id: 'browser_zoom',
  name: 'browser_zoom',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: 'Zoom action: in, out, or reset.',
        enum: ['in', 'out', 'reset'],
      },
    },
    required: ['action'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'Applied zoom action.' },
      notices: {
        type: 'array',
        description:
          'JavaScript alert/confirm dialogs handled since the previous successful browser result, and whether each was accepted or dismissed.',
        items: { type: 'string' },
      },
      zoomPercent: { type: 'number', description: 'Settled tab zoom as a percentage.' },
    },
    required: ['action', 'zoomPercent'],
  },
  clientExecutable: true,
}

export const CallIntegrationTool: ToolCatalogEntry = {
  id: 'call_integration_tool',
  name: 'call_integration_tool',
  route: 'go',
  mode: 'sync',
  parameters: {
    properties: {
      arguments: {
        additionalProperties: true,
        description: "Inputs matching the selected operation's server-owned inputSchema.",
        type: 'object',
      },
      credentialId: {
        description:
          'Optional OAuth credential ID convenience field. It is injected into operation arguments when that schema accepts credentialId.',
        type: 'string',
      },
      description: {
        description:
          'Short base-form verb phrase describing this invocation, without the integration name (for example "Search for invoice emails").',
        type: 'string',
      },
      toolId: { description: 'Exact toolId returned by search_integration_tools.', type: 'string' },
    },
    required: ['toolId', 'description', 'arguments'],
    type: 'object',
  },
  requiresApproval: true,
}

export const CancelWorkflowRun: ToolCatalogEntry = {
  id: 'cancel_workflow_run',
  name: 'cancel_workflow_run',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      executionId: {
        type: 'string',
        description:
          'Required workflow execution ID returned by run_workflow with async:true or found with query_logs. This identifies a workflow run, not an agent invocation or chat request.',
      },
    },
    required: ['executionId'],
  },
  requiredPermission: 'write',
  requiresApproval: true,
}

export const ConnectSlackBot: ToolCatalogEntry = {
  id: 'connect_slack_bot',
  name: 'connect_slack_bot',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      botTokenEnvVar: {
        type: 'string',
        description:
          'NAME of the environment variable holding the bot token (xoxb-..., OAuth & Permissions → Bot User OAuth Token). Pass the variable name, never the token value.',
      },
      description: { type: 'string', description: 'Optional description shown on the credential.' },
      displayName: {
        type: 'string',
        description:
          'Display name for the credential, shown in the credential picker (e.g. "Elder Bot"). Must be unique in the workspace.',
      },
      signingSecretEnvVar: {
        type: 'string',
        description:
          "NAME of the environment variable holding the Slack app's signing secret (Basic Information → App Credentials). Pass the variable name, never the secret value.",
      },
    },
    required: ['displayName', 'signingSecretEnvVar', 'botTokenEnvVar'],
  },
  requiredPermission: 'write',
}

export const Deploy: ToolCatalogEntry = {
  id: 'deploy',
  name: 'deploy',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      request: {
        description:
          'Detailed deployment instructions. Include the deployment type and ALL user-specified options: identifier, title, description, authType, password, allowedEmails, welcomeMessage, outputConfigs (block outputs to display).',
        type: 'string',
      },
    },
    required: ['request'],
    type: 'object',
  },
  subagentId: 'deploy',
  internal: true,
}

export const Extensions: ToolCatalogEntry = {
  id: 'extensions',
  name: 'extensions',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      request: { description: 'What tool/skill/MCP action is needed.', type: 'string' },
      sessionId: {
        description:
          'Reusable session ID returned by an earlier extensions call in this chat. Supply it only on a later user message that continues the same task, and at most once per user message. Omit it for a new or independent task.',
        type: 'string',
      },
      title: {
        description:
          "Required private orchestration label (3–8 words) for this session's stable objective. Stored in the request-local, chat-scoped Subagent Registry supplied only to the main orchestrator; not shown to the extensions agent. When resuming with sessionId, copy the registry title unchanged.",
        maxLength: 120,
        type: 'string',
      },
    },
    required: ['request', 'title'],
    type: 'object',
  },
  subagentId: 'agent',
  internal: true,
  requiredPermission: 'write',
}

export const Ffmpeg: ToolCatalogEntry = {
  id: 'ffmpeg',
  name: 'ffmpeg',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      aspectRatio: {
        type: 'string',
        description: 'Target aspect ratio for scale_pad, e.g. 9:16, 16:9, 1:1.',
      },
      end: { type: 'number', description: 'End time in seconds (trim).' },
      format: {
        type: 'string',
        description: 'Target format/extension for convert (e.g. mp4, mp3, wav, gif).',
      },
      height: {
        type: 'number',
        description:
          'Target height in pixels (scale_pad). 16-4096, and width x height must not exceed 4096 x 2304.',
        minimum: 16,
        maximum: 4096,
      },
      inputs: {
        type: 'object',
        description:
          'Workspace files this tool reads. Copy paths verbatim from glob/read/grep output — they are percent-encoded per segment (spaces are %20, an in-name slash is %2F; parentheses and dots stay literal). Both the encoded path and the plain name resolve, so copy the returned path exactly rather than retyping or decoding it.',
        properties: {
          files: {
            type: 'array',
            description: 'Workspace files to read, in the order this operation expects them.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description: 'Canonical VFS file path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path'],
            },
            maxItems: 20,
          },
        },
      },
      loopToVideo: {
        type: 'boolean',
        description: 'For overlay_audio, loop or trim the audio to match the video length.',
      },
      musicVolume: {
        type: 'number',
        description: 'Volume multiplier for the background music track in mix_audio (e.g. 0.3).',
      },
      operation: {
        type: 'string',
        description: 'The FFmpeg operation to run.',
        enum: [
          'overlay_audio',
          'mix_audio',
          'concat',
          'trim',
          'scale_pad',
          'overlay_image',
          'add_text',
          'fade',
          'extract_audio',
          'convert',
          'thumbnail',
          'probe',
        ],
      },
      outputs: {
        type: 'object',
        description: "Workspace files to create or overwrite with this tool's result.",
        properties: {
          files: {
            type: 'array',
            description:
              'File outputs. Missing parent folders are created automatically for create mode.',
            items: {
              type: 'object',
              properties: {
                mimeType: {
                  type: 'string',
                  description: 'Optional MIME type override when inference is not enough.',
                },
                mode: {
                  type: 'string',
                  description: 'Create a new file or overwrite an existing file at path.',
                  enum: ['create', 'overwrite'],
                },
                path: {
                  type: 'string',
                  description: 'Canonical destination VFS path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path', 'mode'],
            },
          },
        },
      },
      position: {
        type: 'string',
        description: 'Placement for add_text / overlay_image.',
        enum: ['top', 'center', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
      },
      start: { type: 'number', description: 'Start time in seconds (trim, thumbnail, fade).' },
      text: { type: 'string', description: 'Text to burn in for add_text.' },
      volume: {
        type: 'number',
        description: 'Volume multiplier for the primary track (mix_audio / overlay_audio).',
      },
      width: {
        type: 'number',
        description:
          'Target width in pixels (scale_pad). 16-4096, and width x height must not exceed 4096 x 2304.',
        minimum: 16,
        maximum: 4096,
      },
    },
    required: ['operation', 'inputs'],
  },
  requiredPermission: 'write',
  capabilities: ['file_input', 'file_output'],
}

export const File: ToolCatalogEntry = {
  id: 'file',
  name: 'file',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      prompt: {
        description:
          "Optional brief instruction (one short sentence) to scope the task. The agent inherits the full conversation history — do NOT restate or rewrite conversation content, only add scoping the history doesn't convey.",
        type: 'string',
      },
      sessionId: {
        description:
          'Reusable session ID returned by an earlier file call in this chat. Supply it only on a later user message that continues the same task, and at most once per user message — the agent resumes from its saved transcript and receives unseen parent conversation messages. Omit it for a new or independent task.',
        type: 'string',
      },
      title: {
        description:
          "Required private orchestration label (3–8 words) for this session's stable objective. Stored in the request-local, chat-scoped Subagent Registry supplied only to the main orchestrator; not shown to the file agent. When resuming with sessionId, copy the registry title unchanged.",
        maxLength: 120,
        type: 'string',
      },
    },
    required: ['title'],
    type: 'object',
  },
  subagentId: 'file',
  internal: true,
}

export const GenerateApiKey: ToolCatalogEntry = {
  id: 'generate_api_key',
  name: 'generate_api_key',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: "A descriptive name for the API key (e.g., 'production-key', 'dev-testing').",
      },
      workspaceId: {
        type: 'string',
        description: "Optional workspace ID. Defaults to user's default workspace.",
      },
    },
    required: ['name'],
  },
  requiredPermission: 'admin',
}

export const GenerateAudio: ToolCatalogEntry = {
  id: 'generate_audio',
  name: 'generate_audio',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      duration: {
        type: 'number',
        description:
          'Approximate duration in seconds for sfx (and music models that support it). MiniMax music ignores this — fit music to a video with the ffmpeg tool instead.',
      },
      inputs: {
        type: 'object',
        description:
          'Workspace files this tool reads. Copy paths verbatim from glob/read/grep output — they are percent-encoded per segment (spaces are %20, an in-name slash is %2F; parentheses and dots stay literal). Both the encoded path and the plain name resolve, so copy the returned path exactly rather than retyping or decoding it.',
        properties: {
          files: {
            type: 'array',
            description: 'Workspace files to read, in the order this operation expects them.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description: 'Canonical VFS file path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path'],
            },
          },
        },
      },
      instrumental: {
        type: 'boolean',
        description:
          'For music: true = instrumental, no vocals (default); false = a song with vocals.',
      },
      lyrics: {
        type: 'string',
        description:
          'For music with vocals: the lyrics to sing (optional; supports [Verse]/[Chorus] tags). Setting this implies instrumental=false.',
      },
      model: {
        type: 'string',
        description:
          'Optional model override for the selected type (e.g. fal-ai/elevenlabs/tts/eleven-v3 for speech).',
      },
      outputs: {
        type: 'object',
        description: "Workspace files to create or overwrite with this tool's result.",
        properties: {
          files: {
            type: 'array',
            description:
              'File outputs. Missing parent folders are created automatically for create mode.',
            items: {
              type: 'object',
              properties: {
                mimeType: {
                  type: 'string',
                  description: 'Optional MIME type override when inference is not enough.',
                },
                mode: {
                  type: 'string',
                  description: 'Create a new file or overwrite an existing file at path.',
                  enum: ['create', 'overwrite'],
                },
                path: {
                  type: 'string',
                  description: 'Canonical destination VFS path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path', 'mode'],
            },
          },
        },
      },
      prompt: {
        type: 'string',
        description:
          'For speech: the text to speak (may include expressive tags). For music/sfx: a description of the audio to generate.',
      },
      type: {
        type: 'string',
        description: 'Kind of audio to generate. Defaults to speech.',
        enum: ['speech', 'music', 'sfx'],
      },
      voice: { type: 'string', description: 'Optional voice name or id for speech.' },
    },
    required: ['prompt'],
  },
  requiredPermission: 'write',
  capabilities: ['file_input', 'file_output', 'generated_media'],
}

export const GenerateImage: ToolCatalogEntry = {
  id: 'generate_image',
  name: 'generate_image',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      aspectRatio: {
        type: 'string',
        description: 'Aspect ratio for the generated image.',
        enum: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      },
      inputs: {
        type: 'object',
        description:
          'Workspace files this tool reads. Copy paths verbatim from glob/read/grep output — they are percent-encoded per segment (spaces are %20, an in-name slash is %2F; parentheses and dots stay literal). Both the encoded path and the plain name resolve, so copy the returned path exactly rather than retyping or decoding it.',
        properties: {
          files: {
            type: 'array',
            description: 'Workspace files to read, in the order this operation expects them.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description: 'Canonical VFS file path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path'],
            },
          },
        },
      },
      outputs: {
        type: 'object',
        description: "Workspace files to create or overwrite with this tool's result.",
        properties: {
          files: {
            type: 'array',
            description:
              'File outputs. Missing parent folders are created automatically for create mode.',
            items: {
              type: 'object',
              properties: {
                mimeType: {
                  type: 'string',
                  description: 'Optional MIME type override when inference is not enough.',
                },
                mode: {
                  type: 'string',
                  description: 'Create a new file or overwrite an existing file at path.',
                  enum: ['create', 'overwrite'],
                },
                path: {
                  type: 'string',
                  description: 'Canonical destination VFS path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path', 'mode'],
            },
          },
        },
      },
      prompt: {
        type: 'string',
        description:
          'Detailed text description of the image to generate, or editing instructions when editing the image(s) passed in `inputs.files`.',
      },
    },
    required: ['prompt'],
  },
  requiredPermission: 'write',
  capabilities: ['file_input', 'file_output', 'generated_media'],
}

export const GenerateVideo: ToolCatalogEntry = {
  id: 'generate_video',
  name: 'generate_video',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      aspectRatio: {
        type: 'string',
        description: 'Aspect ratio for the video (model-dependent).',
        enum: ['16:9', '9:16', '1:1'],
      },
      duration: {
        type: 'number',
        description: 'Clip duration in seconds (model-dependent; e.g. 4, 6, 8).',
      },
      generateAudio: {
        type: 'boolean',
        description:
          "Toggle Veo's native audio (dialogue/SFX/ambience/music generated from the prompt). Default true. Set false when you will add your own voiceover/music via the ffmpeg tool.",
      },
      inputs: {
        type: 'object',
        description:
          'Workspace files this tool reads. Copy paths verbatim from glob/read/grep output — they are percent-encoded per segment (spaces are %20, an in-name slash is %2F; parentheses and dots stay literal). Both the encoded path and the plain name resolve, so copy the returned path exactly rather than retyping or decoding it.',
        properties: {
          files: {
            type: 'array',
            description: 'Workspace files to read, in the order this operation expects them.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description: 'Canonical VFS file path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path'],
            },
          },
        },
      },
      model: {
        type: 'string',
        description:
          "Optional model override, keyed to the video's goal: veo-3.1-lite (prototype/quick test, cheapest), veo-3.1-fast (reasonable draft — default, good video), veo-3.1 Standard (final cut / premium quality). Stay on Veo unless the user explicitly asks for another model; seedance-2.0 for >8s narrative, kling-v3-pro for specific looks.",
        enum: [
          'veo-3.1',
          'veo-3.1-fast',
          'veo-3.1-lite',
          'seedance-2.0',
          'seedance-2.0-fast',
          'kling-v3-pro',
          'minimax-hailuo-2.3-pro',
          'wan-2.2-a14b-turbo',
          'ltx-2.3',
        ],
      },
      negativePrompt: {
        type: 'string',
        description:
          'Things to exclude from the video/audio (Veo models), e.g. "no background music" to keep dialogue but drop Veo\'s invented music before overlaying your own track.',
      },
      outputs: {
        type: 'object',
        description: "Workspace files to create or overwrite with this tool's result.",
        properties: {
          files: {
            type: 'array',
            description:
              'File outputs. Missing parent folders are created automatically for create mode.',
            items: {
              type: 'object',
              properties: {
                mimeType: {
                  type: 'string',
                  description: 'Optional MIME type override when inference is not enough.',
                },
                mode: {
                  type: 'string',
                  description: 'Create a new file or overwrite an existing file at path.',
                  enum: ['create', 'overwrite'],
                },
                path: {
                  type: 'string',
                  description: 'Canonical destination VFS path, e.g. "files/Reports/clip.mp4".',
                },
              },
              required: ['path', 'mode'],
            },
          },
        },
      },
      prompt: {
        type: 'string',
        description:
          'Detailed description of the video to generate (scene, action, camera movement, style).',
      },
      promptOptimizer: {
        type: 'boolean',
        description: 'Enable prompt optimization for MiniMax models (default true).',
      },
      resolution: {
        type: 'string',
        description: 'Video resolution (model-dependent), e.g. 720p or 1080p.',
        enum: ['720p', '1080p', '4k'],
      },
    },
    required: ['prompt'],
  },
  requiredPermission: 'write',
  capabilities: ['file_input', 'file_output', 'generated_media'],
}

export const Glob: ToolCatalogEntry = {
  id: 'glob',
  name: 'glob',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        description:
          'Glob pattern to match file paths. Supports * (any segment) and ** (any depth).',
      },
      toolTitle: {
        type: 'string',
        description:
          'Required target-only UI phrase for the search row. The UI verb is supplied for you, so pass text like "workflow configs" or "knowledge bases", not a full sentence like "Finding workflow configs".',
      },
    },
    required: ['pattern', 'toolTitle'],
  },
}

export const Grep: ToolCatalogEntry = {
  id: 'grep',
  name: 'grep',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      context: {
        type: 'number',
        description:
          "Number of lines to show before and after each match (default 0). Only applies to output_mode 'content'.",
      },
      ignoreCase: { type: 'boolean', description: 'Case insensitive search (default false).' },
      lineNumbers: {
        type: 'boolean',
        description:
          "Include line numbers in output (default true). Only applies to output_mode 'content'.",
      },
      maxResults: {
        type: 'number',
        description: 'Maximum number of matches to return (default 50).',
      },
      output_mode: {
        type: 'string',
        description:
          "Output mode: 'content' shows matching lines (default), 'files_with_matches' shows only file paths, 'count' shows match counts per file.",
        enum: ['content', 'files_with_matches', 'count'],
      },
      path: {
        type: 'string',
        description:
          "Optional scope. A prefix (e.g. 'workflows/', 'environment/', 'internal/') searches the VFS map under it. An exact supported single-file path searches that file's content; folders and multi-file trees are rejected for content search.",
      },
      pattern: {
        type: 'string',
        description:
          "Regex pattern to search for. Searches VFS map entries (workflow JSON, metadata, memories) by default, or an exact supported file leaf's content when path selects one.",
      },
      toolTitle: {
        type: 'string',
        description:
          'Required target-only UI phrase for the search row. The UI verb is supplied for you, so pass text like "Slack integrations" or "deployed workflows", not a full sentence like "Searching for Slack integrations".',
      },
    },
    required: ['pattern', 'toolTitle'],
  },
}

export const InterruptAgent: ToolCatalogEntry = {
  id: 'interrupt_agent',
  name: 'interrupt_agent',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: 'The agent id to interrupt.' },
      reason: {
        type: 'string',
        description:
          "Why you are stopping it, in a few words. Recorded in the agent's final status.",
      },
    },
    required: ['agent_id'],
  },
}

export const Knowledge: ToolCatalogEntry = {
  id: 'knowledge',
  name: 'knowledge',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      request: { description: 'What knowledge base action is needed.', type: 'string' },
      sessionId: {
        description:
          'Reusable session ID returned by an earlier knowledge call in this chat. Supply it only on a later user message that continues the same task, and at most once per user message. Omit it for a new or independent task.',
        type: 'string',
      },
      title: {
        description:
          "Required private orchestration label (3–8 words) for this session's stable objective. Stored in the request-local, chat-scoped Subagent Registry supplied only to the main orchestrator; not shown to the knowledge agent. When resuming with sessionId, copy the registry title unchanged.",
        maxLength: 120,
        type: 'string',
      },
    },
    required: ['request', 'title'],
    type: 'object',
  },
  subagentId: 'knowledge',
  internal: true,
}

export const ListIntegrationTools: ToolCatalogEntry = {
  id: 'list_integration_tools',
  name: 'list_integration_tools',
  route: 'go',
  mode: 'sync',
  parameters: {
    properties: {
      integration: {
        description:
          'The integration service name — the folder under components/integrations/ (e.g. "slack", "gmail", "google_sheets"). Returns every operation\'s id, name, and description for that service.',
        type: 'string',
      },
    },
    required: ['integration'],
    type: 'object',
  },
}

export const LoadIntegrationTool: ToolCatalogEntry = {
  id: 'load_integration_tool',
  name: 'load_integration_tool',
  route: 'go',
  mode: 'sync',
  parameters: {
    properties: {
      tool_ids: {
        description:
          'Exact integration tool ids to load before calling them, e.g. ["gmail_send_v2"]. Copy the "id" field verbatim from components/integrations/{service}/{operation}.json (including any version suffix).',
        items: { type: 'string' },
        type: 'array',
      },
    },
    required: ['tool_ids'],
    type: 'object',
  },
}

export const LoadSkill: ToolCatalogEntry = {
  id: 'load_skill',
  name: 'load_skill',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          "Skill name exactly as it appears in the Loadable Skills index (e.g. 'pptx-writing').",
      },
    },
    required: ['name'],
  },
}

export const LoadSlideLayout: ToolCatalogEntry = {
  id: 'load_slide_layout',
  name: 'load_slide_layout',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          "Layout name exactly as it appears in the Layout Library index (e.g. 'metric-cards').",
      },
    },
    required: ['name'],
  },
}

export const Media: ToolCatalogEntry = {
  id: 'media',
  name: 'media',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      prompt: {
        description:
          "Optional brief instruction (one short sentence) to scope the task. The agent inherits the full conversation history — do NOT restate or rewrite conversation content, only add scoping the history doesn't convey.",
        type: 'string',
      },
    },
    type: 'object',
  },
  subagentId: 'media',
  internal: true,
}

export const OauthGetAuthLink: ToolCatalogEntry = {
  id: 'oauth_get_auth_link',
  name: 'oauth_get_auth_link',
  route: 'sim',
  mode: 'async',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      providerName: {
        type: 'string',
        minLength: 1,
        description:
          'Integration provider value (for example google-email or slack), or its service display name. Avoid ambiguous base providers such as google.',
      },
      credentialId: {
        description:
          'Existing owned credential ID, only when the user requests reconnect or repair. Omit when adding another account.',
        type: 'string',
      },
    },
    required: ['providerName'],
  },
}

export const OpenResource: ToolCatalogEntry = {
  id: 'open_resource',
  name: 'open_resource',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      resources: {
        type: 'array',
        description:
          'Array of resources to open. Each item must have type and either id or, for files, path.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Canonical resource ID for non-file resources.' },
            path: {
              type: 'string',
              description:
                'Encoded VFS path for type "file" (percent-encoded per segment, e.g. "files/Reports/Q4%20Report.pdf"). Copy it verbatim from glob/read/workspace context output — do not decode it to a display name or re-encode it.',
            },
            type: {
              type: 'string',
              description: 'The resource type.',
              enum: ['workflow', 'table', 'knowledgebase', 'file', 'log'],
            },
            view: {
              type: 'string',
              description:
                'Saved table view to open pinned (type "table" only): a view ID from the table\'s views.json. The panel opens the table with that view\'s filter/sort active. Omit to open the table on its default view.',
            },
          },
          required: ['type'],
        },
      },
    },
    required: ['resources'],
  },
}

export const Platform: ToolCatalogEntry = {
  id: 'platform',
  name: 'platform',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      task: {
        description:
          "A fully self-contained question about Sim — the platform agent sees none of this conversation, so include every name, id, constraint, and prior finding it needs. Example: 'what is the minimum schedule-trigger interval, and does it differ by plan?' or 'does the agent block persist memory across runs?'.",
        type: 'string',
      },
    },
    required: ['task'],
    type: 'object',
  },
  subagentId: 'platform',
  internal: true,
}

export const PrepareFileEdit: ToolCatalogEntry = {
  id: 'prepare_file_edit',
  name: 'prepare_file_edit',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      operation: {
        type: 'string',
        description: 'The file operation to perform.',
        enum: ['create', 'append', 'update', 'patch'],
      },
      target: {
        type: 'object',
        description:
          'Explicit file target: kind=new_file + fileName creates a file; kind=path + path names an existing one.',
        properties: {
          fileName: {
            type: 'string',
            description:
              'Name of the file to create, e.g. "q3-summary.md". Required when target.kind=new_file.',
          },
          kind: {
            type: 'string',
            description: 'How the file target is identified.',
            enum: ['path', 'new_file'],
          },
          path: {
            type: 'string',
            description:
              'Canonical existing workspace file VFS path, e.g. "files/Reports/report.md". Required when target.kind=path.',
          },
        },
        required: ['kind'],
      },
      title: {
        type: 'string',
        description:
          'Required short UI label for this content unit, e.g. "Chapter 1", "Slide 3", or "Fix footer spacing".',
      },
      contentType: {
        type: 'string',
        description:
          'Optional MIME type override. Usually omit and let the system infer from the target file extension.',
        enum: [
          'text/markdown',
          'text/html',
          'text/plain',
          'application/json',
          'text/csv',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/pdf',
        ],
      },
      edit: {
        type: 'object',
        description:
          'Patch metadata. Use strategy=search_replace for exact text replacement, or strategy=anchored for line-based inserts/replacements/deletions. The actual replacement/insert content is provided via the paired apply_file_edit tool call.',
        properties: {
          after_anchor: {
            type: 'string',
            description:
              'Boundary line kept after inserted replacement content. Required for mode=replace_between.',
          },
          anchor: {
            type: 'string',
            description:
              'Anchor line after which new content is inserted. Required for mode=insert_after.',
          },
          before_anchor: {
            type: 'string',
            description:
              'Boundary line kept before inserted replacement content. Required for mode=replace_between.',
          },
          end_anchor: {
            type: 'string',
            description: 'First line to keep after deletion. Required for mode=delete_between.',
          },
          mode: {
            type: 'string',
            description: 'Anchored edit mode when strategy=anchored.',
            enum: ['replace_between', 'insert_after', 'delete_between'],
          },
          occurrence: {
            type: 'number',
            description: '1-based occurrence for repeated anchor lines. Optional; defaults to 1.',
          },
          replaceAll: {
            type: 'boolean',
            description:
              'When true and strategy=search_replace, replace every match instead of requiring a unique single match.',
          },
          search: {
            type: 'string',
            description:
              'Exact text to find when strategy=search_replace. Must match exactly once unless replaceAll=true.',
          },
          start_anchor: {
            type: 'string',
            description: 'First line to delete. Required for mode=delete_between.',
          },
          strategy: {
            type: 'string',
            description: 'Patch strategy.',
            enum: ['search_replace', 'anchored'],
          },
        },
      },
    },
    required: ['operation', 'target', 'title'],
  },
  resultSchema: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        description:
          'Optional operation metadata such as file id, file name, size, and content type.',
      },
      message: { type: 'string', description: 'Human-readable summary of the outcome.' },
      success: { type: 'boolean', description: 'Whether the file operation succeeded.' },
    },
    required: ['success', 'message'],
  },
  requiredPermission: 'write',
}

export const Read: ToolCatalogEntry = {
  id: 'read',
  name: 'read',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      limit: { type: 'number', description: 'Maximum number of lines to read.' },
      offset: { type: 'number', description: 'Line offset to start reading from (0-indexed).' },
      outputTable: {
        type: 'string',
        description:
          'Table ID to import the file contents into (CSV/JSON). All existing rows are replaced. Example: "tbl_abc123"',
      },
      path: {
        type: 'string',
        description:
          "Path to the VFS resource to read (e.g. 'workflows/My%20Workflow/state.json', 'files/Q4%20Report.pdf/content' for file bytes/parsed text, or 'uploads/data.csv' for a chat upload). Copy paths verbatim from glob/grep/read output.",
      },
    },
    required: ['path'],
  },
}

export const ReadDocument: ToolCatalogEntry = {
  id: 'read_document',
  name: 'read_document',
  route: 'sim',
  mode: 'async',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      documentId: {
        type: 'string',
        minLength: 1,
        maxLength: 4000,
        description: 'Canonical document ID returned by search or selected document context.',
      },
      limit: {
        description:
          'Maximum number of chunks, from 1 to 8 (default 3), for indexed documents; live connected-source documents are one chunk and ignore it. The server may return fewer to fit its text budget. Follow next for more context.',
        type: 'integer',
        minimum: 1,
        maximum: 8,
      },
      startChunkIndex: {
        description:
          'Inclusive chunk index from search or a prior read next object. Disabled chunk gaps are skipped.',
        type: 'integer',
        minimum: 0,
        maximum: 2147483647,
      },
      startOffset: {
        description:
          'UTF-16 character offset within startChunkIndex. Copy next.startOffset to continue a partial chunk.',
        type: 'integer',
        minimum: 0,
        maximum: 2147483647,
      },
    },
    required: ['documentId'],
  },
}

export const Run: ToolCatalogEntry = {
  id: 'run',
  name: 'run',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      context: {
        description: 'Pre-gathered context: workflow state, block IDs, input requirements.',
        type: 'string',
      },
      request: {
        description:
          'What to run or cancel, or what logs to check. Include a known workflow executionId when cancelling.',
        type: 'string',
      },
    },
    required: ['request'],
    type: 'object',
  },
  subagentId: 'run',
  internal: true,
}

export const RunBlock: ToolCatalogEntry = {
  id: 'run_block',
  name: 'run_block',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      blockId: { type: 'string', description: 'The block ID to run in isolation.' },
      executionId: {
        type: 'string',
        description:
          'Optional execution ID to load the snapshot from. Uses latest execution if omitted.',
      },
      useDeployedState: {
        type: 'boolean',
        description:
          'When true, runs the deployed version instead of the live draft. Default: false (draft).',
      },
      workflowId: {
        type: 'string',
        description:
          'ID of the workflow to run. Always pass this explicitly — outside a workflow-scoped chat there is no current workflow to fall back to, and the run is rejected without it.',
      },
      workflow_input: {
        type: 'object',
        description: 'JSON object with key-value mappings where each key is an input field name',
      },
    },
    required: ['workflowId', 'blockId'],
  },
  clientExecutable: true,
  requiresApproval: true,
}

export const RunCode: ToolCatalogEntry = {
  id: 'run_code',
  name: 'run_code',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description:
          'Code to execute. For JS: raw statements auto-wrapped in async context. For Python: full script. For shell: bash script with pre-installed CLI tools. Use each needed secret as {{VAR_NAME}}; the reference resolves to the value exactly as stored.',
      },
      inputs: {
        type: 'object',
        description:
          'Workspace resources to mount into the sandbox. Copy paths verbatim from glob/read/grep output — they are percent-encoded per segment (spaces are %20, an in-name slash is %2F; parentheses and dots stay literal). Both the encoded path and the plain name resolve, so copy the returned path exactly rather than retyping or decoding it.',
        properties: {
          directories: {
            type: 'array',
            description:
              'Workspace folders to mount recursively into the sandbox, including nested files and empty folders.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description:
                    'Canonical VFS folder path, e.g. "files/Reports". By default this mounts at "/home/user/{path}".',
                },
                sandboxPath: {
                  type: 'string',
                  description:
                    'Optional full sandbox directory path override. Omit to mount at /home/user/{path}.',
                },
              },
              required: ['path'],
            },
          },
          files: {
            type: 'array',
            description: 'Workspace files to mount into the sandbox.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description:
                    'Canonical VFS file path, e.g. "files/Reports/sales.csv". By default this mounts at "/home/user/{path}".',
                },
                sandboxPath: {
                  type: 'string',
                  description:
                    'Full sandbox path to mount at, e.g. /home/user/inputs/data.csv. STRONGLY RECOMMENDED whenever the file name has spaces or special characters: the default mount path is the percent-ENCODED canonical path (e.g. /home/user/files/Q4%20Sales%20(Final).csv), which code using the human-readable name will not find. Set a simple sandboxPath and read exactly that.',
                },
              },
              required: ['path'],
            },
          },
          tables: {
            type: 'array',
            description: 'Workspace tables to mount as CSV files.',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Canonical VFS table path when available.' },
                sandboxPath: {
                  type: 'string',
                  description: 'Optional full sandbox path for the mounted CSV.',
                },
                tableId: { type: 'string', description: 'Workspace table ID.' },
              },
            },
          },
        },
      },
      language: {
        type: 'string',
        description: 'Execution language.',
        enum: ['javascript', 'python', 'shell'],
      },
      title: {
        type: 'string',
        description:
          'Short user-visible label for this execution, e.g. "Sum June invoices" or "Verify email formats".',
      },
    },
    required: ['code'],
  },
  requiredPermission: 'write',
  requiresApproval: true,
  capabilities: ['file_input', 'directory_input', 'table_input'],
}

export const RunFromBlock: ToolCatalogEntry = {
  id: 'run_from_block',
  name: 'run_from_block',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      executionId: {
        type: 'string',
        description:
          'Optional execution ID to load the snapshot from. Uses latest execution if omitted.',
      },
      startBlockId: { type: 'string', description: 'The block ID to start execution from.' },
      useDeployedState: {
        type: 'boolean',
        description:
          'When true, runs the deployed version instead of the live draft. Default: false (draft).',
      },
      workflowId: {
        type: 'string',
        description:
          'ID of the workflow to run. Always pass this explicitly — outside a workflow-scoped chat there is no current workflow to fall back to, and the run is rejected without it.',
      },
      workflow_input: {
        type: 'object',
        description: 'JSON object with key-value mappings where each key is an input field name',
      },
    },
    required: ['workflowId', 'startBlockId'],
  },
  clientExecutable: true,
  requiresApproval: true,
}

export const RunFunction: ToolCatalogEntry = {
  id: 'run_function',
  name: 'run_function',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description:
          'Code to execute. For JS: raw statements auto-wrapped in async context. For Python: full script. For shell: bash script with pre-installed CLI tools. Use each needed secret as {{VAR_NAME}}; the reference resolves to the value exactly as stored.',
      },
      inputs: {
        type: 'object',
        description:
          'Workspace resources to mount into the sandbox. Copy paths verbatim from glob/read/grep output — they are percent-encoded per segment (spaces are %20, an in-name slash is %2F; parentheses and dots stay literal). Both the encoded path and the plain name resolve, so copy the returned path exactly rather than retyping or decoding it.',
        properties: {
          directories: {
            type: 'array',
            description:
              'Workspace folders to mount recursively into the sandbox, including nested files and empty folders.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description:
                    'Canonical VFS folder path, e.g. "files/Reports". By default this mounts at "/home/user/{path}".',
                },
                sandboxPath: {
                  type: 'string',
                  description:
                    'Optional full sandbox directory path override. Omit to mount at /home/user/{path}.',
                },
              },
              required: ['path'],
            },
          },
          files: {
            type: 'array',
            description: 'Workspace files to mount into the sandbox.',
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  description:
                    'Canonical VFS file path, e.g. "files/Reports/sales.csv". By default this mounts at "/home/user/{path}".',
                },
                sandboxPath: {
                  type: 'string',
                  description:
                    'Full sandbox path to mount at, e.g. /home/user/inputs/data.csv. STRONGLY RECOMMENDED whenever the file name has spaces or special characters: the default mount path is the percent-ENCODED canonical path (e.g. /home/user/files/Q4%20Sales%20(Final).csv), which code using the human-readable name will not find. Set a simple sandboxPath and read exactly that.',
                },
              },
              required: ['path'],
            },
          },
          tables: {
            type: 'array',
            description: 'Workspace tables to mount as CSV files.',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Canonical VFS table path when available.' },
                sandboxPath: {
                  type: 'string',
                  description: 'Optional full sandbox path for the mounted CSV.',
                },
                tableId: { type: 'string', description: 'Workspace table ID.' },
              },
            },
          },
        },
      },
      language: {
        type: 'string',
        description: 'Execution language.',
        enum: ['javascript', 'python', 'shell'],
      },
      outputTable: {
        type: 'string',
        description:
          'Table ID to overwrite with the code\'s return value. Code MUST return an array of objects where keys match column names. All existing rows are replaced. Example: "tbl_abc123"',
      },
      outputs: {
        type: 'object',
        description:
          'Workspace files to create or overwrite from returned code results or sandbox-created files.',
        properties: {
          files: {
            type: 'array',
            description:
              'File outputs. Missing parent folders are created automatically for create mode.',
            items: {
              type: 'object',
              properties: {
                format: {
                  type: 'string',
                  description: 'Optional serialization format for returned values.',
                  enum: ['json', 'csv', 'txt', 'md', 'html'],
                },
                mimeType: {
                  type: 'string',
                  description: 'Optional MIME type override when inference is not enough.',
                },
                mode: {
                  type: 'string',
                  description: 'Create a new file or overwrite an existing file at path.',
                  enum: ['create', 'overwrite'],
                },
                path: {
                  type: 'string',
                  description: 'Canonical destination VFS path, e.g. "files/Reports/chart.png".',
                },
                sandboxPath: {
                  type: 'string',
                  description:
                    'Optional full path to a file created inside the sandbox. Omit to save the code return value.',
                },
              },
              required: ['path', 'mode'],
            },
          },
        },
      },
      sandboxId: {
        type: 'string',
        description:
          'Optional Sim sandbox id from agent/sandboxes/{name}.json. DEFAULT-FIRST: omit this whenever the documented default run_function environment can do the job. Select a ready existing Sim sandbox only when a required third-party dependency, Debian system package, or managed CLI is known to be absent, or a default attempt failed specifically because it was missing. Never guess an id.',
      },
      timeout: {
        type: 'number',
        description:
          'Maximum execution time in SECONDS (Sim converts to milliseconds). The sandbox stops execution and returns a timeout error after this duration. Defaults to 10 seconds and is capped at 300 seconds regardless of plan.',
        default: 10,
      },
      title: {
        type: 'string',
        description:
          'Short user-visible label for this execution, e.g. "Clean customer CSV", "Revenue chart", or "Query GitHub issues".',
      },
    },
    required: ['code'],
  },
  requiredPermission: 'write',
  requiresApproval: true,
  capabilities: ['file_input', 'directory_input', 'file_output', 'table_input', 'table_output'],
}

export const RunWorkflow: ToolCatalogEntry = {
  id: 'run_workflow',
  name: 'run_workflow',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      async: {
        type: 'boolean',
        description:
          'Queue the deployed workflow and return its execution ID immediately. Default: false. Set true only when explicitly asked for a background run, or when the three most recent completed runs each exceeded 30 minutes. Fails if the current workflow differs from its deployed version. Missing history, complexity, or one slow run never justify async; check completion later with query_logs.',
      },
      inputFromExecutionId: {
        type: 'string',
        description:
          'Reuse the recorded input from a past execution of this workflow (from query_logs) instead of supplying workflow_input — handy for replaying a run without retyping inputs. The reused input is re-validated against the trigger. Mutually exclusive with workflow_input and sample.',
      },
      sample: {
        type: 'boolean',
        description:
          "When true, run with the trigger's sample payload instead of workflow_input. Prefer building your own workflow_input; use this only when you can't.",
      },
      triggerBlockId: {
        type: 'string',
        description:
          'Trigger block ID to run from (from get_workflow_run_options). Required when the workflow has multiple entrypoints.',
      },
      useDeployedState: {
        type: 'boolean',
        description:
          'When true, runs the deployed version instead of the live draft. Default: false (draft).',
      },
      workflowId: {
        type: 'string',
        description:
          'ID of the workflow to run. Always pass this explicitly — outside a workflow-scoped chat there is no current workflow to fall back to, and the run is rejected without it.',
      },
      workflow_input: {
        type: 'object',
        description:
          "JSON object matching the target trigger's inputSchema (from get_workflow_run_options). For external/webhook triggers this is the event payload; for API/Input triggers it is the form fields.",
      },
    },
    required: ['workflowId'],
  },
  clientExecutable: true,
  requiresApproval: true,
}

export const RunWorkflowUntilBlock: ToolCatalogEntry = {
  id: 'run_workflow_until_block',
  name: 'run_workflow_until_block',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      inputFromExecutionId: {
        type: 'string',
        description:
          'Reuse the recorded input from a past execution of this workflow (from query_logs) instead of supplying workflow_input. The reused input is re-validated against the trigger. Mutually exclusive with workflow_input and sample.',
      },
      sample: {
        type: 'boolean',
        description:
          "When true, run with the trigger's sample payload instead of workflow_input. Prefer building your own workflow_input; use this only when you can't.",
      },
      stopAfterBlockId: {
        type: 'string',
        description: 'The block ID to stop after. Execution halts once this block completes.',
      },
      triggerBlockId: {
        type: 'string',
        description:
          'Trigger block ID to run from (from get_workflow_run_options). Required when the workflow has multiple entrypoints.',
      },
      useDeployedState: {
        type: 'boolean',
        description:
          'When true, runs the deployed version instead of the live draft. Default: false (draft).',
      },
      workflowId: {
        type: 'string',
        description:
          'ID of the workflow to run. Always pass this explicitly — outside a workflow-scoped chat there is no current workflow to fall back to, and the run is rejected without it.',
      },
      workflow_input: {
        type: 'object',
        description:
          "JSON object matching the target trigger's inputSchema (from get_workflow_run_options). For external/webhook triggers this is the event payload; for API/Input triggers it is the form fields.",
      },
    },
    required: ['workflowId', 'stopAfterBlockId'],
  },
  clientExecutable: true,
  requiresApproval: true,
}

export const Search: ToolCatalogEntry = {
  id: 'search',
  name: 'search',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      task: {
        description:
          "One short scoping sentence — the search agent has full conversation context. Example: 'find current Stripe metered-billing API limits' or 'count how many rows in the leads table have invalid emails'.",
        type: 'string',
      },
    },
    required: ['task'],
    type: 'object',
  },
  subagentId: 'search',
  internal: true,
}

export const SearchDocs: ToolCatalogEntry = {
  id: 'search_docs',
  name: 'search_docs',
  route: 'sim',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          'Optional docs/ VFS path (a page such as docs/workflows/blocks/agent.mdx, or a section such as docs/workflows) that limits the search scope',
      },
      query: { type: 'string', description: 'The search query' },
      topK: { type: 'number', description: 'Number of results (default 5, max 25)', default: 5 },
    },
    required: ['query'],
  },
}

export const SearchIntegrationTools: ToolCatalogEntry = {
  id: 'search_integration_tools',
  name: 'search_integration_tools',
  route: 'go',
  mode: 'sync',
  parameters: {
    properties: {
      limit: {
        description: 'Maximum matches to return. Defaults to 5.',
        maximum: 10,
        minimum: 1,
        type: 'integer',
      },
      query: {
        description: 'What the service operation must do, in plain language.',
        type: 'string',
      },
      service: {
        description:
          'Optional canonical service name, such as "gmail", "slack", or "google_sheets".',
        type: 'string',
      },
    },
    required: ['query'],
    type: 'object',
  },
}

export const SearchLibraryDocs: ToolCatalogEntry = {
  id: 'search_library_docs',
  name: 'search_library_docs',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      library_name: {
        type: 'string',
        description: "Name of the library to search for (e.g., 'nextjs', 'stripe', 'langchain')",
      },
      query: {
        type: 'string',
        description: 'The question or topic to find documentation for - be specific',
      },
      version: {
        type: 'string',
        description:
          "Specific version, numeric only and WITHOUT a leading 'v' (e.g. '14', '2', '2.1') — the 'v' is added for you, so 'v2' resolves to nothing.",
      },
    },
    required: ['library_name', 'query'],
  },
}

export const SearchWorkspace: ToolCatalogEntry = {
  id: 'search_workspace',
  name: 'search_workspace',
  route: 'sim',
  mode: 'async',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      startDate: {
        description:
          'Live search: inclusive lower date bound. For a specific day or bounded date range, always supply endDate too, including exact-title lookups; startDate alone means an open-ended "since" search. Calendar, Google Meet, Zoom, Fireflies and Granola use event or meeting start; Gmail/Slack use message time; other sources use modification time. Include the user’s timezone offset.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      endDate: {
        description:
          'Live search: exclusive upper date bound. Include this with startDate whenever the request names a specific day or bounded range, even if the title uniquely identifies a result. For whole days, startDate is local midnight on the first included day and endDate is local midnight after the final included day. Preserve the timezone offset at each boundary.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      sortBy: {
        description:
          'Live search ordering by relevance or the provider date used by startDate/endDate. Date sorting covers retrieved results; inspect partial coverage before claiming latest or earliest overall. Without search terms or dates, newest or oldest lists items up to now.',
        type: 'string',
        enum: ['relevance', 'newest', 'oldest'],
      },
      source: {
        description: 'Connector type or upload source; narrows the selected search scope.',
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      modifiedAfter: {
        description: 'ISO datetime; restricts results to documents modified after this time.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      modifiedBefore: {
        description: 'ISO datetime; restricts results to documents modified before this time.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      documentIds: {
        description:
          'Document IDs returned by search or selected by the user; narrows retrieval to these documents.',
        minItems: 1,
        maxItems: 20,
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 4000 },
      },
      nativeQueries: {
        description:
          "Live search only: queries in a provider's own language (Drive q, Gmail operators, JQL, CQL, GitHub qualifiers, Slack RTS, plain Linear/Fireflies/HubSpot/Lucid/Zoom/Airtable terms, bounded local Google Meet text matching, Granola natural-language questions, Notion keywords or AI questions when available). Blank queries require a date bound, sortBy newest/oldest, or explicit browse mode. Lucid browse folder lists root or a numeric folder project; Notion browse private/shared/favorites/recent lists sidebar pages. Recent means viewed, not modified. Up to 4 per account run separately and merge; one GitHub, GitLab, or HubSpot query without a kind searches GitHub issues (plus code when the query has no date bound or boolean operators, as its status message says), GitLab issues, merge requests, and code, or every HubSpot CRM kind; other collections, and multiple content queries on one account, each need a kind, which may repeat; explicit browse queries may select distinct folders or sidebar sections without a kind. HubSpot kinds are contacts, companies, deals, and tickets; Lucid kinds are lucidchart and lucidspark. Google Meet kinds are transcript and smart_notes (note metadata and Docs link only); it searches bounded recent conference artifacts with 30-day retention. Zoom kind is meeting and searches past occurrences; read for transcripts and separately labeled summaries. Use Drive for saved Meet note bodies and older transcripts; Drive dates mean file modification time. HubSpot, Lucid, Zoom and Meet reject ownership filters. Lucid title search has no continuation; folder browsing is paginated and returns child folders in account coverage; project can scope a literal shape-text query to one known document UUID or Lucid URL. Read for structured diagram evidence. Dates and sorting cover only retrieved candidates, not globally newest/oldest matches. Write queries from the returned live guidance and account IDs; each account status names the queryIndex its cursor belongs to. Omit for simple cross-provider terms.",
        minItems: 1,
        maxItems: 9,
        type: 'array',
        items: {
          type: 'object',
          properties: {
            provider: {
              type: 'string',
              enum: [
                'google_drive',
                'gmail',
                'google_meet',
                'zoom',
                'google_calendar',
                'slack',
                'jira',
                'confluence',
                'github',
                'jama',
                'flow',
                'gitlab',
                'linear',
                'airtable',
                'lucid',
                'hex',
                'hubspot',
                'fireflies',
                'granola',
                'notion',
                'coda',
              ],
            },
            query: { type: 'string', maxLength: 2000 },
            accountId: { type: 'string', minLength: 1, maxLength: 200 },
            kind: {
              type: 'string',
              enum: [
                'issues',
                'code',
                'repositories',
                'commits',
                'merge_requests',
                'wiki',
                'contacts',
                'companies',
                'deals',
                'tickets',
                'lucidchart',
                'lucidspark',
                'transcript',
                'smart_notes',
                'meeting',
              ],
            },
            project: { type: 'string', minLength: 1, maxLength: 300 },
            browse: {
              description:
                'Queryless discovery: Lucid folder lists one folder page (omit project for root; otherwise use a returned numeric folder ID). Notion private/shared list sidebar pages, favorites lists pinned pages, recent lists recently viewed pages, not recently modified pages. These lists are not an exhaustive workspace inventory. Follow the returned cursor with the same account, browse mode, project, filters and topK.',
              type: 'string',
              enum: ['folder', 'private', 'shared', 'favorites', 'recent'],
            },
            cursor: { type: 'string', maxLength: 4000 },
            termClauses: { maxItems: 10, type: 'array', items: { type: 'string', maxLength: 500 } },
            modifiers: { type: 'string', maxLength: 1000 },
            keywordOnly: { type: 'boolean' },
          },
          required: ['provider', 'query'],
          additionalProperties: false,
        },
      },
      query: {
        default: '',
        description:
          'Search terms, without dates already supplied as filters. May be empty for a live listing with a date bound or sortBy newest or oldest where supported, or use an explicit native browse mode. Notion date-only search depends on plan capabilities.',
        type: 'string',
        maxLength: 2000,
      },
      involving: {
        description:
          'Only items this person acted on: "me" (you) or a colleague\'s email address, never a name. Each source applies its own meaning (sent, authored, owns, assigned, attended; your own mail means mail you sent) and skips sources that cannot filter by person. Use it for what someone did or is assigned, not for your exchanges with others, which it would cut to one side; with an empty query and a date range it lists that person\'s activity.',
        type: 'string',
        minLength: 1,
        maxLength: 254,
      },
      topK: {
        default: 20,
        description:
          'Maximum matching passage previews; retrieval ranking is independent of preview length.',
        type: 'integer',
        minimum: 1,
        maximum: 50,
      },
    },
  },
}

export const SteerAgent: ToolCatalogEntry = {
  id: 'steer_agent',
  name: 'steer_agent',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: 'The agent id to steer.' },
      content: {
        type: 'string',
        description: 'The instruction to deliver, phrased as you would brief a teammate mid-task.',
      },
    },
    required: ['agent_id', 'content'],
  },
}

export const Table: ToolCatalogEntry = {
  id: 'table',
  name: 'table',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      request: { description: 'What table action is needed.', type: 'string' },
      sessionId: {
        description:
          'Reusable session ID returned by an earlier table call in this chat. Supply it only on a later user message that continues the same task, and at most once per user message. Omit it for a new or independent task.',
        type: 'string',
      },
      title: {
        description:
          "Required private orchestration label (3–8 words) for this session's stable objective. Stored in the request-local, chat-scoped Subagent Registry supplied only to the main orchestrator; not shown to the table agent. When resuming with sessionId, copy the registry title unchanged.",
        maxLength: 120,
        type: 'string',
      },
    },
    required: ['request', 'title'],
    type: 'object',
  },
  subagentId: 'table',
  internal: true,
}

export const TailAgent: ToolCatalogEntry = {
  id: 'tail_agent',
  name: 'tail_agent',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: 'The agent id to inspect.' },
      max_chars: {
        type: 'number',
        description:
          'Max characters of activity to return. Default 4000; unread activity beyond the budget stays queued for your next tail.',
      },
    },
    required: ['agent_id'],
  },
}

export const Terminal: ToolCatalogEntry = {
  id: 'terminal',
  name: 'terminal',
  route: 'client',
  mode: 'async',
  parameters: {
    type: 'object',
    properties: {
      args: {
        type: 'object',
        description: 'Inputs for the operation. Pass only the fields that operation uses.',
        properties: {
          command: {
            type: 'string',
            description:
              'For run: the command line, exactly as it would be typed at the prompt. Shell syntax (pipes, &&, quoting, redirection) works because a real shell interprets it.',
          },
          cwd: {
            type: 'string',
            description:
              "For new: absolute path to open in. Defaults to the active terminal's directory.",
          },
          key: {
            type: 'string',
            description:
              'For input: a single key to press instead of text. Use "enter" to submit something already typed.',
            enum: [
              'ctrl-c',
              'ctrl-d',
              'ctrl-z',
              'enter',
              'up',
              'down',
              'left',
              'right',
              'escape',
              'tab',
            ],
          },
          keys: {
            type: 'array',
            description:
              'For input: several keys pressed in order, e.g. ["down","down","enter"] to walk down a menu and choose. Each is a real keypress with a pause between, so the program redraws as it would under a person\'s hands. Only batch when you already know where the highlight is — read the screen first, and press one key at a time when you do not. Max 20.',
            items: {
              type: 'string',
              enum: [
                'ctrl-c',
                'ctrl-d',
                'ctrl-z',
                'enter',
                'up',
                'down',
                'left',
                'right',
                'escape',
                'tab',
              ],
            },
          },
          lines: {
            type: 'number',
            description: 'For read: how many trailing lines to return. Defaults to 200.',
          },
          pane: {
            type: 'string',
            description:
              "Which tmux pane to act on, as a target from the panes operation (session:window.pane). Defaults to that session's active pane. Ignored when the terminal is a plain shell.",
          },
          reason: {
            type: 'string',
            description:
              'For handoff: what the user needs to do, shown on the button they click (e.g. "Enter your sudo password"). Say what is being asked, not that you are waiting.',
          },
          signal: {
            type: 'string',
            description:
              'For kill: which signal. Defaults to SIGINT, the equivalent of the user pressing Ctrl-C.',
            enum: ['SIGINT', 'SIGTERM', 'SIGKILL'],
          },
          terminalId: {
            type: 'string',
            description:
              'Which terminal to act on, from the list operation. Defaults to the active one, which is what the user is looking at. Required by switch and close.',
          },
          text: {
            type: 'string',
            description:
              'For input: literal text to type. A trailing newline submits it. Check the returned screen to confirm it submitted rather than sitting unsent in an input box.',
          },
          waitSeconds: {
            type: 'number',
            description:
              'For run: how long to wait before handing back a still-running command. Defaults to 30, capped at 120. Raising it does not make a command finish sooner, it only delays your first look at it.',
          },
        },
      },
      operation: {
        type: 'string',
        description: 'What to do.',
        enum: [
          'run',
          'read',
          'input',
          'kill',
          'cwd',
          'list',
          'new',
          'switch',
          'close',
          'panes',
          'handoff',
        ],
      },
    },
    required: ['operation'],
  },
  clientExecutable: true,
  requiresApproval: true,
}

export const Wait: ToolCatalogEntry = {
  id: 'wait',
  name: 'wait',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        description:
          'What you are waiting for, in a few words (e.g. "the test suite to finish"). Shown to the user so the pause is not unexplained.',
      },
      seconds: { type: 'number', description: 'How long to pause, in seconds. Capped at 120.' },
    },
    required: ['seconds'],
  },
}

export const WaitAgents: ToolCatalogEntry = {
  id: 'wait_agents',
  name: 'wait_agents',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      agent_ids: {
        type: 'array',
        description: 'The agent ids to wait on, as returned by their async launches.',
        items: { type: 'string' },
      },
      mode: {
        type: 'string',
        description:
          '"all" (default) wakes when every listed agent finishes; "any" wakes on the first.',
        enum: ['all', 'any'],
      },
      timeout_seconds: {
        type: 'number',
        description:
          'Max seconds to sleep before waking anyway. Default 120, capped at 600. On timeout you get current statuses and can wait again.',
      },
    },
    required: ['agent_ids'],
  },
}

export const WebCrawl: ToolCatalogEntry = {
  id: 'web_crawl',
  name: 'web_crawl',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      exclude_paths: {
        type: 'array',
        description: 'Skip URLs matching these patterns',
        items: { type: 'string' },
      },
      include_paths: {
        type: 'array',
        description: 'Only crawl URLs matching these patterns',
        items: { type: 'string' },
      },
      limit: { type: 'number', description: 'Maximum pages to crawl (default 10, max 50)' },
      max_depth: { type: 'number', description: 'How deep to follow links (default 2)' },
      url: { type: 'string', description: 'Starting URL to crawl from' },
    },
    required: ['url'],
  },
}

export const WebFetch: ToolCatalogEntry = {
  id: 'web_fetch',
  name: 'web_fetch',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      include_highlights: {
        type: 'boolean',
        description: 'Include key highlights (default false)',
      },
      include_summary: {
        type: 'boolean',
        description: 'Include AI-generated summary (default false)',
      },
      include_text: { type: 'boolean', description: 'Include full page text (default true)' },
      urls: {
        type: 'array',
        description: 'URLs to get content from (max 10)',
        items: { type: 'string' },
      },
    },
    required: ['urls'],
  },
}

export const WebScrape: ToolCatalogEntry = {
  id: 'web_scrape',
  name: 'web_scrape',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      include_links: {
        type: 'boolean',
        description: 'Extract all links from the page (default false)',
      },
      url: { type: 'string', description: 'The URL to scrape (must include https://)' },
      wait_for: {
        type: 'string',
        description: 'CSS selector to wait for before scraping (for JS-heavy pages)',
      },
    },
    required: ['url'],
  },
}

export const WebSearch: ToolCatalogEntry = {
  id: 'web_search',
  name: 'web_search',
  route: 'go',
  mode: 'sync',
  parameters: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        description: 'Filter by category',
        enum: [
          'news',
          'tweet',
          'github',
          'company',
          'research paper',
          'linkedin profile',
          'pdf',
          'personal site',
        ],
      },
      include_text: { type: 'boolean', description: 'Include page text content (default true)' },
      num_results: { type: 'number', description: 'Number of results (default 10, max 25)' },
      query: { type: 'string', description: 'Natural language search query' },
      toolTitle: {
        type: 'string',
        description:
          "Required short UI label fragment (e.g. 'Slack integrations'), not a full sentence.",
      },
    },
    required: ['query', 'toolTitle'],
  },
}

export const Workflow: ToolCatalogEntry = {
  id: 'workflow',
  name: 'workflow',
  route: 'subagent',
  mode: 'async',
  parameters: {
    properties: {
      prompt: {
        description:
          'Optional brief instruction (one short sentence) to add scoping that the conversation does not convey. Usually omit it: a new session inherits the current conversation, and a resumed session receives the parent messages it has not yet seen. Do NOT restate or rewrite conversation content.',
        type: 'string',
      },
      sessionId: {
        description:
          'Reusable session ID returned by an earlier workflow call in this chat. Supply it only on a later user message that continues the same task, and at most once per user message — never re-pass a sessionId already used this turn; the agent resumes from its saved transcript and receives unseen parent conversation messages. Omit it for a new or independent task.',
        type: 'string',
      },
      title: {
        description:
          "Required private orchestration label (3–8 words) for this session's stable objective. It is stored in the request-local, chat-scoped Subagent Registry supplied only to the main orchestrator and is not shown to or used as an instruction for the workflow agent. When resuming with sessionId, copy the registry title unchanged.",
        maxLength: 120,
        minLength: 1,
        type: 'string',
      },
    },
    required: ['title'],
    type: 'object',
  },
  subagentId: 'workflow',
  internal: true,
}

export const ListUserProjects: ToolCatalogEntry = {
  id: 'list_user_projects',
  description:
    'List accessible Projects within this conversation, with visible environments and current capabilities. Follow nextCursor for more results; discovery does not grant file write access.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      cursor: { type: 'string', minLength: 1 },
      limit: { default: 50, type: 'integer', minimum: 1, maximum: 100 },
    },
  },
}

export const ListWorkspaces: ToolCatalogEntry = {
  id: 'list_workspaces',
  description:
    'List currently accessible workspaces with roles and explicit capability restrictions. Bulk results report copilotAllowed and deniedCapabilities; exact workspaceId returns the full capability map. Omitted restrictions never authorize an operation.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      workspaceId: {
        description: 'Exact workspace ID to revalidate, when known.',
        type: 'string',
        format: 'uuid',
        pattern:
          '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
      },
      query: {
        description: 'Case-insensitive workspace name filter.',
        type: 'string',
        maxLength: 200,
      },
      limit: { default: 50, type: 'integer', minimum: 1, maximum: 100 },
      cursor: {
        description: 'Copy nextCursor from the preceding page.',
        type: 'string',
        format: 'uuid',
        pattern:
          '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
      },
    },
  },
}

export const SearchPeople: ToolCatalogEntry = {
  id: 'search_people',
  description:
    'Look up people in this organization’s directory by name, email, title, department, or location, with query across all of them or a filter per field, which also covers cost center, division, and employee type; managerPersonId lists someone’s direct reports, and underPersonId everyone under them at any depth (add name to check whether someone is in their org). Returns each person’s title, department, location, email, start date, time zone, cost center, division, employee type, Slack user ID, manager, and direct report count. When exactly one person matches, or with a personId, returns that person with managerChain (direct manager first), directReports, and totalOrgSize, the number of people under them at every level. To count the matching people, or break them down by a field or by manager (span of control), use groupBy instead of paging through them; startedAfter and startedBefore narrow to people who started between two dates, such as new hires. With changedSince, lists directory changes instead: who joined, who is no longer in the directory, and whose details changed. Covers only this organization’s people; use search_workspace for customers, vendors, and other outside contacts. Who knows a topic: search_experts.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      query: {
        description:
          'Up to 8 words from a name, email, title, department, or location; a person matches when every word appears in one of them.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      personId: {
        description:
          'A personId from an earlier result, to show that person with their managers and direct reports. Used instead of query.',
        type: 'string',
        minLength: 1,
        maxLength: 255,
      },
      name: {
        description: 'Only people whose name contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      email: {
        description: 'Only the person with this exact email address.',
        type: 'string',
        minLength: 3,
        maxLength: 320,
      },
      title: {
        description: 'Only people whose title contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      department: {
        description: 'Only people whose department contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      location: {
        description: 'Only people whose location contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      costCenter: {
        description: 'Only people whose cost center contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      division: {
        description: 'Only people whose division contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      employeeType: {
        description:
          'Only people with this employee type, such as Employee or Contractor, ignoring case.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      managerPersonId: {
        description: 'Only the direct reports of this personId.',
        type: 'string',
        minLength: 1,
        maxLength: 255,
      },
      underPersonId: {
        description:
          'Only the people under this personId at any depth: their direct reports, their reports’ reports, and so on.',
        type: 'string',
        minLength: 1,
        maxLength: 255,
      },
      startedAfter: {
        description:
          'Only people whose start date is on or after this date (YYYY-MM-DD). People with no start date are left out; withoutStartDate says how many.',
        format: 'date',
        type: 'string',
      },
      startedBefore: {
        description:
          'Only people whose start date is on or before this date (YYYY-MM-DD). People with no start date are left out; withoutStartDate says how many.',
        format: 'date',
        type: 'string',
      },
      groupBy: {
        description:
          'Count the people the filters match instead of listing them, by department, division, costCenter, employeeType, location, timezone or manager: total, then each value with its count, largest first, with unset for people with no value and other for values past the first 50. Values that differ only in case or spacing count together. manager counts each manager’s direct reports and gives their personId. Field filters match text a value contains, so listing a group with its field filter can also return values that contain it (such as Platform Engineering for Engineering); list a manager’s group exactly with managerPersonId.',
        type: 'string',
        enum: [
          'department',
          'division',
          'costCenter',
          'employeeType',
          'location',
          'timezone',
          'manager',
        ],
      },
      changedSince: {
        description:
          'Lists directory changes since this ISO datetime, with your timezone offset, instead of people, newest first, with values before and after and a count of each kind. underPersonId keeps changes of people under that person now, or when they joined, changed manager or left; managerPersonId, of their direct reports before or after the change. Other filters match the details before or after. Changes are kept 90 days.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      changeKinds: {
        description: 'With changedSince, only these kinds of change.',
        maxItems: 3,
        type: 'array',
        items: { type: 'string', enum: ['joined', 'changed', 'no_longer_in_directory'] },
      },
      cursor: {
        description: 'nextCursor from the previous page of the same query and filters.',
        type: 'string',
        minLength: 1,
        maxLength: 1024,
      },
    },
    additionalProperties: false,
  },
}

export const ListMyChatHistory: ToolCatalogEntry = {
  id: 'list_my_chat_history',
  description:
    'List the questions you asked Sim (the Assistant, agent chats, the Slack app and Search MCP chat) in a time window, newest first, each with a link to its conversation. Defaults to the last 7 days; the window spans at most 92 days. Covers only your own conversations that still exist.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      startDate: {
        description:
          'Inclusive start of the window, an ISO datetime with your timezone offset. Defaults to 7 days before endDate; the window spans at most 92 days.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      endDate: {
        description:
          'Exclusive end of the window, an ISO datetime with your timezone offset. Defaults to now; a later time reads up to now. For whole days, use local midnight after the final day.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      sortBy: {
        description: 'newest (the default) or oldest first.',
        type: 'string',
        enum: ['newest', 'oldest'],
      },
      topK: {
        description: 'Questions per page, 50 by default.',
        type: 'integer',
        minimum: 1,
        maximum: 100,
      },
      cursor: {
        description: 'nextCursor from the previous page of the same window and order.',
        type: 'string',
        minLength: 1,
        maxLength: 1024,
      },
      includeAnswers: {
        description:
          "Adds the start of Sim's answer to each question. Answers reflect the sources as they were when asked.",
        type: 'boolean',
      },
    },
    additionalProperties: false,
  },
}

export const ListMyActivity: ToolCatalogEntry = {
  id: 'list_my_activity',
  description:
    'List what you did across your connected sources in a date window, always newest first: Slack messages and Gmail mail you sent (replied when the message answers another), Google Calendar meetings you organized or accepted, Jira issues you created or that were assigned to you, Confluence pages you created or edited and comments you wrote, GitHub issues and pull requests you opened and commits you authored, GitLab issues and merge requests you opened, changed, approved or commented on and commits you pushed, Linear issues you created, Google Drive files you created or edited, and the GitHub issues and pull requests you take part in, such as by being assigned, reviewing or commenting, and the Linear issues assigned to you (involved, at the item’s last update, which may be someone else’s). Each item has a documentId for read_document. Follow nextCursor for more; a source that failed and recovers on a later page can return entries older than that page. sources reports each source: not_connected and reconnect carry the provider to connect with oauth_get_auth_link; unsupported names connected sources it does not cover; search_workspace reaches them with the filters each supports. Defaults to the last 7 days; the window spans at most 92 days. For a colleague’s activity, use search_workspace with involving.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      startDate: {
        description:
          'Inclusive start of the window, an ISO datetime with the user’s timezone offset. Defaults to 7 days before endDate; the window spans at most 92 days.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      endDate: {
        description:
          'Exclusive end of the window, an ISO datetime with the user’s timezone offset. Defaults to now; a later time reads up to now. For whole days, use local midnight after the final day.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      source: {
        description:
          'One source to read, such as slack, gmail, google_calendar, jira, confluence, github, linear or google_drive. Omit for every connected source.',
        type: 'string',
        enum: [
          'google_drive',
          'gmail',
          'google_meet',
          'zoom',
          'google_calendar',
          'slack',
          'jira',
          'confluence',
          'github',
          'jama',
          'flow',
          'gitlab',
          'linear',
          'airtable',
          'lucid',
          'hex',
          'hubspot',
          'fireflies',
          'granola',
          'notion',
          'coda',
        ],
      },
      topK: {
        description: 'Maximum entries on this page: 50 by default.',
        type: 'integer',
        minimum: 1,
        maximum: 50,
      },
      cursor: {
        description:
          'nextCursor from the previous page, with the same startDate, endDate and source; topK may change. Pages continue newest first without gaps.',
        type: 'string',
        minLength: 1,
        maxLength: 40000,
      },
    },
    additionalProperties: false,
  },
}

export const SearchExperts: ToolCatalogEntry = {
  id: 'search_experts',
  description:
    'Find who in this organization knows a topic: people ranked by what they did on matching items you can read (Jira issues assigned or reported, Confluence pages written or edited, Google Docs, Sheets and Slides owned or edited, mail they sent, meetings they organized, Slack messages, GitLab and GitHub merge and pull requests, Linear issues); a file someone only posted or uploaded counts little. Each expert comes with a score, their directory profile (with their direct manager) when they are in it, what they did by source, and up to 5 evidence items, each with its documentId, title, citationUrl, source, role and date. Only items your own access returns count. To see what an expert did, read their evidence with read_document by documentId instead of searching again. Narrow with source, a date window, department or location.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      query: {
        type: 'string',
        minLength: 1,
        maxLength: 500,
        description: 'The topic, system, customer or project to find people for.',
      },
      source: {
        description:
          'Only this source, such as jira, confluence, google_drive, slack, gitlab or github.',
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      startDate: {
        description:
          'Inclusive start of the activity window, an ISO datetime with offset. At most 92 days before endDate (now by default); without startDate or endDate, all time, with recent work weighted higher.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      endDate: {
        description: 'Exclusive end of the activity window, an ISO datetime with offset.',
        type: 'string',
        format: 'date-time',
        pattern:
          '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
      },
      department: {
        description: 'Only experts whose directory department contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      location: {
        description: 'Only experts whose directory location contains this text.',
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
      topK: {
        default: 10,
        description: 'Maximum experts to return.',
        type: 'integer',
        minimum: 1,
        maximum: 25,
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
}

export const Dashboards: ToolCatalogEntry = {
  id: 'dashboards',
  description:
    'Read and save the selected workspace’s single dashboard, validated YAML over live tables. Load the create-dashboard skill for the schema. get returns content and revision, or nulls when the workspace has no dashboard yet; set with no revision creates it. Replacing an existing dashboard requires expectedRevision from get, so a concurrent edit is never overwritten. Use open_resource with type dashboard to show the result.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      workspaceId: { type: 'string', minLength: 1, maxLength: 100 },
      action: {
        anyOf: [
          { type: 'string', const: 'get' },
          { type: 'string', const: 'set' },
        ],
      },
      content: {
        description: 'Required for action: set. Only used for action: set. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 131072,
      },
      expectedRevision: {
        description:
          'The revision from `dashboards get`; required once the dashboard exists. Only used for action: set. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 256,
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
}

export const Tests: ToolCatalogEntry = {
  id: 'tests',
  description:
    'Create and run the selected workspace’s workflow tests. create takes a name, a one-line title for the concern, and an optional description, and returns tests/<name>.test.js; write the cases into that file with the file tools. A test file is plain vitest: import { describe, it, expect, vi } from "vitest" and { runWorkflow, mockBlock, mockTool, spyOnBlock } from "sim:test", one top-level describe, an it per case. runWorkflow(name, input) runs a workflow and returns { output } (pass { trigger: "Trigger block name" } as a third argument when it has several triggers); mockBlock(blockName) returns a vi.fn whose value replaces that block’s output and records its inputs (data only: no cost, tokens, model, providerTiming, toolCalls or field starting with _, which the run’s trace and billing read); mockTool(toolId) or mockTool(agentBlockName, toolId) answers an Agent’s calls to that tool the same way while the model still runs, naming built-in tools by id (slack_message), MCP tools by server as mockTool({ mcp: "Server name", tool: "tool_name" }), and custom tools by title as mockTool({ customTool: "Title" }); .mockSampleOutput({ ...overrides }) on either mock makes it answer with a placeholder output shaped like the real one, with your fields merged in; a write tool call no mock answers is not sent but answered with such a placeholder, as in a dry run (a custom block no mock answers is answered whole), and a fetch a Function or Condition makes with any method but GET, HEAD or OPTIONS, or with a method-override header, gets an empty 200 response, while reads run for real; await expect(value).toMatchRubric(rubric) asks a model judge for pass or fail. Every write is checked and refused if the file does not load. run takes a version (draft while editing, deployed before shipping), waits, and returns each file’s failures with line numbers and messages. list and get report status; update changes title or description.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      workspaceId: { type: 'string', minLength: 1, maxLength: 100 },
      action: {
        anyOf: [
          { type: 'string', const: 'create' },
          { type: 'string', const: 'update' },
          { type: 'string', const: 'list' },
          { type: 'string', const: 'get' },
          { type: 'string', const: 'run' },
          { type: 'string', const: 'delete' },
        ],
      },
      name: {
        description:
          'Test file name: tests/<name>.test.js, lowercase letters, numbers, and dashes. Required for action: create, update, get, delete. Only used for action: create, update, get, delete. Omit for other actions.',
        type: 'string',
        pattern: '^(?!run$)[a-z0-9][a-z0-9-]{0,79}$',
      },
      title: {
        description:
          'Required for action: create. Only used for action: create, update. Omit for other actions.',
        anyOf: [
          {
            type: 'string',
            minLength: 1,
            maxLength: 200,
            description: 'The concern this file tests, in one line.',
          },
          { type: 'string', minLength: 1, maxLength: 200 },
        ],
      },
      description: {
        description: 'Only used for action: create, update. Omit for other actions.',
        anyOf: [
          { type: 'string', maxLength: 2000 },
          { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }] },
        ],
      },
      version: {
        description:
          'Which version of the workflows to test: draft while editing, deployed before shipping. Required for action: list, get, run. Only used for action: list, get, run. Omit for other actions.',
        type: 'string',
        enum: ['draft', 'deployed'],
      },
      names: {
        description:
          'Omit to run every test file. Only used for action: run. Omit for other actions.',
        minItems: 1,
        maxItems: 100,
        type: 'array',
        items: {
          type: 'string',
          pattern: '^(?!run$)[a-z0-9][a-z0-9-]{0,79}$',
          description:
            'Test file name: tests/<name>.test.js, lowercase letters, numbers, and dashes.',
        },
      },
      only: {
        description:
          'With exactly one name: the "describe > it" test names to run in it. Only used for action: run. Omit for other actions.',
        minItems: 1,
        maxItems: 100,
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 500 },
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
}

export const Changelog: ToolCatalogEntry = {
  id: 'changelog',
  description:
    'Publish and edit the selected workspace’s changelog. publish takes a title, a markdown body, the changes (one line each, with the workflowId, deploymentVersionId, and chatId they came from when known), and bump: major, minor, or patch for how significant the release is, with a one-line bumpReason. The server computes the version from the workspace’s highest one; never write a version number on publish. It returns the release with its revision and changelog/<id>.md, the body file: edit the body there with the file tools, for example to add impact charts once there is data. update changes the title, bumpReason, version label, or the whole change list, and requires expectedRevision from get, list, or publish so a concurrent edit is never overwritten. A deployment ships in one release: a deploymentVersionId already in another release is rejected. list pages newest first; get returns one release with its revision and its changelog/<id>.md path.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      workspaceId: { type: 'string', minLength: 1, maxLength: 100 },
      action: {
        anyOf: [
          { type: 'string', const: 'list' },
          { type: 'string', const: 'get' },
          { type: 'string', const: 'publish' },
          { type: 'string', const: 'update' },
        ],
      },
      cursor: {
        description:
          'nextCursor from the previous list. Only used for action: list. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 256,
      },
      releaseId: {
        description:
          'The release id from list or publish. Required for action: get, update. Only used for action: get, update. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 128,
      },
      title: {
        description:
          'Required for action: publish. Only used for action: publish, update. Omit for other actions.',
        anyOf: [
          {
            type: 'string',
            minLength: 1,
            maxLength: 200,
            description: 'The release headline: what people get, not how.',
          },
          { type: 'string', minLength: 1, maxLength: 200 },
        ],
      },
      body: {
        description:
          'Markdown body: a short summary, then evidence (```dashboard embeds for impact charts and stats). Required for action: publish. Only used for action: publish. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 262144,
      },
      bump: {
        description:
          'How significant the release is. The server computes the version from the highest one. Required for action: publish. Only used for action: publish. Omit for other actions.',
        type: 'string',
        enum: ['major', 'minor', 'patch'],
      },
      bumpReason: {
        description:
          'Required for action: publish. Only used for action: publish, update. Omit for other actions.',
        anyOf: [
          {
            type: 'string',
            minLength: 1,
            maxLength: 500,
            description: 'Why this release is a major, minor, or patch release, in one line.',
          },
          {
            type: 'string',
            minLength: 1,
            maxLength: 500,
            description: 'Why this release is a major, minor, or patch release, in one line.',
          },
        ],
      },
      changes: {
        description:
          'Required for action: publish. Only used for action: publish, update. Omit for other actions.',
        anyOf: [
          {
            minItems: 1,
            maxItems: 50,
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 500,
                  description: 'What changed, in one line a user reads.',
                },
                workflowId: {
                  description: 'The workflow it changed.',
                  type: 'string',
                  minLength: 1,
                  maxLength: 128,
                },
                deploymentVersionId: {
                  description:
                    'The deployment it shipped in; requires workflowId of that workflow.',
                  type: 'string',
                  minLength: 1,
                  maxLength: 128,
                },
                chatId: {
                  description:
                    'The chat where the change was made; defaults to the chat publishing it.',
                  type: 'string',
                  format: 'uuid',
                  pattern:
                    '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
                },
              },
              required: ['text'],
              additionalProperties: false,
            },
          },
          {
            description: 'Replaces every change line of the release.',
            maxItems: 50,
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 500,
                  description: 'What changed, in one line a user reads.',
                },
                workflowId: {
                  description: 'The workflow it changed.',
                  type: 'string',
                  minLength: 1,
                  maxLength: 128,
                },
                deploymentVersionId: {
                  description:
                    'The deployment it shipped in; requires workflowId of that workflow.',
                  type: 'string',
                  minLength: 1,
                  maxLength: 128,
                },
                chatId: {
                  description:
                    'The chat where the change was made; defaults to the chat publishing it.',
                  type: 'string',
                  format: 'uuid',
                  pattern:
                    '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
                },
              },
              required: ['text'],
              additionalProperties: false,
            },
          },
        ],
      },
      expectedRevision: {
        description:
          'The revision from get, list, or publish. Required for action: update. Only used for action: update. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 32,
      },
      version: {
        description: 'Only used for action: update. Omit for other actions.',
        type: 'string',
        minLength: 5,
        maxLength: 40,
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
}

export const Workspaces: ToolCatalogEntry = {
  id: 'workspaces',
  description:
    'Create a workspace in the conversation’s organization under the current user’s workspace-creation policy. Returns its ID for subsequent explicitly workspace-scoped commands. Includes a starter workflow unless skipDefaultWorkflow is true.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1 },
      skipDefaultWorkflow: { default: false, type: 'boolean' },
      action: { type: 'string', const: 'create' },
    },
    required: ['name', 'action'],
    additionalProperties: false,
  },
}

export const Settings: ToolCatalogEntry = {
  id: 'settings',
  description:
    'Read and manage account, organization, and workspace settings. list finds sections; get returns current values, updateSchema and operation names; describe returns one operation’s exact input schema; update changes narrow preferences; execute performs a listed operation; open returns the existing user setup flow. When user setup is needed, put the returned setupUrl in a clickable Markdown link at the end of the reply. Workspace resources retain their CLI commands. Account is the acting user; organization is the conversation’s organization. Every operation checks current permissions and entitlements.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      scope: { type: 'string', enum: ['account', 'organization', 'workspace'] },
      workspaceId: {
        description:
          'Explicit workspace target in organization chat; omit for account and organization settings.',
        type: 'string',
        format: 'uuid',
        pattern:
          '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
      },
      action: {
        anyOf: [
          { type: 'string', const: 'list' },
          { type: 'string', const: 'get' },
          { type: 'string', const: 'open' },
          { type: 'string', const: 'describe' },
          { type: 'string', const: 'execute' },
          { type: 'string', const: 'update' },
        ],
      },
      section: {
        description:
          'Required for action: get, open, describe, execute, update. Only used for action: get, open, describe, execute, update. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 64,
      },
      operation: {
        description:
          'Required for action: describe, execute. Only used for action: describe, execute. Omit for other actions.',
        anyOf: [
          { type: 'string', minLength: 1, maxLength: 64 },
          {
            type: 'string',
            minLength: 1,
            maxLength: 64,
            description: 'Exact operation from get for this section.',
          },
        ],
      },
      input: {
        description:
          'Inputs matching the operation schema from get. Required for action: execute. Only used for action: execute. Omit for other actions.',
        type: 'object',
        propertyNames: { type: 'string' },
        additionalProperties: {},
      },
      changes: {
        description:
          'Only fields from the updateSchema returned by get. Unrecognized fields are rejected; secrets use the setup UI. Required for action: update. Only used for action: update. Omit for other actions.',
        type: 'object',
        propertyNames: { type: 'string' },
        additionalProperties: {},
      },
    },
    required: ['scope', 'action'],
    additionalProperties: false,
  },
}

export const SearchSources: ToolCatalogEntry = {
  id: 'search_sources',
  description:
    'Discover and configure organization Search sources. list/get return accessible sources and indexing status; providers returns available integration approvals; approve changes a provider approval when authorized; setup returns the existing connection UI for the user to complete. Put the returned setupUrl in a clickable Markdown link at the end of the reply. Setup does not mean connected or indexed. Use search_workspace and read_document to retrieve source content.',
  route: 'sim',
  parameters: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      action: {
        anyOf: [
          { type: 'string', const: 'list' },
          { type: 'string', const: 'get' },
          { type: 'string', const: 'providers' },
          { type: 'string', const: 'setup' },
          { type: 'string', const: 'approve' },
        ],
      },
      cursor: {
        description: 'Only used for action: list. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 1024,
      },
      connectorType: {
        description:
          'Required for action: setup, approve. Only used for action: list, setup, approve. Omit for other actions.',
        anyOf: [
          { type: 'string', minLength: 1, maxLength: 100 },
          { type: 'string', minLength: 1, maxLength: 100 },
        ],
      },
      search: {
        description: 'Only used for action: list. Omit for other actions.',
        type: 'string',
        maxLength: 200,
      },
      connectorId: {
        description: 'Required for action: get. Only used for action: get. Omit for other actions.',
        type: 'string',
        minLength: 1,
        maxLength: 255,
      },
      accessMode: {
        description:
          'Required for action: setup. Only used for action: setup. Omit for other actions.',
        type: 'string',
        enum: ['admin', 'members'],
      },
      approved: {
        description:
          'Required for action: approve. Only used for action: approve. Omit for other actions.',
        type: 'boolean',
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
}

export const FfmpegOperation = {
  overlayAudio: 'overlay_audio',
  mixAudio: 'mix_audio',
  concat: 'concat',
  trim: 'trim',
  scalePad: 'scale_pad',
  overlayImage: 'overlay_image',
  addText: 'add_text',
  fade: 'fade',
  extractAudio: 'extract_audio',
  convert: 'convert',
  thumbnail: 'thumbnail',
  probe: 'probe',
} as const

export type FfmpegOperation = (typeof FfmpegOperation)[keyof typeof FfmpegOperation]

export const FfmpegOperationValues = [
  FfmpegOperation.overlayAudio,
  FfmpegOperation.mixAudio,
  FfmpegOperation.concat,
  FfmpegOperation.trim,
  FfmpegOperation.scalePad,
  FfmpegOperation.overlayImage,
  FfmpegOperation.addText,
  FfmpegOperation.fade,
  FfmpegOperation.extractAudio,
  FfmpegOperation.convert,
  FfmpegOperation.thumbnail,
  FfmpegOperation.probe,
] as const

export const PrepareFileEditOperation = {
  create: 'create',
  append: 'append',
  update: 'update',
  patch: 'patch',
} as const

export type PrepareFileEditOperation =
  (typeof PrepareFileEditOperation)[keyof typeof PrepareFileEditOperation]

export const PrepareFileEditOperationValues = [
  PrepareFileEditOperation.create,
  PrepareFileEditOperation.append,
  PrepareFileEditOperation.update,
  PrepareFileEditOperation.patch,
] as const

export const TerminalOperation = {
  run: 'run',
  read: 'read',
  input: 'input',
  kill: 'kill',
  cwd: 'cwd',
  list: 'list',
  new: 'new',
  switch: 'switch',
  close: 'close',
  panes: 'panes',
  handoff: 'handoff',
} as const

export type TerminalOperation = (typeof TerminalOperation)[keyof typeof TerminalOperation]

export const TerminalOperationValues = [
  TerminalOperation.run,
  TerminalOperation.read,
  TerminalOperation.input,
  TerminalOperation.kill,
  TerminalOperation.cwd,
  TerminalOperation.list,
  TerminalOperation.new,
  TerminalOperation.switch,
  TerminalOperation.close,
  TerminalOperation.panes,
  TerminalOperation.handoff,
] as const

export const TOOL_CATALOG: Record<string, ToolCatalogEntry> = {
  [ApplyFileEdit.id]: ApplyFileEdit,
  [Auth.id]: Auth,
  [Browser.id]: Browser,
  [BrowserBatch.id]: BrowserBatch,
  [BrowserClick.id]: BrowserClick,
  [BrowserClickAt.id]: BrowserClickAt,
  [BrowserCloseTab.id]: BrowserCloseTab,
  [BrowserDrag.id]: BrowserDrag,
  [BrowserExtract.id]: BrowserExtract,
  [BrowserFillForm.id]: BrowserFillForm,
  [BrowserFillSavedLogin.id]: BrowserFillSavedLogin,
  [BrowserFind.id]: BrowserFind,
  [BrowserGoBack.id]: BrowserGoBack,
  [BrowserGoForward.id]: BrowserGoForward,
  [BrowserHover.id]: BrowserHover,
  [BrowserInsertText.id]: BrowserInsertText,
  [BrowserListDownloads.id]: BrowserListDownloads,
  [BrowserListSessions.id]: BrowserListSessions,
  [BrowserListTabs.id]: BrowserListTabs,
  [BrowserNavigate.id]: BrowserNavigate,
  [BrowserOpenTab.id]: BrowserOpenTab,
  [BrowserOpenUrl.id]: BrowserOpenUrl,
  [BrowserPressKey.id]: BrowserPressKey,
  [BrowserReadText.id]: BrowserReadText,
  [BrowserReload.id]: BrowserReload,
  [BrowserSaveDownload.id]: BrowserSaveDownload,
  [BrowserScreenshot.id]: BrowserScreenshot,
  [BrowserScroll.id]: BrowserScroll,
  [BrowserSelectOption.id]: BrowserSelectOption,
  [BrowserSetChecked.id]: BrowserSetChecked,
  [BrowserSnapshot.id]: BrowserSnapshot,
  [BrowserSwitchTab.id]: BrowserSwitchTab,
  [BrowserType.id]: BrowserType,
  [BrowserUploadFile.id]: BrowserUploadFile,
  [BrowserWaitFor.id]: BrowserWaitFor,
  [BrowserZoom.id]: BrowserZoom,
  [CallIntegrationTool.id]: CallIntegrationTool,
  [CancelWorkflowRun.id]: CancelWorkflowRun,
  [ConnectSlackBot.id]: ConnectSlackBot,
  [Deploy.id]: Deploy,
  [Extensions.id]: Extensions,
  [Ffmpeg.id]: Ffmpeg,
  [File.id]: File,
  [GenerateApiKey.id]: GenerateApiKey,
  [GenerateAudio.id]: GenerateAudio,
  [GenerateImage.id]: GenerateImage,
  [GenerateVideo.id]: GenerateVideo,
  [Glob.id]: Glob,
  [Grep.id]: Grep,
  [InterruptAgent.id]: InterruptAgent,
  [Knowledge.id]: Knowledge,
  [ListIntegrationTools.id]: ListIntegrationTools,
  [LoadIntegrationTool.id]: LoadIntegrationTool,
  [LoadSkill.id]: LoadSkill,
  [LoadSlideLayout.id]: LoadSlideLayout,
  [Media.id]: Media,
  [OauthGetAuthLink.id]: OauthGetAuthLink,
  [OpenResource.id]: OpenResource,
  [Platform.id]: Platform,
  [PrepareFileEdit.id]: PrepareFileEdit,
  [Read.id]: Read,
  [ReadDocument.id]: ReadDocument,
  [Run.id]: Run,
  [RunBlock.id]: RunBlock,
  [RunCode.id]: RunCode,
  [RunFromBlock.id]: RunFromBlock,
  [RunFunction.id]: RunFunction,
  [RunWorkflow.id]: RunWorkflow,
  [RunWorkflowUntilBlock.id]: RunWorkflowUntilBlock,
  [Search.id]: Search,
  [SearchDocs.id]: SearchDocs,
  [SearchIntegrationTools.id]: SearchIntegrationTools,
  [SearchLibraryDocs.id]: SearchLibraryDocs,
  [SearchWorkspace.id]: SearchWorkspace,
  [SteerAgent.id]: SteerAgent,
  [Table.id]: Table,
  [TailAgent.id]: TailAgent,
  [Terminal.id]: Terminal,
  [Wait.id]: Wait,
  [WaitAgents.id]: WaitAgents,
  [WebCrawl.id]: WebCrawl,
  [WebFetch.id]: WebFetch,
  [WebScrape.id]: WebScrape,
  [WebSearch.id]: WebSearch,
  [Workflow.id]: Workflow,
  [ListUserProjects.id]: ListUserProjects,
  [ListWorkspaces.id]: ListWorkspaces,
  [SearchPeople.id]: SearchPeople,
  [ListMyChatHistory.id]: ListMyChatHistory,
  [ListMyActivity.id]: ListMyActivity,
  [SearchExperts.id]: SearchExperts,
  [Dashboards.id]: Dashboards,
  [Tests.id]: Tests,
  [Changelog.id]: Changelog,
  [Workspaces.id]: Workspaces,
  [Settings.id]: Settings,
  [SearchSources.id]: SearchSources,
}
