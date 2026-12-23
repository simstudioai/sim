/**
 * Top-level destinations of the signed-in app. Dependency-free so the edge proxy,
 * server components, and client code all read the same values.
 */

/**
 * Where an authenticated viewer lands when nothing more specific was asked for:
 * after login, from `/`, and from every "open Sim" affordance. A server route
 * that resolves to the viewer's organization surface, or to their workspaces when
 * they belong to no organization. Every default post-auth destination must point
 * here rather than at a concrete surface, so the landing decision lives in one place.
 */
export const APP_ENTRY_PATH = '/home'

/**
 * The public homepage, even for a signed-in viewer (Sim Cloud serves the website there;
 * self-hosted has none and sends the viewer to the app). `/` is answered outside the app
 * router, so navigate to it with a document navigation, never `router.push`.
 */
export const LANDING_HREF = '/?home'

/**
 * The workspace picker: resolves to the viewer's most recent workspace. Use it only
 * where the viewer explicitly asked for workspaces; the default landing is
 * {@link APP_ENTRY_PATH}.
 */
export const WORKSPACES_PATH = '/workspace'

/** The Zoom Marketplace install link doubles as the return path after sign-in. */
export const ZOOM_MARKETPLACE_PATH = '/marketplace/zoom'

/** Root of the organization surface; `/o` alone resolves like {@link APP_ENTRY_PATH}. */
const ORGANIZATIONS_PATH = '/o'

/**
 * Every destination under one organization's surface, built from one place so the
 * sidebar, redirects, and pages can never disagree about a path.
 */
export function organizationRoutes(organizationId: string) {
  const root = `${ORGANIZATIONS_PATH}/${organizationId}`
  return {
    root,
    home: `${root}/home`,
    /** Home in Search mode. `/search` itself only redirects here. */
    search: `${root}/home?mode=search`,
    /** Prefix of every Assistant (Search) chat path. */
    searchChats: `${root}/search/chat`,
    searchChat: (chatId: string) => `${root}/search/chat/${chatId}`,
    integrations: `${root}/integrations`,
    accountToolPermissions: (credentialId: string) =>
      `${root}/integrations/accounts/${encodeURIComponent(credentialId)}`,
    memberSecrets: `${root}/integrations/secrets`,
    simLinks: `${root}/links`,
    meetings: `${root}/meetings`,
    meeting: (meetingId: string) => `${root}/meetings/${encodeURIComponent(meetingId)}`,
    people: `${root}/people`,
    person: (memberId: string) => `${root}/people/${encodeURIComponent(memberId)}`,
    organizationSecrets: `${root}/settings/integrations/secrets`,
    settings: `${root}/settings`,
    searchProvider: (connectorType: string) =>
      `${root}/settings/integrations/providers/${encodeURIComponent(connectorType)}`,
    searchSource: (connectorId: string) =>
      `${root}/settings/integrations/sources/${encodeURIComponent(connectorId)}`,
    gleanImport: `${root}/settings/glean-import`,
    gleanImportSetup: `${root}/settings/glean-import?view=setup`,
    settingsSection: (section: string) => `${root}/settings/${section}`,
    member: (userId: string) => `${root}/settings/members/${encodeURIComponent(userId)}`,
    workspacePeople: (workspaceId: string) =>
      `${root}/settings/workspaces/${encodeURIComponent(workspaceId)}`,
    chat: (chatId: string) => `${root}/chat/${chatId}`,
  } as const
}

/** Where `sim/<name>/<values…>` resolves in this app: the address a member types, kept verbatim. */
export function simLinkPath(...segments: string[]): string {
  return ['/sim', ...segments.map(encodeURIComponent)].join('/')
}

/** The full address of `sim/<name>` on `origin`, which opens it with or without the extension. */
export function simLinkUrl(origin: string, name: string): string {
  return new URL(simLinkPath(name), origin).href
}

/** Whether `pathname` is `root` itself or a route beneath it. */
export function isPathOrDescendant(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`)
}

/**
 * Whether a pathname belongs to the signed-in app — the entry, the workspaces, or
 * the organization surface — and so requires a session before it renders.
 */
export function isAppSurfacePath(pathname: string): boolean {
  return (
    isPathOrDescendant(pathname, APP_ENTRY_PATH) ||
    isPathOrDescendant(pathname, WORKSPACES_PATH) ||
    isPathOrDescendant(pathname, ORGANIZATIONS_PATH)
  )
}

/**
 * Non-app routes that must never appear in search results: deployed chats,
 * paused-run resume links, invitations, unsubscribe links, shared files, the
 * legacy `/w` redirects, and account, self-host, and upgrade utility pages.
 */
const NOINDEX_PATH_ROOTS = [
  '/sim',
  '/chat',
  '/extension',
  '/resume',
  '/invite',
  '/unsubscribe',
  '/f',
  '/w',
  '/account',
  '/selfhost',
  '/upgrade',
] as const

/**
 * Pages opened from an emailed link that carries a token in its query string (CASA 2.1.1), and the
 * sign-in pages an invite or offer passes that link on to in `callbackUrl`.
 */
const TOKEN_LINK_PATH_ROOTS = [
  '/unsubscribe',
  '/reset-password',
  '/invite',
  '/offers/claim',
  '/enterprise/claim',
  '/login',
  '/signup',
] as const

/**
 * Whether a pathname is a page opened from a tokened email link, which must send no Referer. Such a
 * page also sets `referrer: 'no-referrer'` in its metadata: the root layout's referrer meta tag
 * would otherwise override the proxy's `Referrer-Policy` header.
 */
export function isTokenLinkPath(pathname: string): boolean {
  return TOKEN_LINK_PATH_ROOTS.some((root) => isPathOrDescendant(pathname, root))
}

/** Whether a pathname is an app or utility surface that search engines must not index. */
export function isNoindexPath(pathname: string): boolean {
  return (
    isAppSurfacePath(pathname) ||
    NOINDEX_PATH_ROOTS.some((root) => isPathOrDescendant(pathname, root))
  )
}
