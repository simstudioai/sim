export {
  type BrowserBringBackResult,
  type BrowserPendingSignIn,
  MEETING_SHORTCUTS,
  type MeetingShortcut,
  type MeetingShortcutAction,
  QUICK_CHAT_SHORTCUTS,
  type QuickChatShortcut,
} from '@sim/desktop-bridge'
export { isMacPlatform } from '@/lib/core/utils/platform'
export { getDesktopBridge, getDesktopPlatform, getDesktopShellVersion } from '@/lib/desktop'
export { loadDesktopTerminalThemeProfiles, withSelectedProfile } from '@/lib/desktop/appearance'
export { useBrowserImportProfiles } from '@/hooks/queries/browser-import'
export {
  useApprovedApps,
  useBrowserCredentials,
  useDeleteBrowserCredentials,
  useRefreshBrowserCredentials,
  useRevokeApp,
} from '@/hooks/queries/desktop-settings'
export { useComputerUseStatus } from '@/hooks/use-computer-use-status'
export { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'
export { useDesktopUpdateGate } from '@/hooks/use-desktop-update-gate'
export { useDesktopUpdateState } from '@/hooks/use-desktop-update-state'
export { useSettingsSearch } from '@/hooks/use-settings-search'
export * from './model'
export * from './read'
