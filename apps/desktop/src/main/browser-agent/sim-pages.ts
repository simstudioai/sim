import type { DownloadItem, WebContents } from 'electron'
import { ToolError } from '@/main/browser-agent/errors'
import { isAppOrigin, parseHttpUrl } from '@/main/navigation'

/** What the agent wants from a page: to look at it, or to send it input. */
export type AgentPageUse = 'read' | 'act'

/** Shared files, raw files and deployed chats: pages with none of the account's own controls. */
const CONTENT_PATHS = [
  /^\/f\/[^/]+\/?$/,
  /^\/api\/files\/(?:public|serve|view)\/./,
  /^\/chat\/[^/]+\/?$/,
]

/** A workspace file's own pages. The workspace's sidebar and dialogs surround the file there. */
const WORKSPACE_FILE_PATH = /^\/workspace\/[^/]+\/files\/[^/]+(?:\/view)?\/?$/

/** Public website sections, which Sim Cloud serves on the app's origin with every page below them. */
const WEBSITE_SECTIONS =
  /^\/(?:blog|building|careers|changelog|compare|comparisons?|customers|library|solutions|studio)(?:\/|$)/

/** Public website pages. Matched exactly: the app owns paths below some, such as `/cli/auth`. */
const WEBSITE_PAGES =
  /^\/(?:about|cli|cloud|contact|cookie-policy|deeplearn|demo|desktop|enterprise|files|knowledge|knowledge-graph|logs|mcp|monitor|partners|platform|pricing|privacy|scheduled-tasks|tables|terms|wiki|workflows|workspaces)\/?$/

/** The public homepage, and addresses that only redirect to a public page or site. */
const PUBLIC_REDIRECTS =
  /^\/(?:(?:academy|docs|integrations|models)(?:\/.*)?|discord|github|linkedin|security|slack|team|trust|x)?$/

const USABLE_PATHS = [...CONTENT_PATHS, WEBSITE_SECTIONS, WEBSITE_PAGES, PUBLIC_REDIRECTS]

const REFUSAL =
  "This page is part of the user's own Sim account, which you cannot use in the browser. On Sim's address you can use only shared files, deployed chats and the public website, and read (but not click or type in) a workspace file's page. Use your Sim tools instead, or ask the user to do this step themselves."

/** The agent reached a page of the user's own account. */
export class SimPageRefusal extends ToolError {
  constructor() {
    super(REFUSAL)
  }
}

/**
 * Whether the agent may use an address. On Sim's own origin tabs carry the user's login, so a page
 * the agent read elsewhere could otherwise steer it into creating an API key or changing settings.
 * Anything not listed is refused there, so a new app page starts out closed.
 */
function mayUseUrl(rawUrl: string, simOrigin: string | undefined, use: AgentPageUse): boolean {
  const url = parseHttpUrl(rawUrl)
  if (!url || url.origin !== simOrigin) return true
  return (
    USABLE_PATHS.some((path) => path.test(url.pathname)) ||
    (use === 'read' && WORKSPACE_FILE_PATH.test(url.pathname))
  )
}

/** Refuses an address the agent may not open. */
export function assertAgentMayOpenUrl(rawUrl: string, simOrigin: string | undefined): void {
  if (!mayUseUrl(rawUrl, simOrigin, 'read')) throw new SimPageRefusal()
}

/**
 * Whether the agent may use the document a tab shows. Frames inside a Sim page count too, as they
 * share its login. A file a Sim page built (`blob:`) does not say which page made it, so it is
 * refused as a page of its own. A crashed page has no frames left, and reading one throws.
 */
export function agentMayUsePage(
  contents: WebContents,
  simOrigin: string | undefined,
  use: AgentPageUse
): boolean {
  if (!simOrigin || contents.isDestroyed()) return true
  const url = contents.getURL()
  if (url.startsWith(`blob:${simOrigin}/`)) return false
  if (!isAppOrigin(url, simOrigin)) return true
  if (!mayUseUrl(url, simOrigin, use)) return false
  const { mainFrame } = contents
  return (
    mainFrame.isDestroyed() ||
    mainFrame.framesInSubtree.every(
      (frame) => frame.isDestroyed() || mayUseUrl(frame.url, simOrigin, use)
    )
  )
}

/**
 * A tab's address and title as the agent may see them: an account page's can carry a token or name.
 * The title is the page's own to set, so it also needs a page the agent may use.
 */
export function describeTabForAgent(
  { url, title }: { url: string; title: string },
  contents: WebContents | undefined,
  simOrigin: string | undefined
): { url: string; title: string } {
  const urlAllowed = mayUseUrl(url, simOrigin, 'read')
  const titleAllowed = urlAllowed && (!contents || agentMayUsePage(contents, simOrigin, 'read'))
  return {
    url: urlAllowed ? url : new URL(url).origin,
    title: titleAllowed ? title : 'Sim account page',
  }
}

/**
 * Whether a download holds data from the user's account. An export has no page of its own to
 * refuse, and a file a page builds itself has only that page's address to go by. The page is judged
 * as for input: the workspace around a file can export more than that file.
 */
export function isAccountDownload(
  item: DownloadItem,
  contents: WebContents,
  simOrigin: string | undefined
): boolean {
  if (!simOrigin) return false
  return (
    !agentMayUsePage(contents, simOrigin, 'act') ||
    item.getURLChain().some((url) => !mayUseUrl(url, simOrigin, 'read'))
  )
}
