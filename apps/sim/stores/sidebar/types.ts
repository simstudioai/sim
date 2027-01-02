/**
 * Sidebar state interface
 */
export interface SidebarState {
  workspaceDropdownOpen: boolean
  sidebarWidth: number
  /** Current expanded layout width; the saved desktop preference remains sidebarWidth. */
  renderedSidebarWidth: number
  /** Whether the sidebar is collapsed to icon-only mode */
  isCollapsed: boolean
  /**
   * Whether the sidebar is opened beside the page at a tablet width, where it otherwise docks
   * off whatever the saved collapse. Lasts the session and never touches the saved preference.
   */
  tabletSidebarOpen: boolean
  /**
   * Whether the expanded sidebar is folded to its rail so an open chat resource panel fits beside
   * the conversation. Lasts while the panel is open and never touches the saved preference.
   */
  panelFolded: boolean
  _hasHydrated: boolean
  setWorkspaceDropdownOpen: (isOpen: boolean) => void
  setSidebarWidth: (width: number) => void
  /** Folds or restores the sidebar for an open chat resource panel */
  setPanelFolded: (folded: boolean) => void
  /** Toggles sidebar between collapsed and expanded states; a folded sidebar just unfolds */
  toggleCollapsed: () => void
  /** Opens or closes the sidebar at a tablet width */
  toggleTabletSidebar: () => void
  /**
   * Re-applies the `--sidebar-width` CSS variable from current state, clamped to
   * the viewport. Self-heals cases where the variable was left at its `0px`
   * default (e.g. soft navigation) or grew wider than a now-smaller window.
   */
  syncWidth: () => void
  setHasHydrated: (hasHydrated: boolean) => void
}
