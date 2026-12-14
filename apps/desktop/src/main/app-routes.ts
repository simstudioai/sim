import { isSafeInternalPath } from '@/main/config'

/**
 * Routes into the Sim web app that the shell navigates to on the user's
 * behalf, from a menu item or a tray item.
 *
 * They live here rather than in either caller because both the tray and the
 * application menu offer the same destinations. Keeping them in `tray.ts` made
 * `index.ts` import tray internals to wire up menu items that have nothing to
 * do with the tray, and the tray can be absent entirely.
 */

/**
 * The web app's signed-in entry. It resolves to the organization the user belongs
 * to, or to their workspaces, so the shell never has to know which applies.
 */
export const APP_ENTRY_ROUTE = '/home'

/**
 * Settings for a viewer whose last route names no workspace or organization. The web
 * app resolves it to their most recent workspace, or to their organization's settings.
 */
const SETTINGS_ENTRY_ROUTE = '/workspace?redirect=settings'

/** Workspace id from the last visited route, or null when it carries none. */
export function workspaceIdFromRoute(lastRoute: string | undefined): string | null {
  if (isSafeInternalPath(lastRoute)) {
    const match = /^\/workspace\/([^/?#]+)/.exec(lastRoute)
    if (match) {
      return match[1]
    }
  }
  return null
}

/** Organization id from the last visited route, or null when it carries none. */
export function organizationIdFromRoute(lastRoute: string | undefined): string | null {
  if (isSafeInternalPath(lastRoute)) {
    const match = /^\/o\/([^/?#]+)/.exec(lastRoute)
    if (match) {
      return match[1]
    }
  }
  return null
}

/**
 * Route for "New Chat": the Home of the organization the user was last in. Anything else, a
 * workspace route included, opens the app entry, which lands in the user's own organization:
 * every workspace they open renders there.
 */
export function newChatRoute(lastRoute: string | undefined): string {
  const organizationId = organizationIdFromRoute(lastRoute)
  return organizationId ? `/o/${organizationId}/home` : APP_ENTRY_ROUTE
}

/**
 * Route for "Settings…": the Desktop settings of the workspace or organization the
 * user was last in. Never the app entry, which lands on a page without settings.
 */
export function settingsRoute(lastRoute: string | undefined): string {
  const workspaceId = workspaceIdFromRoute(lastRoute)
  if (workspaceId) {
    return `/workspace/${workspaceId}/settings/desktop`
  }
  const organizationId = organizationIdFromRoute(lastRoute)
  return organizationId ? `/o/${organizationId}/settings/desktop` : SETTINGS_ENTRY_ROUTE
}

/**
 * Route for the quick chat window: the web app's compact chat surface (the one the browser
 * extension's side panel frames), scoped to the workspace or organization the user was last in.
 */
export function quickChatRoute(lastRoute: string | undefined): string {
  const workspaceId = workspaceIdFromRoute(lastRoute)
  if (workspaceId) {
    return `/extension/${workspaceId}`
  }
  const organizationId = organizationIdFromRoute(lastRoute)
  return organizationId ? `/extension/o/${organizationId}` : '/extension'
}
